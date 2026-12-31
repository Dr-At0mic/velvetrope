import { asset } from './assets.js';
import { collectSignals, isTest, isLock } from './signals.js';
import { reviewSignals, around } from './llm.js';
import { score, adapt } from './score.js';
import { fetchSnapshot, fetchRepoContext, listOpenPulls, stampOf } from './collect.js';
import { turnOf } from './turn.js';
import { fingerprint, findDuplicates } from './duplicates.js';
import { draftReply } from './reply.js';
import { pool } from './util.js';

/** Raise this when stored reports must be read again. */
export const VERSION = 3;
const load = (f) => JSON.parse(asset(f));
let shipped;
/** Two shipped weight sets: with and without the local model's reading. */
export const models = () => (shipped ??= { full: load('./model.full.json'), rules: load('./model.rules.json') });

export function revisionOf(s) {
  // Re-read a PR when its code, title or description changes, not on every comment.
  let h = 5381;
  for (const c of `${s.title}\n${s.body}`) h = (Math.imul(h, 33) ^ c.charCodeAt(0)) >>> 0;
  return `${s.headSha}:${h}`;
}

/** Snapshot in, report out. `reviewer` is optional: rules alone still work. */
export async function triage(snapshot, { reviewer = null, decisions = [] } = {}) {
  const signals = collectSignals(snapshot);
  let review = null, reviewError = null;
  if (reviewer) {
    try { review = await reviewer.review(snapshot); } catch (e) { reviewError = e.message; }
  }
  const all = review ? [...signals, ...reviewSignals(review)] : signals;
  const model = adapt(review ? models().full : models().rules, decisions);
  const report = {
    repo: snapshot.repo, number: snapshot.number, url: snapshot.url, title: snapshot.title, author: snapshot.author.login,
    createdAt: snapshot.createdAt, draft: snapshot.draft, additions: snapshot.additions, deletions: snapshot.deletions, changedFiles: snapshot.changedFiles,
    newcomer: snapshot.author.history ? snapshot.author.history.mergedHere === 0 : null,
    issues: snapshot.issues.map((i) => i.number), area: areaOf(snapshot), touches: fingerprint(snapshot), v: VERSION,
    revision: revisionOf(snapshot), ...score(all, model),
    summary: review?.summary || null, questions: review?.questions || [], reviewError,
    readBy: review ? reviewer.model : null, learnedFrom: model.adaptedFrom || 0,
  };
  return refreshStatus(report, snapshot);
}

/** The parts that change without a new commit: checks, conflicts, labels, who answered last. */
export function refreshStatus(report, s) {
  const r = { ...report, checks: s.checks?.state || null, labels: s.labels, draft: s.draft, turn: turnOf(s) };
  r.reply = draftReply(r);
  return r;
}

/** Which part of the project this is about: a "[Tag]" or "scope:" in the title, else the folder most files share. */
export function areaOf(s) {
  const m = s.title.match(/^\s*\[([^\]]{2,30})\]/) || s.title.match(/^\s*\w+\(([^)]{2,30})\)!?:/);
  if (m) return m[1].trim().toLowerCase();
  const n = {};
  for (const f of s.files) { const p = f.path.split('/'), k = p.length === 1 ? 'top folder' : /^(packages|apps|crates|src|lib|libs|modules|plugins|extensions)$/.test(p[0]) && p.length > 2 ? p.slice(0, 2).join('/') : p[0]; n[k] = (n[k] || 0) + 1; }
  return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || 'none';
}

/**
 * Reads the open queue. The whole list is always fetched; `limit` caps how many
 * new or changed PRs are read in one go, newest first. With a store, the next
 * scan carries on where this one stopped, so a large backlog fills up by itself.
 * Changing the model does not re-read old reports (that could cost money); `fresh` does.
 * A PR whose head, activity, checks and conflicts are unchanged costs no request.
 */
export async function scan(gh, repo, { store = null, reviewer = null, limit = 50, everyone = false, fresh = false, onList = () => {}, onReport = () => {}, onError = () => {} } = {}) {
  const [context, pulls] = await Promise.all([fetchRepoContext(gh, repo), listOpenPulls(gh, repo, { onPage: onList })]);
  repo = context.repo;
  const outside = pulls.filter((p) => everyone || (p.author?.__typename !== 'Bot' && !/^(OWNER|MEMBER|COLLABORATOR)$/.test(p.authorAssociation)));
  store?.closeMissing(repo, pulls.map((p) => p.number));
  store?.setQueue(repo, { at: new Date().toISOString(), open: pulls.length, outside: outside.map((p) => ({ number: p.number, title: p.title, url: p.url, author: p.author?.login || 'ghost', createdAt: p.createdAt, updatedAt: p.updatedAt })) });
  const decisions = store?.decisions(repo) || [], ready = [], todo = [];
  for (const p of outside) {
    const old = fresh ? null : store?.get(repo, p.number), usable = old?.v === VERSION && (!reviewer || old.readBy);
    if (usable && old.stamp === stampOf(p)) ready.push(old); else todo.push({ p, old: usable ? old : null });
  }
  // Known PRs that moved come first: their answer is already on the maintainer's screen.
  const batch = [...todo.filter((t) => t.old), ...todo.filter((t) => !t.old)].slice(0, limit);
  const read = await pool(batch, 4, async ({ p, old }) => {
    try {
      const snapshot = await fetchSnapshot(gh, repo, p.number, { context });
      const reused = old?.revision === revisionOf(snapshot);
      const report = { ...(reused ? refreshStatus(old, snapshot) : await triage(snapshot, { reviewer, decisions })), stamp: stampOf(p) };
      store?.save(report);
      onReport(report, { reused, total: batch.length });
      return report;
    } catch (e) { onError(p.number, e); return null; }
  });
  const reports = order([...ready, ...read.filter(Boolean)]);
  return { repo, open: pulls.length, outside: outside.length, skipped: pulls.length - outside.length, unread: outside.length - reports.length, reports, duplicates: findDuplicates(reports) };
}

export const LANES = {
  ready: { title: 'Review first', hint: 'Looks genuine and is ready for you.' },
  newcomer: { title: 'New here, checks out on paper', hint: 'Nothing merged here yet, but the problem is stated and the change is tested or small. No concern about the change itself. Not a promise that it is right.' },
  look: { title: 'Needs a human look', hint: 'The evidence is mixed or thin.' },
  waiting: { title: 'Waiting for the author', hint: 'Not your move: something has to happen on their side first.' },
  flagged: { title: 'Looks like low effort', hint: 'Several concerns, at least one about the change itself. Check them before acting.' },
};
/** Where a PR belongs in the queue: its suggestion, whose turn it is, and what the change shows on its own. */
export function laneOf(r) {
  if (r.verdict === 'slop' || r.verdict === 'spam') return 'flagged';
  if (r.turn?.who === 'author') return 'waiting';
  if (r.verdict === 'genuine') return 'ready';
  return r.change === 'solid' ? 'newcomer' : 'look';
}
const RANK = Object.fromEntries(Object.keys(LANES).map((k, i) => [k, i]));
/** Best use of review time first; inside a lane, lowest risk, then longest waiting. */
export const order = (rs) => [...rs].sort((a, b) => RANK[laneOf(a)] - RANK[laneOf(b)] || Math.round(a.risk * 10) - Math.round(b.risk * 10) || a.createdAt.localeCompare(b.createdAt));

/** One slower look at a single PR with the surrounding code. Stored next to the report. */
export async function deepRead(gh, repo, number, { store = null, reviewer }) {
  if (!reviewer) throw new Error('A deeper read needs a model. Choose one in Settings.');
  const snapshot = await fetchSnapshot(gh, repo, number);
  const files = snapshot.files.filter((f) => f.patch && f.status !== 'added' && f.status !== 'removed' && !isTest(f.path) && !isLock(f.path)).slice(0, 6), sources = {};
  await pool(files, 3, async (f) => {
    try {
      const x = await gh.get(`/repos/${snapshot.repo}/contents/${f.path.split('/').map(encodeURIComponent).join('/')}?ref=${snapshot.headSha}`);
      if (x.encoding === 'base64') sources[f.path] = around(f.patch, Buffer.from(x.content, 'base64').toString('utf8'));
    } catch { /* The diff alone still helps. */ }
  });
  const deep = { ...(await reviewer.deepen(snapshot, sources)), at: new Date().toISOString(), revision: revisionOf(snapshot), files: Object.keys(sources) };
  const old = store?.get(snapshot.repo, number);
  if (old) store.save({ ...old, deep });
  return deep;
}
