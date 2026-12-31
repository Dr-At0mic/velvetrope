/**
 * Turns a pull request into a plain "snapshot" object. Every later stage works
 * on snapshots only, so signals and scoring are pure and testable offline.
 *
 * asOfCreation: rebuild what a maintainer saw when the PR was opened. Used by
 * the evaluation, where later edits, CI results and assignments would leak the
 * outcome into the input.
 */
import { readChecks } from './turn.js';

const PR_QUERY = `
query($owner:String!,$name:String!,$number:Int!){
 repository(owner:$owner,name:$name){
  nameWithOwner stargazerCount isPrivate
  pullRequest(number:$number){
   number title body url state isDraft merged createdAt updatedAt mergeable reviewDecision additions deletions changedFiles
   baseRefName headRefName baseRefOid headRefOid authorAssociation
   author{login __typename}
   labels(first:20){nodes{name}}
   commits(first:30){totalCount nodes{commit{message authors(first:4){nodes{name email user{login}}}}}}
   last:commits(last:1){nodes{commit{oid committedDate statusCheckRollup{state contexts(first:100){pageInfo{hasNextPage endCursor} nodes{__typename ... on CheckRun{name conclusion} ... on StatusContext{context state}}}}}}}
   reviews(last:30){nodes{state submittedAt authorAssociation author{login __typename}}}
   comments(last:30){nodes{createdAt authorAssociation author{login __typename}}}
   userContentEdits(first:50){nodes{createdAt diff}}
   timelineItems(first:1,itemTypes:[RENAMED_TITLE_EVENT]){nodes{... on RenamedTitleEvent{previousTitle}}}
   closingIssuesReferences(first:5){nodes{
     number title state createdAt closedAt repository{nameWithOwner} author{login}
     assignees(first:5){nodes{login}}
     timelineItems(last:40,itemTypes:[CROSS_REFERENCED_EVENT]){nodes{... on CrossReferencedEvent{source{... on PullRequest{
       number title createdAt mergedAt closedAt author{login} repository{nameWithOwner}}}}}}
   }}
  }}}`;

const DOC_PATHS = {
  template: ['.github/PULL_REQUEST_TEMPLATE.md', '.github/pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md', 'pull_request_template.md', 'docs/PULL_REQUEST_TEMPLATE.md', 'docs/pull_request_template.md'],
  contributing: ['CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'docs/CONTRIBUTING.md', 'CONTRIBUTING.rst'],
  aiPolicy: ['AI_POLICY.md', '.github/AI_POLICY.md', 'docs/AI_POLICY.md', 'AI_USAGE_POLICY.md'],
};

export async function fetchRepoContext(gh, repo) {
  const [owner, name] = repo.split('/');
  const fields = Object.entries(DOC_PATHS).flatMap(([kind, paths]) =>
    paths.map((p, i) => `${kind}${i}: object(expression:"HEAD:${p}"){... on Blob{text}}`));
  const d = await gh.graphql(`query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
    nameWithOwner description stargazerCount primaryLanguage{name} defaultBranchRef{name} ${fields.join(' ')}}}`, { owner, name });
  const r = d.repository;
  const pick = (kind) => DOC_PATHS[kind].map((_, i) => r[`${kind}${i}`]?.text).find(Boolean) || '';
  return {
    repo: r.nameWithOwner, description: r.description || '', language: r.primaryLanguage?.name || '', stars: r.stargazerCount,
    defaultBranch: r.defaultBranchRef?.name || 'main',
    template: pick('template'), contributing: pick('contributing'), aiPolicy: pick('aiPolicy'),
  };
}

async function fetchFiles(gh, repo, number, count) {
  const pages = Math.min(3, Math.max(1, Math.ceil(count / 100)));
  const res = await Promise.all(Array.from({ length: pages }, (_, i) =>
    gh.get(`/repos/${repo}/pulls/${number}/files?per_page=100&page=${i + 1}`)));
  return res.flat().map((f) => ({
    path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions,
    patch: (f.patch || '').slice(0, 60_000),
  }));
}

async function fetchTree(gh, repo, sha) {
  try {
    const t = await gh.get(`/repos/${repo}/git/trees/${sha}?recursive=1`);
    return t.truncated ? null : t.tree.filter((e) => e.type === 'blob').map((e) => e.path);
  } catch {
    return null; // The path checks simply do not run without a tree.
  }
}

/**
 * How the author's earlier PRs fared, from their latest 100. Only what was
 * already known when this PR was opened counts. One search per author keeps us
 * clear of GitHub's burst limit.
 */
export function summarizeHistory(prs, repo, login, createdAt) {
  const here = repo.toLowerCase(), owner = here.split('/')[0], week = new Date(new Date(createdAt) - 7 * 864e5).toISOString();
  const h = { mergedHere: 0, openedHere: 0, rejectedHere: 0, mergedElsewhere: 0, rejectedElsewhere: 0, weekPrs: 0, weekRepos: 0 };
  const repos = new Set();
  for (const p of prs) {
    const name = p.repository?.nameWithOwner.toLowerCase();
    if (!name || p.createdAt >= createdAt) continue;
    const by = name.split('/')[0], merged = p.mergedAt && p.mergedAt < createdAt, rejected = !p.mergedAt && p.closedAt && p.closedAt < createdAt;
    if (name === here) { h.openedHere++; if (merged) h.mergedHere++; else if (rejected) h.rejectedHere++; }
    if (by === login.toLowerCase()) continue; // Merging into your own project proves nothing.
    if (p.createdAt >= week) { h.weekPrs++; repos.add(name); }
    if (by !== owner) { if (merged) h.mergedElsewhere++; else if (rejected) h.rejectedElsewhere++; }
  }
  h.weekRepos = repos.size;
  return h;
}

export async function fetchHistory(gh, repo, login, createdAt) {
  const d = await gh.graphql(`query($q:String!){search(type:ISSUE,first:100,query:$q){nodes{... on PullRequest{createdAt mergedAt closedAt repository{nameWithOwner}}}}}`,
    { q: `is:pr is:public author:${login} created:<${createdAt} sort:created-desc` });
  return summarizeHistory(d.search.nodes.filter((n) => n?.createdAt), repo, login, createdAt);
}

/** Large projects run hundreds of checks; keep paging only while something failed. */
async function fetchChecks(gh, owner, name, oid, rollup) {
  const nodes = [...rollup.contexts.nodes];
  let page = rollup.contexts.pageInfo;
  for (let i = 0; i < 4 && page?.hasNextPage && /^(FAILURE|ERROR)$/.test(rollup.state); i++) {
    const d = await gh.graphql(`query($owner:String!,$name:String!,$oid:GitObjectID!,$after:String){repository(owner:$owner,name:$name){object(oid:$oid){... on Commit{statusCheckRollup{contexts(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{__typename ... on CheckRun{name conclusion} ... on StatusContext{context state}}}}}}}}`,
      { owner, name, oid, after: page.endCursor });
    const c = d.repository.object?.statusCheckRollup?.contexts;
    if (!c) break;
    nodes.push(...c.nodes); page = c.pageInfo;
  }
  return readChecks(rollup.state, nodes, !page?.hasNextPage);
}

export async function fetchSnapshot(gh, repo, number, { context, asOfCreation = false } = {}) {
  const [owner, name] = repo.split('/');
  const [d, ctx] = await Promise.all([gh.graphql(PR_QUERY, { owner, name, number }), context || fetchRepoContext(gh, repo)]);
  const pr = d.repository?.pullRequest;
  if (!pr) throw new Error(`Pull request ${repo}#${number} not found.`);
  const login = pr.author?.login || 'ghost';
  const isBot = pr.author?.__typename === 'Bot';
  const [files, tree, history] = await Promise.all([
    fetchFiles(gh, repo, number, pr.changedFiles),
    fetchTree(gh, repo, pr.baseRefOid),
    login === 'ghost' || isBot ? null : fetchHistory(gh, repo, login, pr.createdAt).catch(() => null),
  ]);

  // GitHub says CONTRIBUTOR once something was merged, even if it is older than the latest 100.
  if (history && !asOfCreation && !history.mergedHere && pr.authorAssociation === 'CONTRIBUTOR') history.mergedHere = 1;

  let { title, body } = pr;
  if (asOfCreation) {
    title = pr.timelineItems.nodes[0]?.previousTitle ?? title;
    const first = pr.userContentEdits?.nodes?.filter((e) => e.diff != null).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (first) body = first.diff;
  }
  const opened = pr.createdAt;
  const rollup = asOfCreation ? null : pr.last.nodes[0]?.commit.statusCheckRollup;
  const checks = rollup ? await fetchChecks(gh, owner, name, pr.last.nodes[0].commit.oid, rollup) : null;
  const who = (x, at) => ({ by: x.author?.login || 'ghost', team: x.author?.__typename !== 'Bot' && /^(OWNER|MEMBER|COLLABORATOR)$/.test(x.authorAssociation), at, ...(x.state ? { state: x.state } : {}) });
  const issues = (pr.closingIssuesReferences?.nodes || []).filter(Boolean).map((i) => ({
    number: i.number, title: i.title, author: i.author?.login || 'ghost',
    closedBefore: Boolean(i.closedAt && i.closedAt < opened),
    ageHours: (new Date(opened) - new Date(i.createdAt)) / 36e5,
    assignees: asOfCreation ? [] : i.assignees.nodes.map((a) => a.login),
    rivals: i.timelineItems.nodes.map((t) => t.source).filter((s) => s?.number && s.number !== number
      && s.repository.nameWithOwner === repo && s.createdAt < opened && s.author?.login !== login
      && (s.mergedAt || !s.closedAt || s.closedAt > opened))
      .map((s) => ({ number: s.number, title: s.title, merged: Boolean(s.mergedAt && s.mergedAt < opened) })),
  }));

  return {
    repo, number, url: pr.url, title: title || '', body: body || '', createdAt: opened, state: pr.state, draft: pr.isDraft,
    author: { login, isBot, association: asOfCreation ? null : pr.authorAssociation, history },
    baseRef: pr.baseRefName, headRef: pr.headRefName, headSha: pr.headRefOid,
    additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles,
    labels: asOfCreation ? [] : pr.labels.nodes.map((l) => l.name),
    files, tree,
    commits: pr.commits.nodes.map(({ commit: c }) => ({ message: c.message, authors: c.authors.nodes.map((a) => ({ name: a.name, email: a.email, login: a.user?.login || null })) })),
    checks,
    activity: asOfCreation ? null : {
      updatedAt: pr.updatedAt, mergeable: pr.mergeable, reviewDecision: pr.reviewDecision, lastCommitAt: pr.last.nodes[0]?.commit.committedDate || null,
      reviews: (pr.reviews?.nodes || []).filter((r) => r.submittedAt).map((r) => who(r, r.submittedAt)), comments: (pr.comments?.nodes || []).map((c) => who(c, c.createdAt)),
    },
    issues, context: ctx,
  };
}

export async function listOpenPulls(gh, repo, { limit = Infinity, onPage = () => {} } = {}) {
  const [owner, name] = repo.split('/');
  const out = [];
  let after = null;
  while (out.length < limit) {
    const d = await gh.graphql(`query($owner:String!,$name:String!,$n:Int!,$after:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:$n,after:$after,orderBy:{field:CREATED_AT,direction:DESC}){
      pageInfo{hasNextPage endCursor} nodes{number title url isDraft createdAt updatedAt headRefOid mergeable authorAssociation author{login __typename} last:commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}`,
    { owner, name, n: Math.min(50, limit - out.length), after });
    if (!d.repository) throw new Error(`Repository ${repo} not found, or the token cannot see it.`);
    const p = d.repository.pullRequests;
    out.push(...p.nodes);
    onPage(out.length);
    if (!p.pageInfo.hasNextPage) break;
    after = p.pageInfo.endCursor;
  }
  return out;
}

/** Changes whenever a stored report could be out of date, so unchanged PRs cost no request at all. */
export const stampOf = (p) => [p.headRefOid, p.updatedAt, p.last?.nodes[0]?.commit.statusCheckRollup?.state || '-', p.mergeable === 'CONFLICTING' ? 'conflict' : '-'].join('|');
