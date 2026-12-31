import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { scan, order, laneOf, deepRead, LANES } from './triage.js';
import { findDuplicates } from './duplicates.js';
import { VERDICTS } from './score.js';
import { parseTarget } from './util.js';
import { asset } from './assets.js';

const HTML = asset('./ui/index.html');
export const LABELS = ['triage: ready for review', 'triage: needs info', 'triage: low effort', 'triage: spam'];
const labelFor = (r) => (r.verdict === 'spam' ? LABELS[3] : r.verdict === 'slop' ? LABELS[2] : ['ready', 'newcomer'].includes(laneOf(r)) ? LABELS[0] : LABELS[1]);

/**
 * Dashboard for one maintainer on one machine. It listens on loopback only,
 * rejects foreign Host headers (DNS rebinding) and needs a per-run key for the
 * API, so another website open in the same browser cannot drive it.
 * Nothing is written to GitHub except by POST /api/publish, which the page
 * calls only after the maintainer confirms the exact text.
 */
export function createApp({ store, gh, reviewer, limit = 50, settings = null }) {
  const key = randomBytes(18).toString('base64url');
  const scans = new Map(), cache = new Map(), deep = new Map();
  let live = { gh, reviewer, problems: {} };
  /** Picks up new settings, a model server started later, or a used-up daily limit. */
  const renew = async () => {
    if (!settings) return live;
    const next = await settings.connect();
    // Named in every confirmation: with several accounts on one computer, the wrong one would post.
    next.account = next.gh && next.gh.token === live.gh?.token && live.account || await next.gh?.get('/user').then((u) => u.login, () => null) || null;
    return (live = next);
  };
  const github = () => { if (!live.gh) throw bad(live.problems.github); return live.gh; };

  function startScan(repo, fresh = false) {
    const id = repo.toLowerCase();
    if (scans.get(id)?.running) return scans.get(id);
    const st = { repo, running: true, done: 0, total: null, errors: [], finishedAt: null };
    scans.set(id, st);
    const c = settings?.config;
    st.promise = renew().then(() => scan(github(), repo, {
      store, reviewer: live.reviewer, limit: c?.limit ?? limit, everyone: c?.everyone, fresh,
      onList: (n) => { st.listed = n; },
      onReport: (_, m) => { st.done++; st.total = m.total; },
      onError: (n, e) => { st.done++; st.errors.push(`#${n}: ${e.message}`); },
    })).then((r) => { st.total = st.done; st.unread = r.unread; }, (e) => { st.errors.push(e.message); })
      .finally(() => { st.running = false; st.finishedAt = new Date().toISOString(); store.rev++; });
    return st;
  }

  /** Everything the page draws. Rebuilt only after a write; a big queue is polled every few seconds. */
  function view(repo) {
    const k = repo || '', hit = cache.get(k);
    if (hit?.rev === store.rev) return hit;
    const all = order(store.list(repo)), repos = store.repos();
    const queues = Object.fromEntries((repo ? [repo] : repos).map((r) => [r, store.fact(r, 'queue')]).filter(([, q]) => q));
    const read = new Set(all.map((r) => `${r.repo.toLowerCase()}#${r.number}`));
    const v = {
      rev: store.rev, repos, verdicts: VERDICTS, lanes: LANES,
      reports: all.map(({ touches, stamp, ...r }) => ({ ...r, files: Object.keys(touches?.lines || {}), lane: laneOf(r), label: labelFor(r) })),
      duplicates: findDuplicates(all),
      queues: Object.entries(queues).map(([r, q]) => ({ repo: r, at: q.at, open: q.open, outside: q.outside.length, unread: q.outside.filter((p) => !read.has(`${r.toLowerCase()}#${p.number}`)) })),
      backtests: (repo ? [repo] : repos).map((r) => store.fact(r, 'backtest')).filter(Boolean),
    };
    cache.set(k, v);
    return v;
  }

  const api = {
    'GET /api/state': async (_, url) => {
      const now = { reader: live.reviewer ? { model: live.reviewer.model, local: live.reviewer.local } : null, problems: live.problems, account: live.account || null, settings: Boolean(settings), scans: [...scans.values()].map(({ promise, ...s }) => s), deep: [...deep.keys()] };
      const v = view(url.searchParams.get('repo') || null);
      return Number(url.searchParams.get('rev')) === v.rev ? { ...now, unchanged: true } : { ...now, ...v };
    },
    'POST /api/deep': async (b) => {
      const r = store.get(String(b.repo), Number(b.number));
      if (!r) throw bad('No report for that pull request.');
      const k = `${r.repo}#${r.number}`;
      await renew();
      if (!live.reviewer && live.problems.model) throw bad(live.problems.model);
      if (!deep.has(k)) deep.set(k, deepRead(live.gh, r.repo, r.number, { store, reviewer: live.reviewer }).finally(() => deep.delete(k)));
      return deep.get(k);
    },
    'POST /api/scan': async (b) => { const { promise, ...s } = startScan(parseTarget(b.repo).repo, Boolean(b.fresh)); return s; },
    'POST /api/decide': async (b) => {
      if (b.decision !== null && !['genuine', 'slop', 'spam'].includes(b.decision)) throw bad('Unknown decision.');
      store.decide(b.repo, Number(b.number), b.decision);
      return { ok: true };
    },
    'POST /api/publish': async (b) => {
      const r = store.get(String(b.repo), Number(b.number));
      if (!r) throw bad('No report for that pull request.');
      if (b.kind === 'comment') {
        const body = String(b.body || '').trim();
        if (!body || body.length > 10_000) throw bad('The comment is empty or too long.');
        const c = await github().request('POST', `/repos/${r.repo}/issues/${r.number}/comments`, { body });
        return { url: c.html_url };
      }
      if (b.kind === 'label') {
        if (!LABELS.includes(b.label)) throw bad('Unknown label.');
        await github().request('POST', `/repos/${r.repo}/issues/${r.number}/labels`, { labels: [b.label] });
        return { url: r.url };
      }
      throw bad('Unknown action.');
    },
    ...(settings ? {
      'GET /api/settings': () => settings.view(),
      'POST /api/settings': async (b) => { settings.save(b); await renew(); return settings.view(); },
      'POST /api/settings/test': (b) => settings.test({ what: b.what, repo: b.repo ? parseTarget(b.repo).repo : null }),
      'POST /api/models': async (b) => ({ models: await settings.models(b) }),
    } : {}),
  };

  const server = createServer(async (req, res) => {
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, {
        'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return send(403, { error: 'Forbidden host.' });
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/') return send(200, HTML, 'text/html');
      const handler = api[`${req.method} ${url.pathname}`];
      if (!handler) return send(404, { error: 'Not found.' });
      const given = Buffer.from(String(req.headers['x-velvetrope-key'] || '')), want = Buffer.from(key);
      if (given.length !== want.length || !timingSafeEqual(given, want)) return send(401, { error: 'Open the dashboard from the link printed in the terminal.' });
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 100_000) return send(413, { error: 'Too large.' }); }
      let body = {};
      if (raw) { try { body = JSON.parse(raw); } catch { throw bad('Invalid JSON.'); } }
      send(200, await handler(body, url));
    } catch (e) { send(e.bad || /^Cannot understand/.test(e.message) ? 400 : 502, { error: e.message }); }
  });
  return { server, key, startScan, scans, renew };
}
const bad = (m) => Object.assign(new Error(m), { bad: true });
