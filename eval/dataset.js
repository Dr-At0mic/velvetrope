/**
 * Builds the evaluation set from decisions maintainers already made in public:
 *   slop    closed, unmerged PRs a maintainer labelled as slop
 *   spam    closed, unmerged PRs a maintainer labelled as spam
 *   genuine merged PRs by outside contributors to the same repositories
 * Every snapshot is rebuilt as of PR creation, so labels, renames, CI and later
 * history do not leak. Raw data stays in eval/data (git-ignored).
 */
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { GitHub, findToken } from '../src/github.js';
import { fetchSnapshot, fetchRepoContext } from '../src/collect.js';
import { pool, sleep } from '../src/util.js';

const DIR = new URL('./data/', import.meta.url);
const PER_REPO = 5, WANT = { slop: 200, spam: 60 }, SINCE = '2025-07-01';
mkdirSync(DIR, { recursive: true });
const gh = new GitHub(await findToken());
// GitHub's burst limit punishes parallel searches: space calls out, and sit out any Retry-After.
const call = gh.request.bind(gh);
let slot = 0;
gh.request = async (...a) => {
  for (let i = 0; ; i++) {
    const at = Math.max(Date.now(), slot); slot = at + 120;
    await sleep(at - Date.now());
    try { return await call(...a); } catch (e) {
      if (!/rate limit/i.test(e.message) || i >= 4) throw e;
      console.log('burst limit: pausing 5 min'); slot = Date.now() + 305_000;
    }
  }
};

const outside = (p) => p.type === 'User' && !/^(OWNER|MEMBER|COLLABORATOR)$/.test(p.assoc);
/** REST search has its own clear allowance: 30 requests a minute. */
async function search(q) {
  const r = await gh.get(`/search/issues?per_page=100&q=${encodeURIComponent(q)}`);
  await sleep(1900);
  return r.items.map((i) => ({ repo: i.repository_url.split('/repos/')[1], number: i.number, author: i.user?.login, type: i.user?.type, assoc: i.author_association, createdAt: i.created_at }));
}
const windows = [];
for (let d = new Date(SINCE); d < new Date(); d.setUTCMonth(d.getUTCMonth() + 3)) {
  const e = new Date(d); e.setUTCMonth(e.getUTCMonth() + 3);
  windows.push(`${d.toISOString().slice(0, 10)}..${e.toISOString().slice(0, 10)}`);
}
const found = [];
for (const [cls, labels] of [['slop', ['slop', '"ai slop"', 'ai-slop']], ['spam', ['spam']]])
  for (const l of labels) for (const w of windows) found.push(...(await search(`is:pr is:closed is:unmerged is:public label:${l} created:${w}`)).map((p) => ({ ...p, cls })));

// Popular, original projects only; and their merged PRs by outsiders, from one cheap query each.
const info = new Map();
await pool([...new Set(found.map((p) => p.repo))], 3, async (repo) => {
  const [owner, name] = repo.split('/');
  try {
    const { repository: r } = await gh.graphql(`query($owner:String!,$name:String!){repository(owner:$owner,name:$name){stargazerCount isFork
      pullRequests(states:MERGED,first:100,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number createdAt authorAssociation author{login __typename}}}}}`, { owner, name });
    if (r.stargazerCount >= 50 && !r.isFork) info.set(repo, r.pullRequests.nodes.map((p) => ({ repo, number: p.number, author: p.author?.login, type: p.author?.__typename, assoc: p.authorAssociation, createdAt: p.createdAt, cls: 'genuine' })).filter((p) => outside(p) && p.createdAt > SINCE));
  } catch { /* Gone or renamed since. */ }
});

// Deterministic shuffle so one busy month or repository does not dominate.
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const all = found.filter((p) => outside(p) && info.has(p.repo)).sort((a, b) => hash(a.repo + a.number) - hash(b.repo + b.number));
const perRepo = {}, perAuthor = {}, picked = { slop: [], spam: [] };
const seen = new Set();
for (const p of all) {
  const id = `${p.repo}#${p.number}`, rk = `${p.cls}:${p.repo}`;
  if (seen.has(id) || (perRepo[rk] || 0) >= PER_REPO || (perAuthor[p.author] || 0) >= 3 || picked[p.cls].length >= WANT[p.cls]) continue;
  seen.add(id); perRepo[rk] = (perRepo[rk] || 0) + 1; perAuthor[p.author] = (perAuthor[p.author] || 0) + 1; picked[p.cls].push(p);
}
const bad = [...picked.slop, ...picked.spam];
const need = {};
for (const p of bad) need[p.repo] = (need[p.repo] || 0) + 1;
const genuine = Object.entries(need).flatMap(([repo, n]) => [...info.get(repo)].sort((a, b) => hash(repo + a.number) - hash(repo + b.number)).slice(0, n));
const plan = [...bad, ...genuine].filter((p) => p.cls !== 'genuine' || !seen.has(`${p.repo}#${p.number}`));
console.log(`candidates ${all.length}; planned slop ${picked.slop.length}, spam ${picked.spam.length}, genuine ${genuine.length}, repos ${Object.keys(need).length}`);

const have = new Set(readdirSync(DIR));
const contexts = new Map();
let ok = 0, failed = 0;
await pool(plan, 3, async (p) => {
  const file = `${p.repo.replace('/', '__')}__${p.number}.json`;
  if (have.has(file)) { ok++; return; }
  try {
    if (!contexts.has(p.repo)) contexts.set(p.repo, fetchRepoContext(gh, p.repo));
    const snapshot = await fetchSnapshot(gh, p.repo, p.number, { context: await contexts.get(p.repo), asOfCreation: true });
    writeFileSync(new URL(file, DIR), JSON.stringify({ label: p.cls, snapshot }));
    if (++ok % 50 === 0) console.log(`${ok}/${plan.length}`);
  } catch (e) { failed++; console.log(`skip ${p.repo}#${p.number}: ${e.message.slice(0, 140)}`); }
});
console.log(`done: ${ok} saved, ${failed} skipped`);
