import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { GitHub, ghToken } from './github.js';
import { Reviewer } from './llm.js';
import { PROVIDERS, baseUrl, cleanUrl, isLocal, listModels, providerId } from './providers.js';
import { packaged } from './assets.js';

const DEFAULTS = { provider: 'ollama', limit: 50, every: 10, everyone: false, dailyMax: 200, port: 4747 };
const bad = (m) => Object.assign(new Error(m), { bad: true });
const today = () => new Date().toISOString().slice(0, 10);
const readJson = (f) => { if (!existsSync(f)) return {}; try { return JSON.parse(readFileSync(f, 'utf8')); } catch (e) { throw new Error(`${f} is not valid JSON: ${e.message}`); } };
function writePrivate(file, data) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  chmodSync(`${file}.tmp`, 0o600);
  renameSync(`${file}.tmp`, file);
}
/** Reads .env beside the program, never from the current folder: that may be a stranger's checkout. */
export function loadEnvFile(dir = packaged ? dirname(process.execPath) : fileURLToPath(new URL('..', import.meta.url))) {
  const f = join(dir, '.env');
  if (existsSync(f)) process.loadEnvFile(f);
}

/**
 * All settings in one place. Order: command-line flags, then what was saved in
 * Settings, then environment variables, then defaults. Keys are kept apart in
 * secrets.json, readable by this user only, and are never handed to the page.
 */
export class Settings {
  constructor({ flags = {}, env = process.env, store = null, fetchImpl = fetch, findGh = ghToken } = {}) {
    Object.assign(this, { env, store, fetch: fetchImpl, findGh, used: { calls: 0, input: 0, output: 0 } });
    this.flags = Object.fromEntries(Object.entries(flags).filter(([, v]) => v !== undefined));
    this.home = env.VELVETROPE_HOME || join(homedir(), '.velvetrope');
    this.file = join(this.home, 'config.json'); this.secretFile = join(this.home, 'secrets.json');
    this.saved = readJson(this.file); this.secrets = readJson(this.secretFile);
  }
  fromEnv(k) { return this.env[`VELVETROPE_${k.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`] || undefined; }
  raw(k) { return this.flags[k] ?? this.saved[k] ?? this.fromEnv(k) ?? DEFAULTS[k]; }
  /** A model name or address saved for one provider must not follow you to another. */
  paired(k) {
    const want = this.raw('provider');
    for (const get of [(x) => this.flags[x], (x) => this.saved[x], (x) => this.fromEnv(x)]) if (get(k) && (get('provider') ?? want) === want) return get(k);
    return undefined;
  }

  get config() {
    const url = this.paired('modelUrl'), provider = providerId(this.raw('provider'), url), p = PROVIDERS[provider];
    const num = (k) => { const n = Number(this.raw(k)); return Number.isFinite(n) && n >= 0 ? n : DEFAULTS[k]; };
    const modelUrl = p.hosted ? p.url : cleanUrl(url || p.url || '');
    return { provider, modelUrl, model: String(this.paired('model') || p.model || ''), limit: this.flags.limit === Infinity ? Infinity : num('limit') || DEFAULTS.limit, every: num('every'), dailyMax: num('dailyMax'), port: num('port'),
      everyone: [true, 'true', '1'].includes(this.raw('everyone')), db: this.raw('db') || join(this.home, 'velvetrope.sqlite') };
  }
  /** What a yes to "send pull requests there" covers. Another company or address needs a new yes. */
  target(c = this.config) { return c.provider === 'none' ? 'none' : PROVIDERS[c.provider].hosted ? c.provider : new URL(c.modelUrl).host + (/[:-]cloud$/.test(c.model) ? ' (cloud model)' : ''); }
  remoteAllowed(c = this.config) { const a = this.raw('allowRemote'); return [true, 'true', '1'].includes(a) || a === this.target(c); }

  modelKey(provider, url) {
    const p = PROVIDERS[provider], s = this.secrets.models?.[provider];
    // A key for a server of your own belongs to one address.
    if (s && (p.hosted || s.host === new URL(url || p.url).host)) return { key: s.key, from: 'Settings' };
    if (p.env && this.env[p.env]) return { key: this.env[p.env], from: p.env };
    const named = this.flags.provider ?? this.env.VELVETROPE_PROVIDER, own = this.flags.modelUrl ?? this.env.VELVETROPE_MODEL_URL;
    if (this.env.VELVETROPE_API_KEY && named && providerId(named, own) === provider && (p.hosted || cleanUrl(own || p.url) === cleanUrl(url || p.url))) return { key: this.env.VELVETROPE_API_KEY, from: 'VELVETROPE_API_KEY' };
    return { key: '', from: null };
  }
  async githubToken() {
    if (this.secrets.github) return { key: this.secrets.github, from: 'Settings' };
    for (const k of ['GH_TOKEN', 'GITHUB_TOKEN']) if (this.env[k]) return { key: this.env[k], from: k };
    const key = await this.findGh();
    return key ? { key, from: 'GitHub CLI' } : { key: '', from: null };
  }

  usedToday() { return this.store?.fact('*', `reads ${today()}`) || 0; }

  /** Ready-to-use clients, or a plain sentence on what is missing. */
  async connect() {
    const c = this.config, p = PROVIDERS[c.provider], out = { gh: null, reviewer: null, problems: {} };
    const token = await this.githubToken();
    if (token.key) out.gh = new GitHub(token.key, { fetchImpl: this.fetch }); else out.problems.github = 'No GitHub token yet. Add one in Settings, run "gh auth login", or set GITHUB_TOKEN.';
    if (c.provider === 'none') return out;
    const { key } = this.modelKey(c.provider, c.modelUrl), local = isLocal(c.modelUrl, c.model);
    const stop = (m) => { out.problems.model = m; return out; };
    if (!c.model) return stop(`Choose a ${p.name} model in Settings.`);
    if (p.hosted && !key) return stop(`${p.name} needs an API key. Add it in Settings or set ${p.env}.`);
    if (!local && !this.remoteAllowed(c)) return stop(`${c.model} (${p.name}) is not on this machine. Allow it in Settings, or pass --allow-remote, if you accept sending pull requests there.`);
    if (!local && c.dailyMax && this.usedToday() >= c.dailyMax) return stop(`The daily limit of ${c.dailyMax} remote reads is used up. Evidence checks only until tomorrow (UTC).`);
    if (p.style === 'ollama') {
      try {
        const names = await listModels('ollama', { url: c.modelUrl, fetchImpl: this.fetch });
        if (!names.some((n) => n === c.model || n === `${c.model}:latest`)) return stop(`Model ${c.model} is not installed. Run: ollama pull ${c.model}`);
      } catch (e) { return stop(`No model server at ${c.modelUrl} (${e.cause?.code || e.message}).`); }
    }
    out.reviewer = new Reviewer({ provider: c.provider, model: c.model, url: c.modelUrl, apiKey: key, fetchImpl: this.fetch,
      before: () => {
        if (local) return;
        const n = this.usedToday();
        if (c.dailyMax && n >= c.dailyMax) throw new Error(`The daily limit of ${c.dailyMax} remote reads is used up.`);
        this.store?.setFact('*', `reads ${today()}`, n + 1);
      },
      onUsage: (u) => { this.used.calls++; this.used.input += u.input; this.used.output += u.output; } });
    return out;
  }

  /** What the page may know. Never a key. */
  async view() {
    const c = this.config, gh = await this.githubToken();
    return { ...c, limit: Number.isFinite(c.limit) ? c.limit : null, db: undefined, port: undefined, local: c.provider === 'none' || isLocal(c.modelUrl, c.model), allowed: this.remoteAllowed(c), locked: Object.keys(this.flags).filter((k) => ['provider', 'model', 'modelUrl', 'limit', 'every', 'everyone'].includes(k)),
      github: { from: gh.from }, folder: this.home, usedToday: this.usedToday(), used: this.used,
      providers: Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => [id, { name: p.name, hint: p.hint, hosted: Boolean(p.hosted), url: p.url || '', model: p.model || '', keys: p.keys || '', keyFrom: p.style ? this.modelKey(id, id === c.provider ? c.modelUrl : undefined).from : null }])) };
  }

  save(b) {
    const next = { ...this.saved }, secrets = structuredClone(this.secrets);
    const text = (v, what, max = 300) => { const t = String(v).trim(); if (t.length > max || /[\u0000-\u0020\u007f]/.test(t)) throw bad(`The ${what} has spaces or is too long.`); return t; };
    if (b.provider !== undefined) {
      if (!Object.hasOwn(PROVIDERS, b.provider)) throw bad('Unknown provider.');
      const p = PROVIDERS[b.provider];
      next.provider = b.provider; delete next.modelUrl; next.model = b.model ? text(b.model, 'model name') : p.model || '';
      if (p.style && !p.hosted) {
        const u = cleanUrl(text(b.modelUrl || p.url, 'address'));
        if (!/^https?:$/.test(URL.canParse(u) ? new URL(u).protocol : '') || new URL(u).username) throw bad('The address must start with http:// or https://.');
        next.modelUrl = u;
      }
      const c = { provider: next.provider, model: next.model, modelUrl: next.modelUrl || p.url };
      if (p.style && !isLocal(c.modelUrl, c.model)) {
        if (!b.allowRemote) throw bad(`Tick the box to allow sending pull requests to ${p.hosted ? p.name : new URL(c.modelUrl).host}.`);
        next.allowRemote = this.target(c);
      } else delete next.allowRemote;
    }
    for (const [k, lo, hi] of [['limit', 1, 1000], ['every', 0, 1440], ['dailyMax', 0, 100_000]]) if (b[k] !== undefined) {
      const n = Number(b[k]); if (b[k] === '' || !Number.isInteger(n) || n < lo || n > hi) throw bad(`Use a whole number from ${lo} to ${hi}.`); next[k] = n;
    }
    if (b.everyone !== undefined) next.everyone = Boolean(b.everyone);
    if (b.key) { const p = b.provider ?? this.config.provider; if (!PROVIDERS[p].style) throw bad('This choice needs no key.'); (secrets.models ??= {})[p] = { key: text(b.key, 'key', 500), ...(PROVIDERS[p].hosted ? {} : { host: new URL(next.modelUrl || PROVIDERS[p].url).host }) }; }
    if (b.forgetKey && secrets.models) delete secrets.models[b.forgetKey];
    if (b.githubToken) secrets.github = text(b.githubToken, 'token', 500);
    if (b.forgetGithub) delete secrets.github;
    // Nothing above has changed the disk, so a refused field leaves the old settings whole.
    if (JSON.stringify(secrets) !== JSON.stringify(this.secrets)) writePrivate(this.secretFile, secrets);
    writePrivate(this.file, next);
    this.saved = next; this.secrets = secrets;
  }

  models(b) {
    const p = providerId(b.provider), url = PROVIDERS[p].hosted ? undefined : cleanUrl(b.modelUrl || PROVIDERS[p].url);
    const key = String(b.key || '').trim() || this.modelKey(p, url).key;
    if (PROVIDERS[p].hosted && !key) throw bad(`Enter your ${PROVIDERS[p].name} API key first.`);
    return listModels(p, { url, key, fetchImpl: this.fetch });
  }

  /** Real requests, so a yes means it works: who the token is, what it may do, and one tiny review. */
  async test(b) {
    const live = await this.connect(), out = {};
    if (b.what !== 'model') {
      try {
        if (!live.gh) throw new Error(live.problems.github);
        const me = await live.gh.get('/user');
        out.github = { ok: true, text: `Signed in as ${me.login}.` };
        if (b.repo) {
          const r = await live.gh.get(`/repos/${b.repo}`);
          out.github.text += r.permissions?.push || r.permissions?.triage ? ` This account can comment and label on ${r.full_name}, if the token has write access to pull requests.` : ` ${r.full_name} can be read. Labels need triage or write access there.`;
        }
      } catch (e) { out.github = { ok: false, text: e.status === 401 ? 'GitHub refused this token. It may be mistyped, expired or revoked.' : e.status === 404 ? `This token cannot see ${b.repo}.` : e.message }; }
    }
    if (b.what !== 'github') {
      const c = this.config;
      if (c.provider === 'none') out.model = { ok: true, text: 'No model is used.' };
      else try {
        if (!live.reviewer) throw new Error(live.problems.model);
        const t = Date.now(), r = await live.reviewer.review(SAMPLE);
        out.model = { ok: true, text: `${c.model} read a made-up pull request in ${((Date.now() - t) / 1000).toFixed(1)} s: "${r.summary}"` };
      } catch (e) { out.model = { ok: false, text: e.message }; }
    }
    return out;
  }
}
const SAMPLE = { repo: 'example/sample', title: 'Fix average of an empty list', body: 'average([]) returned NaN. It now returns 0.', issues: [], changedFiles: 1, additions: 1, deletions: 1, context: { description: 'A sample project.', contributing: '' },
  files: [{ path: 'src/average.js', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1,3 +1,3 @@\n export const average = (xs) =>\n-  sum(xs) / xs.length;\n+  xs.length ? sum(xs) / xs.length : 0;' }] };
