import test from 'node:test';
import assert from 'node:assert/strict';
import { turnOf, readChecks } from '../src/turn.js';
import { fingerprint, findDuplicates } from '../src/duplicates.js';
import { rankingQuality, summarize } from '../src/backtest.js';
import { scan, areaOf } from '../src/triage.js';
import { Store } from '../src/store.js';
import { snap, file, issue } from './fixtures.js';

const act = (o) => ({ mergeable: 'MERGEABLE', reviewDecision: null, lastCommitAt: '2026-12-01T00:00:00Z', reviews: [], comments: [], ...o });
const ids = (s) => { const t = turnOf(s); return [t.who, ...t.reasons.map((r) => r.id)]; };
const by = (who, at, team = false) => ({ by: who, at, team });

test('whose turn it is', () => {
  assert.deepEqual(ids(snap()), ['you', 'new']);
  assert.deepEqual(ids(snap({ draft: true })), ['author', 'draft']);
  assert.deepEqual(ids(snap({ activity: act({ mergeable: 'CONFLICTING' }) })), ['author', 'conflict']);
  assert.deepEqual(ids(snap({ activity: act({ comments: [by('kim', '2026-12-05', true)] }) })), ['author', 'answered']);
  assert.deepEqual(ids(snap({ activity: act({ comments: [by('kim', '2026-12-05', true), by('sam', '2026-12-06')] }) })), ['you', 'updated']);
  assert.deepEqual(ids(snap({ activity: act({ reviewDecision: 'APPROVED', reviews: [by('kim', '2026-12-05', true)] }) })), ['you', 'approved']);
  assert.deepEqual(ids(snap({ activity: act({ comments: [by('passer-by', '2026-12-05')] }) })), ['you', 'new']);
});
test('checks: a missing sign-off is the author\'s move, a workflow approval is yours, a hidden failure is still shown', () => {
  const c = (name, conclusion) => ({ name, conclusion });
  const dco = readChecks('FAILURE', [c('DCO', 'ACTION_REQUIRED'), c('build', 'SUCCESS')]);
  assert.deepEqual(ids(snap({ checks: dco })), ['author', 'sign_off']);
  assert.deepEqual(ids(snap({ checks: readChecks('PENDING', [c('deploy', 'ACTION_REQUIRED')]) })), ['you', 'action', 'new']);
  assert.deepEqual(ids(snap({ checks: readChecks('FAILURE', [c('build', 'SUCCESS')], false) })), ['author', 'failing']);
  assert.deepEqual(readChecks('SUCCESS', [c('build', 'SUCCESS')]).failed, []);
});
const rep = (number, title, patch, o = {}) => ({ repo: 'acme/widget', number, title, author: `u${number}`, createdAt: `2026-12-0${number}`, verdict: 'unsure', signals: [], touches: fingerprint(snap({ files: [file('src/render.js', patch)], ...o })) });
test('duplicates need the same lines and a second shared trait', () => {
  const at = (n, l) => `@@ -${n},3 +${n},3 @@\n x\n-old line\n+${l}`;
  const a = rep(1, 'Guard empty list in render', at(10, 'if (!list.length) return null;')), b = rep(2, 'render: handle empty list', at(10, 'if (list.length === 0) return "";'));
  const [g] = findDuplicates([a, b]);
  assert.deepEqual(g.numbers, [1, 2]); assert.equal(g.start, 1);
  assert.equal(findDuplicates([a, rep(3, 'Rename the colour option', at(10, 'const color = options.colour;'))]).length, 0, 'same line, nothing else');
  assert.equal(findDuplicates([a, rep(4, 'Guard empty list in render', at(400, 'if (!rows.length) return [];'))]).length, 0, 'similar title, other place');
  const same = { issues: [issue()] };
  assert.equal(findDuplicates([rep(5, 'Alpha', at(10, 'first way to do it'), same), rep(6, 'Beta', at(200, 'second way to do it'), same)]).length, 1, 'same issue and file');
});
test('area comes from the title, else from the files', () => {
  assert.equal(areaOf(snap({ title: '[DevTools] Fix' })), 'devtools'); assert.equal(areaOf(snap({ title: 'fix(css): x' })), 'css');
  assert.equal(areaOf(snap({ files: [file('packages/core/a.js', '+1'), file('docs/x.md', '+1'), file('packages/core/b.js', '+1')] })), 'packages/core');
});
test('ranking quality counts every author once', () => {
  const r = (author, merged, risk) => ({ author, merged, risk });
  assert.equal(rankingQuality([r('a', true, 0.1), r('b', false, 0.9)]), 1);
  assert.equal(rankingQuality([r('a', true, 0.5), r('b', false, 0.9), ...Array(20).fill(r('c', false, 0.1))]), 0.5);
  const s = summarize('a/b', [{ ...r('a', true, 0.1), lane: 'flagged', labels: [], number: 1, title: 'x' }, { ...r('b', false, 0.9), lane: 'look', labels: ['Stale'] }], null);
  assert.equal(s.wrong[0].number, 1); assert.equal(s.stale, 1);
});

/** Just enough GitHub for a scan: N open PRs, every full read counted. */
function fakeHub(n) {
  const hub = { reads: [], state: 'SUCCESS', touched: {} };
  const light = (i) => ({ number: i, title: `PR ${i}`, url: `https://github.com/acme/widget/pull/${i}`, isDraft: false, createdAt: '2026-01-01', updatedAt: hub.touched[i] || '2026-01-01', headRefOid: `sha${i}`, mergeable: 'MERGEABLE', authorAssociation: 'NONE', author: { login: `u${i}`, __typename: 'User' }, last: { nodes: [{ commit: { statusCheckRollup: { state: hub.state } } }] } });
  hub.graphql = async (q, v) => {
    if (q.includes('states:OPEN')) { const from = Number(v.after || 0), nodes = Array.from({ length: Math.min(v.n, n - from) }, (_, i) => light(from + i + 1)); return { repository: { pullRequests: { nodes, pageInfo: { hasNextPage: from + nodes.length < n, endCursor: String(from + nodes.length) } } } }; }
    if (q.includes('search(')) return { search: { nodes: [] } };
    if (q.includes('$number')) {
      hub.reads.push(v.number);
      const p = light(v.number), empty = { nodes: [] };
      return { repository: { pullRequest: { ...p, body: 'Fixes a crash.', state: 'OPEN', additions: 1, deletions: 0, changedFiles: 1, baseRefName: 'main', headRefName: 'x', baseRefOid: 'b', reviewDecision: null, labels: empty, commits: empty, reviews: empty, comments: empty, userContentEdits: empty, timelineItems: empty, closingIssuesReferences: empty, last: { nodes: [{ commit: { oid: 'o', committedDate: '2026-01-01', statusCheckRollup: { state: hub.state, contexts: { pageInfo: { hasNextPage: false }, nodes: [{ name: 'build', conclusion: hub.state }] } } } }] } } } };
    }
    return { repository: { nameWithOwner: 'acme/widget', description: '', stargazerCount: 1, defaultBranchRef: { name: 'main' } } };
  };
  hub.get = async (p) => (p.includes('/git/trees/') ? { tree: [] } : [{ filename: 'src/a.js', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n+x' }]);
  return hub;
}
test('a backlog larger than one batch is listed whole, fills up scan by scan, and costs nothing when unchanged', async () => {
  const store = new Store(':memory:'), hub = fakeHub(620);
  const one = await scan(hub, 'acme/widget', { store, limit: 400 });
  assert.equal(one.open, 620); assert.equal(one.unread, 220); assert.equal(store.fact('acme/widget', 'queue').outside.length, 620);
  const two = await scan(hub, 'acme/widget', { store, limit: 400 });
  assert.equal(two.unread, 0); assert.equal(hub.reads.length, 620);
  await scan(hub, 'acme/widget', { store, limit: 400 });
  assert.equal(hub.reads.length, 620, 'nothing changed, nothing read');
  hub.touched[5] = '2026-02-01';
  await scan(hub, 'acme/widget', { store, limit: 400 });
  assert.deepEqual(hub.reads.slice(620), [5]);
  store.close();
});
test('checks that start failing move a PR to its author without asking the model again', async () => {
  const store = new Store(':memory:'), hub = fakeHub(1); let asked = 0;
  const reviewer = { model: 'm', review: async () => { asked++; return { summary: 's', claim_match: 'full', problem: 'plausible', value: 'minor', promotional: false, concerns: [], questions: [] }; } };
  assert.equal((await scan(hub, 'acme/widget', { store, reviewer })).reports[0].turn.who, 'you');
  hub.state = 'FAILURE';
  const r = (await scan(hub, 'acme/widget', { store, reviewer })).reports[0];
  assert.equal(r.turn.who, 'author'); assert.match(r.reply, /checks are failing/); assert.equal(asked, 1);
  store.close();
});
