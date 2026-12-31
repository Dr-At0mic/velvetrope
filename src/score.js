/**
 * Additive, inspectable scoring: score = bias + sum(weight * value). Weights are
 * learned from real maintainer decisions with the sign of every signal fixed,
 * so a concern can never count in a PR's favour or the reverse.
 */
import { POSITIVE, about } from './signals.js';

const sigmoid = (z) => 1 / (1 + Math.exp(-z));
/** Too rare for the training data to price, too serious to rank as ready for review. */
const BLOCKS_GENUINE = new Set(['prompt_injection', 'missing_import', 'placeholder_code']);

export const VERDICTS = {
  genuine: { title: 'Looks genuine', hint: 'Review this one first.' },
  unsure: { title: 'Needs a human look', hint: 'The evidence is mixed or thin.' },
  slop: { title: 'Likely slop', hint: 'Several signs of low effort. Check the evidence before acting.' },
  spam: { title: 'Likely spam', hint: 'Several signs of spam. Telling spam from slop is a rough guess; check the evidence.' },
};

/** The change on its own, whoever wrote it. "solid" is a list of facts, not a prediction that it will be merged. */
export function changeLevel(ws) {
  const has = (id) => ws.some((s) => s.id === id), own = ws.filter((s) => s.about === 'change' && !s.positive);
  const heavy = own.filter((s) => s.weight > 0.1 || BLOCKS_GENUINE.has(s.id) || s.id === 'policy_conflict' || s.id === 'claimed_tests');
  if (!heavy.length && (has('code_with_tests') || has('small_change')) && (has('ai_demonstrated') || has('wanted_issue') || has('own_fresh_issue'))) return 'solid';
  return heavy.length >= 2 ? 'weak' : 'mixed';
}
/** The public record on its own. "new" is neutral. */
export function personLevel(ws) {
  const has = (id) => ws.some((s) => s.id === id);
  return has('merged_before') ? 'known' : has('good_record') ? 'proven' : ws.some((s) => s.about === 'author' && !s.positive && s.weight > 0.05) ? 'caution' : 'new';
}

export function score(signals, model) {
  const w = signals.map((s) => ({ ...s, about: about(s.id), weight: (model.weights[s.id] || 0) * s.value }));
  const z = model.bias + w.reduce((n, s) => n + s.weight, 0);
  const risk = sigmoid(z);
  const spam = sigmoid(model.spam.bias + signals.reduce((n, s) => n + (model.spam.weights[s.id] || 0) * s.value, 0));
  const concerns = w.filter((s) => !s.positive && s.weight > 0.05);
  let verdict = risk >= model.high ? (spam >= 0.5 ? 'spam' : 'slop') : risk <= model.low ? 'genuine' : 'unsure';
  const change = changeLevel(w);
  // A negative label needs two concerns, at least one of them about the change itself, and never lands on solid work.
  if ((verdict === 'slop' || verdict === 'spam') && (concerns.length < 2 || !concerns.some((s) => s.about === 'change') || change === 'solid')) verdict = 'unsure';
  if (verdict === 'genuine' && signals.some((s) => BLOCKS_GENUINE.has(s.id))) verdict = 'unsure';
  w.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  return { verdict, risk: Number(risk.toFixed(4)), change, person: personLevel(w), signals: w };
}

/** Sign-constrained logistic regression by projected gradient descent, pulled towards `prior`. */
export function train(rows, ids, { l2 = 0.02, prior = null, steps = 1500, rate = 0.5, signed = true } = {}) {
  const w = Object.fromEntries(ids.map((k) => [k, prior?.weights[k] || 0]));
  let bias = prior?.bias || 0;
  for (let t = 0; t < steps; t++) {
    const g = Object.fromEntries(ids.map((k) => [k, l2 * (w[k] - (prior?.weights[k] || 0))]));
    let gb = prior ? l2 * (bias - prior.bias) : 0;
    for (const r of rows) {
      let z = bias;
      for (const k in r.x) z += (w[k] || 0) * r.x[k];
      const e = ((sigmoid(z) - r.y) * (r.weight ?? 1)) / rows.length;
      gb += e;
      for (const k in r.x) if (k in g) g[k] += e * r.x[k];
    }
    bias -= rate * gb;
    for (const k of ids) {
      w[k] -= rate * g[k];
      if (signed) w[k] = POSITIVE.has(k) ? Math.min(0, w[k]) : Math.max(0, w[k]);
    }
  }
  return { bias, weights: w };
}

/** Splits signals into what moved the score and what a maintainer should still see. */
export const split = (signals) => ({ counted: signals.filter((s) => Math.abs(s.weight) > 0.05), noticed: signals.filter((s) => Math.abs(s.weight) <= 0.05 && !s.model) });

export const features = (signals) => Object.fromEntries(signals.map((s) => [s.id, s.value]));

/** Nudge the shipped model towards one repository's own decisions. Needs both kinds of feedback. */
export function adapt(model, feedback) {
  const rows = feedback.map((f) => ({ x: features(f.signals), y: f.decision === 'genuine' ? 0 : 1 }));
  const bad = rows.filter((r) => r.y).length;
  if (bad < 3 || rows.length - bad < 3) return model;
  const l2 = Math.min(0.5, 4 / rows.length); // Few decisions: stay close to the shipped weights.
  return { ...model, ...train(rows, Object.keys(model.weights), { prior: model, l2, steps: 400 }), adaptedFrom: rows.length };
}
