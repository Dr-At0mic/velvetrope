/**
 * "Would this have helped me?" Rebuilds a project's recently decided outside
 * PRs as they looked when opened, reads them, and compares the suggestions with
 * what the maintainers did. Declined is not the same as bad: stale closures and
 * PRs that lost to another fix are declined too, so read the numbers with care.
 */
import { fetchSnapshot, fetchRepoContext } from './collect.js';
import { triage, laneOf } from './triage.js';
import { fingerprint, compare } from './duplicates.js';
import { pool } from './util.js';

const LIST = `query($o:String!,$n:String!,$a:String){repository(owner:$o,name:$n){pullRequests(states:[CLOSED,MERGED],first:50,after:$a,orderBy:{field:CREATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor}
 nodes{number mergedAt changedFiles authorAssociation author{login __typename} labels(first:10){nodes{name}} timelineItems(last:1,itemTypes:[CLOSED_EVENT]){nodes{... on ClosedEvent{actor{login}}}}}}}}`;

/** Chance that a declined PR ranks below a merged one, every author counting once. 0.5 is a coin flip. */
export function rankingQuality(rows) {
  const n = {};
  for (const r of rows) n[r.author] = (n[r.author] || 0) + 1;
  let won = 0, all = 0;
  for (const d of rows.filter((r) => !r.merged)) for (const m of rows.filter((r) => r.merged)) {
    const w = 1 / n[d.author] / n[m.author];
    all += w; won += w * (d.risk > m.risk ? 1 : d.risk === m.risk ? 0.5 : 0);
  }
  return all ? Number((won / all).toFixed(3)) : null;
}

export function summarize(repo, rows, model) {
  const m = rows.filter((r) => r.merged), d = rows.filter((r) => !r.merged), lane = (xs, l) => xs.filter((r) => l.includes(r.lane)).length;
  const part = (xs) => ({ total: xs.length, ready: lane(xs, ['ready']), newcomer: lane(xs, ['newcomer']), look: lane(xs, ['look']), flagged: lane(xs, ['flagged']) });
  return {
    repo, at: new Date().toISOString(), model, merged: part(m), declined: part(d), newcomersMerged: part(m.filter((r) => r.newcomer)),
    ranking: rankingQuality(rows), authors: new Set(rows.map((r) => r.author)).size, stale: d.filter((r) => r.labels.some((l) => /stale/i.test(l))).length,
    overlap: { declined: d.filter((r) => r.overlap).length, merged: m.filter((r) => r.overlap).length },
    wrong: m.filter((r) => r.lane === 'flagged').map((r) => ({ number: r.number, title: r.title })), missed: d.filter((r) => r.lane === 'ready').map((r) => ({ number: r.number, title: r.title })),
  };
}

export async function backtest(gh, repo, { reviewer = null, limit = 60, onStep = () => {}, onRow = () => {}, onError = () => {} } = {}) {
  const [o, n] = repo.split('/'), merged = [], declined = [];
  let after = null;
  for (let i = 0; i < 12 && (merged.length < limit || declined.length < limit); i++) {
    const { repository: r } = await gh.graphql(LIST, { o, n, a: after });
    if (!r) throw new Error(`Repository ${repo} not found, or the token cannot see it.`);
    for (const p of r.pullRequests.nodes) {
      if (p.author?.__typename !== 'User' || /^(OWNER|MEMBER|COLLABORATOR)$/.test(p.authorAssociation) || !p.changedFiles || p.changedFiles > 300) continue;
      // Closed by its own author is a change of mind, not a decision.
      if (p.mergedAt) { if (merged.length < limit) merged.push(p); } else if (p.timelineItems.nodes[0]?.actor?.login !== p.author.login && declined.length < limit) declined.push(p);
    }
    after = r.pullRequests.pageInfo.endCursor;
    if (!r.pullRequests.pageInfo.hasNextPage) break;
  }
  if (merged.length < 5 || declined.length < 5) throw new Error(`${repo} has too few decided pull requests from outside the team (${merged.length} merged, ${declined.length} declined). It needs at least 5 of each.`);
  const context = await fetchRepoContext(gh, repo), plan = [...merged, ...declined];
  onStep(plan.length);
  const rows = (await pool(plan, 3, async (p) => {
    try {
      const s = await fetchSnapshot(gh, repo, p.number, { context, asOfCreation: true }), r = await triage(s, { reviewer });
      // Checks and replies were not rebuilt, so every PR counts as ready to look at.
      const row = { number: p.number, title: s.title, author: r.author, merged: Boolean(p.mergedAt), labels: p.labels.nodes.map((l) => l.name), risk: r.risk, verdict: r.verdict, change: r.change, newcomer: r.newcomer, lane: laneOf({ ...r, turn: null }), createdAt: r.createdAt, touches: fingerprint(s), signals: r.signals };
      onRow(row);
      return row;
    } catch (e) { onError(p.number, e); return null; }
  })).filter(Boolean);
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++)
    if (rows[i].author !== rows[j].author && Math.abs(new Date(rows[i].createdAt) - new Date(rows[j].createdAt)) < 30 * 864e5 && compare(rows[i], rows[j])) rows[i].overlap = rows[j].overlap = true;
  return { summary: summarize(repo, rows, reviewer?.model || null), rows };
}
