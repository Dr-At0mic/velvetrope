/** Runs the shipped signals (and optionally a local model) over eval/data and caches the features. */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { collectSignals } from '../src/signals.js';
import { Reviewer, groundReview, reviewSignals } from '../src/llm.js';
import { pool } from '../src/util.js';

const DIR = new URL('./data/', import.meta.url);
const model = process.argv[2], limit = Number(process.argv[3]) || Infinity;
const files = readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).slice(0, limit);
const cacheFile = new URL(`./_reviews.${(model || 'none').replace(/[^\w.-]/g, '_')}.json`, DIR);
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile)) : {};
if (model) {
  const r = new Reviewer({ model });
  const t = Date.now(); let n = 0, bad = 0;
  await pool(files.filter((f) => !cache[f]), 2, async (f) => {
    try { cache[f] = await r.review(JSON.parse(readFileSync(new URL(f, DIR))).snapshot); } catch (e) { bad++; console.log(f, e.message.slice(0, 120)); }
    if (++n % 25 === 0) { writeFileSync(cacheFile, JSON.stringify(cache)); console.log(`${n} read, ${bad} failed, ${((Date.now() - t) / n / 1000).toFixed(1)} s each`); }
  });
  writeFileSync(cacheFile, JSON.stringify(cache));
  console.log(`done: ${n} read, ${bad} failed, ${((Date.now() - t) / Math.max(1, n) / 1000).toFixed(1)} s each`);
}
