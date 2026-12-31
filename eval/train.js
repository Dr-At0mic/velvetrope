/**
 * Learns the shipped weights and measures them honestly.
 *   - Repositories are split into train and test; no repository is in both.
 *   - Test rows whose author also appears in train are dropped.
 *   - Thresholds come from out-of-fold predictions on train only.
 *   - The weights that are measured are the weights that ship.
 * Usage: node eval/train.js [model] [--cv] [--signals] [--errors] [--write]
 * --cv never looks at the test set; use it while changing signals.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { collectSignals, SIGNAL_IDS } from '../src/signals.js';
import { groundReview, reviewSignals, REVIEW_IDS } from '../src/llm.js';
import { train, features, score } from '../src/score.js';

const DIR = new URL('./data/', import.meta.url);
const args = process.argv.slice(2), write = args.includes('--write'), model = args.find((a) => !a.startsWith('--'));
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return (h ^ (h >>> 13)) >>> 0; };
const reviews = model ? JSON.parse(readFileSync(new URL(`./_reviews.${model.replace(/[^\w.-]/g, '_')}.json`, DIR))) : {};
let rows = readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).map((f) => {
  const { label, snapshot: s } = JSON.parse(readFileSync(new URL(f, DIR)));
  const rules = collectSignals(s), rev = reviews[f] ? reviewSignals(groundReview(reviews[f], s)) : null;
  return { f, label, repo: s.repo, author: s.author.login, newcomer: !(s.author.history?.mergedHere > 0), y: label === 'genuine' ? 0 : 1, rules, full: rev ? [...rules, ...rev] : null };
});
if (model) rows = rows.filter((r) => r.full);
const isTest = (r) => hash(r.repo) % 10 < 4;
const tr = rows.filter((r) => !isTest(r)), trAuthors = new Set(tr.map((r) => r.author)), te = rows.filter((r) => isTest(r) && !trAuthors.has(r.author));
const count = (xs) => ['genuine', 'slop', 'spam'].map((l) => `${xs.filter((r) => r.label === l).length} ${l}`).join(', ');
console.log(`train: ${count(tr)} from ${new Set(tr.map((r) => r.repo)).size} repos\ntest:  ${count(te)} from ${new Set(te.map((r) => r.repo)).size} repos`);

const auc = (p) => { const a = p.filter((r) => r.y), b = p.filter((r) => !r.y); let n = 0; for (const x of a) for (const z of b) n += x.p > z.p ? 1 : x.p === z.p ? 0.5 : 0; return n / a.length / b.length; };
const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))]; };
function build(kind, ids) {
  const X = tr.map((r) => ({ ...r, x: features(r[kind].filter((s) => ids.includes(s.id))) }));
  const n1 = X.filter((r) => r.y).length, n0 = X.length - n1;
  const weigh = (xs) => xs.map((r) => ({ ...r, weight: xs.length / 2 / (r.y ? n1 : n0) }));
  const oof = [];
  for (let k = 0; k < 5; k++) {
    const m = train(weigh(X.filter((r) => hash(r.repo + 'f') % 5 !== k)), ids);
    for (const r of X.filter((q) => hash(q.repo + 'f') % 5 === k)) oof.push({ y: r.y, p: 1 / (1 + Math.exp(-(m.bias + Object.entries(r.x).reduce((n, [i, v]) => n + m.weights[i] * v, 0)))) });
  }
  console.log(`\n   cross-validated AUC on train: ${auc(oof).toFixed(3)}`);
  if (args.includes('--cv')) return null;
  const m = train(weigh(X), ids);
  const bad = X.filter((r) => r.y).map((r) => ({ x: r.x, y: r.label === 'spam' ? 1 : 0 }));
  const ns = bad.filter((r) => r.y).length || 1;
  const spam = train(bad.map((r) => ({ ...r, weight: bad.length / 2 / (r.y ? ns : bad.length - ns) })), ids, { signed: false });
  const round = (w) => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Number(v.toFixed(3))]));
  const high = quantile(oof.filter((r) => !r.y).map((r) => r.p), 0.96), low = Math.min(high, quantile(oof.filter((r) => r.y).map((r) => r.p), 0.1));
  return { bias: Number(m.bias.toFixed(3)), weights: round(m.weights), spam: { bias: Number(spam.bias.toFixed(3)), weights: round(spam.weights) }, high: Number(high.toFixed(4)), low: Number(low.toFixed(4)) };
}
const wilson = (k, n) => { if (!n) return 'n/a'; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / 2 / n, e = z * Math.sqrt(p * (1 - p) / n + z * z / 4 / n / n); return `${(100 * p).toFixed(1)}% (${k}/${n}, 95% CI ${(100 * (c - e) / d).toFixed(0)}-${(100 * (c + e) / d).toFixed(0)}%)`; };
function report(name, kind, m, ids) {
  const res = te.map((r) => { const s = score(r[kind].filter((x) => ids.includes(x.id)), m); return { ...r, v: s.verdict, p: s.risk, solid: s.verdict === 'unsure' && s.change === 'solid' }; });
  const g = res.filter((r) => !r.y), b = res.filter((r) => r.y), neg = (r) => r.v === 'slop' || r.v === 'spam';
  console.log(`\n== ${name}  AUC ${auc(res).toFixed(3)}`);
  console.log(`  good PRs wrongly flagged:        ${wilson(g.filter(neg).length, g.length)}`);
  console.log(`    of those by newcomers:         ${wilson(g.filter((r) => r.newcomer && neg(r)).length, g.filter((r) => r.newcomer).length)}`);
  console.log(`  good PRs marked genuine:         ${wilson(g.filter((r) => r.v === 'genuine').length, g.length)}`);
  console.log(`    of those by newcomers:         ${wilson(g.filter((r) => r.newcomer && r.v === 'genuine').length, g.filter((r) => r.newcomer).length)}`);
  console.log(`  "new here, solid change" lane:   good ${wilson(g.filter((r) => r.solid).length, g.length)}; slop+spam ${wilson(b.filter((r) => r.solid).length, b.length)}`);
  console.log(`  slop+spam flagged:               ${wilson(b.filter(neg).length, b.length)}`);
  console.log(`  slop+spam marked genuine (miss): ${wilson(b.filter((r) => r.v === 'genuine').length, b.length)}`);
  console.log(`  flagged spam that is spam:       ${wilson(b.filter((r) => r.v === 'spam' && r.label === 'spam').length, b.filter((r) => r.v === 'spam').length)}; spam flagged at all: ${wilson(b.filter((r) => r.label === 'spam' && neg(r)).length, b.filter((r) => r.label === 'spam').length)}`);
  return res;
}
const HISTORY = ['repeat_unmerged', 'scattershot', 'low_acceptance', 'good_record', 'merged_before', 'large_first_pr'];
const sets = [['rules', 'rules', SIGNAL_IDS], ['rules without author history', 'rules', SIGNAL_IDS.filter((i) => !HISTORY.includes(i))]];
if (model) sets.unshift(['full', 'full', [...SIGNAL_IDS, ...REVIEW_IDS]], ['model reading only', 'full', REVIEW_IDS]);
for (const [name, kind, ids] of sets) {
  const m = build(kind, ids);
  if (!m) { console.log('   ^', name); continue; }
  const res = report(name, kind, m, ids);
  if (name === 'full' || name === 'rules') {
    if (args.includes('--errors')) for (const r of res.filter((r) => (r.y ? r.v === 'genuine' : /slop|spam/.test(r.v)))) console.log('   ', r.label, '->', r.v, r.f, r[kind].map((s) => s.id).join(','));
    if (write) { writeFileSync(new URL(`../src/model.${name}.json`, import.meta.url), JSON.stringify(m, null, 1) + '\n'); }
  }
}
if (args.includes('--signals')) for (const id of [...SIGNAL_IDS, ...REVIEW_IDS]) {
  const f = (l) => { const x = tr.filter((r) => r.label === l); return (100 * x.filter((r) => (r.full || r.rules).some((s) => s.id === id)).length / x.length).toFixed(0).padStart(4); };
  console.log(id.padEnd(18), 'genuine', f('genuine'), ' slop', f('slop'), ' spam', f('spam'));
}
