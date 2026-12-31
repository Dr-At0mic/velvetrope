/**
 * Finds open PRs that change the same thing. Two PRs are grouped when they edit
 * the same lines AND share a second trait: the linked issue, some of the new
 * code, or the wording of the title. Editing the same lines alone happens by
 * chance, so it is not enough. Being in a group never lowers a PR's score.
 */
import { isTest, isDoc, isLock } from './signals.js';

const hash = (t) => { let h = 5381; for (let i = 0; i < t.length; i++) h = (Math.imul(h, 33) ^ t.charCodeAt(i)) >>> 0; return h; };
const STOP = new Set('with from when that this into have does dont fix fixes fixed feat chore docs test tests avoid make allow support handle keep update remove improve using instead should for and the not'.split(' '));
const words = (t) => new Set((t.toLowerCase().replace(/^\s*(\[[^\]]*\]|\w+(\([^)]*\))?!?:)/, '').match(/[a-z_]{3,}/g) || []).filter((w) => !STOP.has(w)));

/** What a PR touches, small enough to store with the report. */
export function fingerprint(s) {
  const main = s.files.filter((f) => f.patch && !isTest(f.path) && !isLock(f.path)), code = main.filter((f) => !isDoc(f.path));
  const lines = {}, added = new Set();
  for (const f of (code.length ? code : main).slice(0, 40)) {
    const at = new Set(); let n = 0;
    for (const l of f.patch.split('\n')) {
      const m = l.match(/^@@ -(\d+)/);
      if (m) { n = Number(m[1]); continue; }
      if (l[0] === '-') { at.add(n); n++; } else if (l[0] === '+') {
        at.add(n);
        const t = l.slice(1).replace(/\s+/g, '');
        if (t.length >= 14 && !/^(\/\/|\*|\/\*|#)/.test(t) && added.size < 300) added.add(hash(t));
      } else n++;
    }
    lines[f.path] = [...at].slice(0, 400);
  }
  return { lines, added: [...added], issues: s.issues.map((i) => i.number) };
}

export function compare(a, b) {
  const x = a.touches, y = b.touches;
  let same = 0; const files = [];
  for (const [p, ls] of Object.entries(x.lines)) {
    if (!y.lines[p]) continue;
    const other = new Set(y.lines[p]), k = ls.filter((n) => other.has(n) || other.has(n - 1) || other.has(n + 1)).length;
    if (k) { same += k; files.push(p); }
  }
  const issue = x.issues.find((i) => y.issues.includes(i));
  const other = new Set(y.added), code = x.added.filter((h) => other.has(h)).length;
  const u = words(a.title), v = words(b.title), hit = [...u].filter((w) => v.has(w)).length, title = hit / Math.max(1, Math.min(u.size, v.size));
  if (!same) return issue && Object.keys(x.lines).some((p) => y.lines[p]) ? { files: Object.keys(x.lines).filter((p) => y.lines[p]), why: [`both target #${issue}`, 'same file'] } : null;
  const size = (z) => Object.values(z.lines).reduce((n, l) => n + l.length, 0), share = same / Math.max(1, Math.min(size(x), size(y)));
  // A big PR brushes against many small ones. Without a shared issue, the overlap must be a real part of the smaller change.
  if (!issue && share < 0.2) return null;
  const why = ['edit the same lines'];
  if (issue) why.push(`both target #${issue}`);
  if (code && (code >= 3 || code / Math.min(x.added.length, y.added.length) >= 0.3)) why.push('share some of the new code');
  if (hit >= 2 && title >= 0.4) why.push('have similar titles');
  return why.length > 1 ? { files, why } : null;
}

/** Groups of two or more, best starting point first. */
export function findDuplicates(reports) {
  const rs = reports.filter((r) => r.touches), byKey = new Map(), seen = new Set(), links = new Map();
  const linked = (a, b) => links.get(a)?.get(b);
  for (const r of rs) for (const p of Object.keys(r.touches.lines)) { const k = `${r.repo}\n${p}`; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(r); }
  for (const xs of byKey.values()) for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
    const k = `${xs[i].repo}:${xs[i].number}:${xs[j].number}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const c = compare(xs[i], xs[j]);
    if (c) for (const [a, b] of [[xs[i], xs[j]], [xs[j], xs[i]]]) { if (!links.has(a)) links.set(a, new Map()); links.get(a).set(b, c); }
  }
  // Links chain (A like B, B like C), so a PR joins a group only when it matches more than half of it.
  const groups = [], placed = new Set();
  for (const [r, near] of [...links].sort((a, b) => b[1].size - a[1].size)) {
    if (placed.has(r)) continue;
    const members = new Set([r]);
    for (const n of [...near.keys()].sort((a, b) => links.get(b).size - links.get(a).size))
      if (!placed.has(n) && [...members].filter((m) => linked(m, n)).length > members.size / 2) members.add(n);
    if (members.size < 2) continue;
    const g = { members, why: new Set(), files: new Set() };
    for (const a of members) { placed.add(a); for (const b of members) { const c = linked(a, b); c?.why.forEach((w) => g.why.add(w)); c?.files.forEach((f) => g.files.add(f)); } }
    groups.push(g);
  }
  return groups.map((g) => {
    const has = (r, id) => r.signals.some((s) => s.id === id);
    const points = (r) => (r.turn?.who !== 'author' ? 2 : 0) + (has(r, 'code_with_tests') ? 2 : 0) + (/slop|spam/.test(r.verdict) ? -2 : 0);
    const members = [...g.members].sort((a, b) => points(b) - points(a) || a.createdAt.localeCompare(b.createdAt));
    const [first] = members, facts = [first.turn?.who !== 'author' && 'ready for review', has(first, 'code_with_tests') && 'has tests', members.every((r) => first.createdAt <= r.createdAt) && 'opened first'].filter(Boolean);
    return { repo: first.repo, numbers: members.map((r) => r.number), why: [...g.why], files: [...g.files].slice(0, 5), start: first.number, startWhy: facts };
  }).sort((a, b) => b.numbers.length - a.numbers.length || b.start - a.start);
}
