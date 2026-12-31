#!/usr/bin/env node
import { parseArgs, styleText } from 'node:util';
import { fetchSnapshot } from '../src/collect.js';
import { Store } from '../src/store.js';
import { scan, triage, deepRead, laneOf, LANES } from '../src/triage.js';
import { backtest } from '../src/backtest.js';
import { split } from '../src/score.js';
import { Settings, loadEnvFile } from '../src/settings.js';
import { PROVIDERS } from '../src/providers.js';
import { asset, packaged } from '../src/assets.js';
import { spawn } from 'node:child_process';
import { parseTarget } from '../src/util.js';

const VERSION = JSON.parse(asset('../package.json')).version;
const HELP = `velvetrope - a polite, private bouncer for your pull-request queue

  velvetrope check <owner/repo#123 | URL>   Read one pull request
  velvetrope scan  <owner/repo>             Read the open queue, best first
  velvetrope serve [owner/repo ...]         Start the dashboard, with Settings for keys and models
  velvetrope backtest <owner/repo>          Compare its suggestions with your own past decisions
  velvetrope doctor                         Check GitHub access and the model

Options
  --rules-only        Skip the model; use the evidence checks alone
  --provider <name>   ollama (default), claude, openai, gemini, openrouter or custom
  --model <name>      Default qwen3.5:9b          --model-url <url>   For ollama and custom servers
  --open              Open the dashboard in the browser
  --allow-remote      Permit a model that is not on this machine
  --deep              With check: a slower second read with the surrounding code
  --limit <n>         Most new PRs per scan (50); backtest: per outcome (60)
  --all               Read the whole backlog now  --every <min>       Re-read interval for serve (10, 0 = never)
  --port <n>          Dashboard port (4747)       --fresh             Ignore saved reports
  --everyone          Include the team and bots   --json              Machine-readable output

It only ever suggests. Nothing is posted to GitHub unless you confirm it in the dashboard.`;

let { values: o, positionals: [cmd, ...args] } = parseArgs({ allowPositionals: true, options: {
  'rules-only': { type: 'boolean' }, model: { type: 'string' }, 'model-url': { type: 'string' }, provider: { type: 'string' }, 'allow-remote': { type: 'boolean' },
  limit: { type: 'string' }, every: { type: 'string' }, port: { type: 'string' }, fresh: { type: 'boolean' }, all: { type: 'boolean' }, deep: { type: 'boolean' }, open: { type: 'boolean' }, everyone: { type: 'boolean' }, json: { type: 'boolean' }, db: { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
} });
const COLOR = { ready: 'green', newcomer: 'cyan', look: 'yellow', waiting: 'gray', flagged: 'red' };
// PR text is untrusted: strip control characters so it cannot drive the terminal.
const clean = (t) => String(t).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ');

let settings, store;
function setup() {
  loadEnvFile();
  settings = new Settings({ flags: { model: o.model, modelUrl: o['model-url'], provider: o['rules-only'] ? 'none' : o.provider, allowRemote: o['allow-remote'], limit: o.all ? Infinity : o.limit, every: o.every, port: o.port, db: o.db, everyone: o.everyone } });
  settings.store = store = new Store(settings.config.db);
}
/** Clients for a one-off command, which cannot send you to a settings page. */
async function connect() {
  const live = await settings.connect();
  if (!live.gh) throw new Error(live.problems.github);
  if (live.problems.model) console.error(styleText('yellow', `${live.problems.model}\nContinuing with the evidence checks alone.\n`));
  return live;
}
function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); // The link is printed too.
}
function print(r) {
  const lane = laneOf(r);
  console.log(`${styleText([COLOR[lane], 'bold'], LANES[lane].title.padEnd(30))} #${r.number} ${clean(r.title).slice(0, 90)} ${styleText('dim', `@${clean(r.author)} +${r.additions} -${r.deletions}`)}`);
  if (r.summary) console.log(`  ${clean(r.summary)}`);
  if (r.turn) console.log(styleText('dim', `  ${r.turn.reasons.map((x) => clean(x.text)).join('; ')}`));
  const { counted, noticed } = split(r.signals);
  for (const s of counted.slice(0, 6))
    console.log(`  ${s.positive ? styleText('green', '+') : styleText('red', '-')} ${clean(s.text)}${s.evidence && s.evidence !== r.summary ? styleText('dim', `  ${clean(s.evidence).slice(0, 110)}`) : ''}`);
  if (noticed.length) console.log(styleText('dim', `  Also: ${noticed.map((s) => clean(s.text)).join('; ')}`));
  if (r.reviewError) console.log(styleText('yellow', `  The model could not read this one (${clean(r.reviewError)}); rules only.`));
  console.log('');
}

function printDeep(d) {
  console.log(`${styleText('bold', 'Deeper read')}\n${clean(d.explanation)}\n${clean(d.effect)}`);
  for (const x of d.risks) console.log(`  ${styleText('red', '-')} ${clean(x.why)}${styleText('dim', `  ${clean(x.quote)}`)}`);
  if (d.look_at.length) console.log(`  Read first: ${d.look_at.map(clean).join('; ')}`);
  for (const q of d.questions) console.log(`  ? ${clean(q)}`);
  console.log('');
}
function printBacktest(s) {
  const pct = (n, t) => `${n} of ${t}`.padEnd(12), row = (name, f) => console.log(`  ${name.padEnd(32)}${pct(f(s.merged), s.merged.total)}${pct(f(s.declined), s.declined.total)}`);
  console.log(`\n${styleText('bold', s.repo)}: ${s.merged.total} merged and ${s.declined.total} declined PRs by ${s.authors} outside authors, read as they looked when opened\n\n  ${''.padEnd(32)}${'merged'.padEnd(12)}declined`);
  row('Review first', (x) => x.ready); row('New here, checks out on paper', (x) => x.newcomer); row('Needs a human look', (x) => x.look); row('Looks like low effort', (x) => x.flagged);
  console.log(`  ${'Overlaps another PR'.padEnd(32)}${pct(s.overlap.merged, s.merged.total)}${pct(s.overlap.declined, s.declined.total)}`);
  console.log(`\n  Ranking quality ${s.ranking} (0.5 is a coin flip, 1 is perfect)`);
  if (s.wrong.length) console.log(`  Merged by you, but it would have warned: ${s.wrong.map((x) => `#${x.number}`).join(', ')}`);
  if (s.missed.length) console.log(`  Declined by you, but it would have said "review first": ${s.missed.map((x) => `#${x.number}`).join(', ')}`);
  if (s.stale) console.log(`  ${s.stale} of the declined ones were closed as stale, so declined does not always mean bad.`);
  console.log(styleText('dim', `\n  Velvetrope ${VERSION}, ${s.model ? `read by ${clean(s.model)}` : 'evidence checks only'}. Nothing was posted to GitHub.`));
}

async function main() {
  if (o.version) return console.log(VERSION);
  if (!cmd && packaged && !o.help) { cmd = 'serve'; o.open = true; } // Started by double-click.
  if (!cmd || o.help || cmd === 'help') return console.log(HELP);
  if (cmd === 'doctor') {
    const line = (ok, t) => console.log(`${ok ? styleText('green', 'ok  ') : styleText('red', 'fix ')} ${t}`);
    setup();
    const live = await settings.connect(), c = settings.config;
    try { if (!live.gh) throw new Error(live.problems.github); const me = await live.gh.get('/user'); line(true, `GitHub: signed in as ${me.login} (${(await settings.githubToken()).from})`); } catch (e) { line(false, e.message); process.exitCode = 1; }
    if (c.provider === 'none') line(true, 'Model: none, evidence checks only');
    else { const t = live.reviewer ? (await settings.test({ what: 'model' })).model : { ok: false, text: live.problems.model }; line(t.ok, `${PROVIDERS[c.provider].name}: ${t.text}`); if (!t.ok) process.exitCode = 1; }
    store.close();
    return;
  }
  if (!['check', 'scan', 'serve', 'backtest'].includes(cmd)) throw new Error(`Unknown command "${cmd}". Run velvetrope --help.`);
  if (cmd !== 'serve' && !args[0]) throw new Error(`Tell me what to ${cmd}, for example: velvetrope ${cmd} owner/repo${cmd === 'check' ? '#123' : ''}`);
  const targets = args.map(parseTarget);
  if (cmd === 'check' && !targets[0].number) throw new Error('check needs a pull request number, for example owner/repo#123');
  setup();
  const cfg = settings.config, { gh, reviewer } = cmd === 'serve' ? {} : await connect();
  if (cmd === 'check') {
    const [{ repo, number }] = targets;
    const snap = await fetchSnapshot(gh, repo, number);
    const r = await triage(snap, { reviewer, decisions: store.decisions(repo) });
    if (snap.state === 'OPEN') store.save(r);
    if (o.deep) r.deep = await deepRead(gh, repo, number, { store, reviewer });
    if (o.json) console.log(JSON.stringify(r, null, 2)); else { print(r); if (r.deep) printDeep(r.deep); console.log(`Draft reply:\n${clean(r.reply.replace(/\n/g, '\u2028')).replace(/\u2028/g, '\n')}`); }
  } else if (cmd === 'backtest') {
    let done = 0, total = 0;
    const { summary } = await backtest(gh, targets[0].repo, { reviewer, limit: Number(o.limit) || 60, onStep: (n) => { total = n; process.stderr.write(`Reading ${n} decided pull requests.\n`); },
      onRow: () => { if (++done % 20 === 0) process.stderr.write(styleText('dim', `${done} of ${total}\n`)); }, onError: (n, e) => console.error(`#${n}: ${e.message}`) });
    store.setFact(targets[0].repo, 'backtest', summary);
    if (o.json) console.log(JSON.stringify(summary, null, 2)); else printBacktest(summary);
  } else if (cmd === 'scan') {
    const res = await scan(gh, targets[0].repo, { store, reviewer, limit: cfg.limit, fresh: o.fresh, everyone: o.everyone,
      onReport: (r, m) => { if (!o.json) process.stderr.write(styleText('dim', `read #${r.number}${m.reused ? ' (unchanged)' : ''}\n`)); }, onError: (n, e) => console.error(`#${n}: ${e.message}`) });
    if (o.json) console.log(JSON.stringify(res, null, 2));
    else { console.log(''); res.reports.forEach(print); for (const g of res.duplicates) console.log(`Same work: ${g.numbers.map((n) => `#${n}`).join(', ')} (${g.why.join(', ')}). Start with #${g.start}.`);
      console.log(`${res.repo}: ${res.open} open, ${res.reports.length} read, ${res.skipped} from the team or bots left out${res.unread ? `, ${res.unread} still unread (run again, or use --all)` : ''}.`); }
  } else {
    const { createApp } = await import('../src/server.js');
    const app = createApp({ store, settings });
    const { problems } = await app.renew();
    for (const p of Object.values(problems)) console.error(styleText('yellow', p));
    const readAll = () => { for (const r of new Set([...targets.map((t) => t.repo), ...store.repos()])) app.startScan(r); };
    app.server.on('error', (e) => fail(e.code === 'EADDRINUSE' ? `Port ${cfg.port} is in use. Velvetrope may already be running. Otherwise try --port ${cfg.port + 1}.` : e.message));
    app.server.listen(cfg.port, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${cfg.port}/#key=${app.key}`;
      console.log(`Dashboard: ${url}\nCtrl+C stops it.`);
      if (o.open) openBrowser(url);
      if (!problems.github) readAll();
    });
    let last = Date.now(); // Checked each minute, so a new interval from Settings counts at once.
    setInterval(() => { const m = settings.config.every; if (m > 0 && Date.now() - last >= m * 60_000 - 1000) { last = Date.now(); readAll(); } }, 60_000);
    return;
  }
  store.close();
}
/** A double-clicked program closes its window on exit, so wait until the message was read. */
function fail(m) {
  console.error(styleText('red', m)); process.exitCode = 1;
  if (!(packaged && process.argv.length <= 2 && process.stdin.isTTY)) return process.exit();
  console.error('Press Enter to close.'); process.stdin.once('data', () => process.exit());
}
main().catch((e) => fail(e.message));
