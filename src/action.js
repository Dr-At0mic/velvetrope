/**
 * GitHub Action entry. Built for a schedule trigger: GitHub blocks
 * pull_request_target in public repositories by default since 2 December 2026,
 * and a schedule needs no exception. Rules only unless a model URL is given.
 * It writes a job summary, and labels only when asked. It never comments or closes.
 */
import { appendFileSync } from 'node:fs';
import { GitHub, findToken } from './github.js';
import { scan, laneOf, LANES } from './triage.js';
import { Reviewer } from './llm.js';
import { PROVIDERS, providerId } from './providers.js';

const READY = 'triage: ready for review', INFO = 'triage: needs info';
const labelFor = (r) => (['ready', 'newcomer'].includes(laneOf(r)) ? READY : INFO);
const cell = (t) => String(t).replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]<>|#@]/g, (c) => `&#${c.charCodeAt(0)};`);

export function summaryTable(result) {
  const rows = result.reports.map((r) => `| [#${r.number}](${r.url}) ${cell(r.title.slice(0, 90))} | ${LANES[laneOf(r)].title}${r.turn ? `: ${cell(r.turn.reasons[0].text)}` : ''} | ${r.signals.filter((s) => Math.abs(s.weight) > 0.05).slice(0, 3).map((s) => cell(s.text)).join('; ') || 'Nothing notable'} |`);
  const dup = result.duplicates?.length ? `\n### Same work, more than once\n\n${result.duplicates.map((g) => `- ${g.numbers.map((n) => `#${n}`).join(', ')}: ${g.why.map(cell).join(', ')}. Start with #${g.start}${g.startWhy.length ? ` (${g.startWhy.join(', ')})` : ''}.`).join('\n')}\n` : '';
  return `## Velvetrope: ${result.repo}\n\n${result.reports.length} pull requests read, best use of review time first. ${result.skipped} from the team or bots left out${result.unread ? `, ${result.unread} over the limit` : ''}.\n\n| Pull request | Suggestion | Main evidence |\n| --- | --- | --- |\n${rows.join('\n')}\n${dup}\nThese are suggestions. A person decides.\n`;
}

export async function main(env = process.env) {
  const input = (k) => env[`INPUT_${k.toUpperCase().replace(/ /g, '_')}`] || '';
  const gh = new GitHub(input('github-token') || await findToken(env));
  const url = input('model-url') || undefined, provider = providerId(input('provider') || 'ollama', url), p = PROVIDERS[provider];
  if (p.hosted && !env.VELVETROPE_API_KEY) throw new Error(`${p.name} needs an API key: pass it as VELVETROPE_API_KEY from a repository secret.`);
  const model = input('model') || p.model;
  if ((url || p.hosted) && !model) throw new Error(`Set the model input for ${p.name}.`);
  const reviewer = url || p.hosted ? new Reviewer({ url, model, provider, apiKey: env.VELVETROPE_API_KEY }) : null;
  const result = await scan(gh, env.GITHUB_REPOSITORY, { reviewer, limit: Number(input('limit')) || 50, onError: (n, e) => console.log(`::warning::#${n}: ${e.message}`) });
  const text = summaryTable(result);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text); else console.log(text);
  if (input('label') === 'true') {
    const ours = new Set([READY, INFO]);
    for (const r of result.reports) {
      const want = labelFor(r);
      if (r.labels.some((l) => ours.has(l))) continue; // Set once; a maintainer's change stands.
      await gh.request('POST', `/repos/${result.repo}/issues/${r.number}/labels`, { labels: [want] });
    }
  }
}
if (process.env.GITHUB_ACTIONS && process.argv[1]?.endsWith('action.js')) main().catch((e) => { console.log(`::error::${e.message}`); process.exitCode = 1; });
