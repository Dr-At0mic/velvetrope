import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings, loadEnvFile } from '../src/settings.js';
import { Reviewer, SCHEMA, fit, portable } from '../src/llm.js';
import { PROVIDERS, listModels, providerId } from '../src/providers.js';
import { Store } from '../src/store.js';
import { createApp } from '../src/server.js';
import { snap } from './fixtures.js';

const REVIEW = { summary: 'Fixes it.', claim_match: 'full', problem: 'plausible', value: 'minor', promotional: false, concerns: [], questions: [] };
const reply = (j, status = 200, headers = {}) => new Response(JSON.stringify(j), { status, headers });
function make(t, { flags, env = {}, fetchImpl, gh = '' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'vr-')), store = new Store(':memory:');
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const open = () => new Settings({ flags, env: { VELVETROPE_HOME: home, ...env }, store, fetchImpl, findGh: async () => gh });
  return { home, store, open, s: open() };
}
const claude = { provider: 'claude', model: 'claude-opus-5-6', key: 'sk-secret-1', allowRemote: true };

test('flags beat saved settings, which beat the environment', (t) => {
  const { open, s } = make(t, { env: { VELVETROPE_MODEL: 'env:1b' } });
  assert.equal(s.config.model, 'env:1b');
  s.save({ provider: 'ollama', model: 'saved:1b' });
  assert.equal(open().config.model, 'saved:1b');
  s.flags = { model: 'flag:1b' }; assert.equal(s.config.model, 'flag:1b');
});
test('a saved model or address does not follow you to another provider', (t) => {
  const { s } = make(t);
  s.save({ provider: 'custom', model: 'x', modelUrl: 'http://127.0.0.1:9/v1' });
  s.flags = { provider: 'claude' };
  assert.equal(s.config.model, PROVIDERS.claude.model); assert.equal(s.config.modelUrl, PROVIDERS.claude.url);
});
test('keys are stored apart, never in the view, and the file is private', async (t) => {
  const { s, home } = make(t);
  s.save({ ...claude, githubToken: 'gh-secret-2' });
  assert.doesNotMatch(readFileSync(join(home, 'config.json'), 'utf8'), /secret/);
  assert.match(readFileSync(join(home, 'secrets.json'), 'utf8'), /sk-secret-1[^]*gh-secret-2|gh-secret-2[^]*sk-secret-1/);
  if (process.platform !== 'win32') assert.equal(statSync(join(home, 'secrets.json')).mode & 0o777, 0o600);
  const v = await s.view();
  assert.doesNotMatch(JSON.stringify(v), /secret-[12]/); assert.equal(v.providers.claude.keyFrom, 'Settings'); assert.equal(v.github.from, 'Settings');
  s.save({ forgetKey: 'claude', forgetGithub: true });
  assert.equal((await s.view()).providers.claude.keyFrom, null); assert.doesNotMatch(readFileSync(join(home, 'secrets.json'), 'utf8'), /secret-/);
});
test('a remote model needs a yes, and a new yes for another company', async (t) => {
  const { s } = make(t);
  assert.throws(() => s.save({ ...claude, allowRemote: false }), /Tick the box/);
  assert.equal(s.config.provider, 'ollama', 'a refused save changes nothing');
  s.save(claude); assert.ok((await s.connect()).reviewer);
  s.flags = { provider: 'openai', model: 'm' }; s.secrets.models.openai = { key: 'k' };
  const c = await s.connect();
  assert.equal(c.reviewer, null); assert.match(c.problems.model, /not on this machine/);
});
test('a key only ever goes to the server it was saved for', async (t) => {
  const { s } = make(t, { env: { VELVETROPE_API_KEY: 'general', VELVETROPE_PROVIDER: 'custom', VELVETROPE_MODEL_URL: 'https://mine.example/v1' } });
  assert.equal(s.modelKey('custom', 'https://mine.example/v1').key, 'general');
  assert.equal(s.modelKey('claude').key, ''); assert.equal(s.modelKey('custom', 'https://other.example/v1').key, '');
  s.save({ provider: 'custom', model: 'm', modelUrl: 'https://a.example/v1', key: 'for-a', allowRemote: true });
  assert.equal(s.modelKey('custom', 'https://a.example/v1').key, 'for-a'); assert.equal(s.modelKey('custom', 'https://b.example/v1').key, '');
});
test('bad settings are refused', (t) => {
  const { s } = make(t);
  for (const b of [{ provider: 'evil' }, { provider: '__proto__' }, { provider: 'custom', modelUrl: 'file:///etc/passwd' }, { provider: 'custom', modelUrl: 'http://u:p@x/' }, { limit: 0 }, { limit: 'x' }, { every: -1 }, { githubToken: 'a b' }, { githubToken: 'a\nb' }]) assert.throws(() => s.save(b), (e) => e.bad, JSON.stringify(b));
});
test('no model is a valid choice', async (t) => {
  const { s } = make(t, { gh: 'tok' }); s.save({ provider: 'none' });
  assert.equal((await s.view()).provider, 'none'); assert.deepEqual((await s.connect()).problems, {});
});
test('the daily limit stops remote reads and leaves local ones alone', async (t) => {
  const { s } = make(t, { fetchImpl: async () => reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(REVIEW) }], usage: { input_tokens: 5, output_tokens: 2 } }) });
  s.save({ ...claude, dailyMax: 2 });
  const { reviewer } = await s.connect();
  await reviewer.review(snap()); await reviewer.review(snap());
  await assert.rejects(reviewer.review(snap()), /daily limit/);
  assert.match((await s.connect()).problems.model, /daily limit/); assert.deepEqual(s.used, { calls: 2, input: 10, output: 4 });
});
test('.env is read next to the program and does not replace real variables', (t) => {
  const { home } = make(t); writeFileSync(join(home, '.env'), 'VR_TEST_A=file\nVR_TEST_B=file\n');
  process.env.VR_TEST_A = 'real'; t.after(() => { delete process.env.VR_TEST_A; delete process.env.VR_TEST_B; });
  loadEnvFile(home); assert.equal(process.env.VR_TEST_A, 'real'); assert.equal(process.env.VR_TEST_B, 'file');
});

const via = (o, ...answers) => { const sent = []; return { sent, r: new Reviewer({ model: 'm', apiKey: 'sk-key', ...o, fetchImpl: async (u, q) => { sent.push({ url: u, headers: q.headers, body: JSON.parse(q.body), redirect: q.redirect }); return answers[Math.min(sent.length, answers.length) - 1](); } }) }; };
const claudeOk = () => reply({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(REVIEW) }] });
const openOk = () => reply({ choices: [{ message: { content: JSON.stringify(REVIEW) } }] });
test('Claude gets its own request format', async () => {
  const { r, sent } = via({ provider: 'claude', model: 'claude-opus-5-6' }, claudeOk);
  assert.equal((await r.review(snap())).summary, 'Fixes it.');
  assert.equal(sent[0].url, 'https://api.anthropic.com/v1/messages'); assert.equal(sent[0].headers['x-api-key'], 'sk-key'); assert.equal(sent[0].headers.authorization, undefined);
  const b = sent[0].body; assert.equal(b.temperature, undefined); assert.equal(b.output_config.format.type, 'json_schema'); assert.equal(b.fallbacks, 'default');
  assert.doesNotMatch(JSON.stringify(b.output_config), /maxLength|maxItems/); assert.equal(sent[0].redirect, 'error');
  const old = via({ provider: 'claude', model: 'claude-haiku-4-5' }, claudeOk); await old.r.review(snap());
  assert.equal(old.sent[0].body.output_config.effort, undefined); assert.equal(old.sent[0].body.fallbacks, undefined);
});
test('ChatGPT, Gemini and OpenRouter get what each accepts', async () => {
  for (const [provider, url, limit] of [['openai', 'https://api.openai.com/v1/chat/completions', 'max_completion_tokens'], ['gemini', 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', 'max_tokens'], ['openrouter', 'https://openrouter.ai/api/v1/chat/completions', 'max_tokens']]) {
    const { r, sent } = via({ provider }, openOk); await r.review(snap());
    assert.equal(sent[0].url, url); assert.equal(sent[0].headers.authorization, 'Bearer sk-key'); assert.ok(sent[0].body[limit]); assert.equal(sent[0].body.temperature, undefined); assert.ok(!r.local);
  }
});
test('refusals, cut-off answers and wrong values are errors, and a key never shows in one', async () => {
  const c = (j) => via({ provider: 'claude' }, () => reply(j)).r.review(snap());
  await assert.rejects(c({ stop_reason: 'refusal', content: [] }), /declined/);
  await assert.rejects(c({ stop_reason: 'max_tokens', content: [{ type: 'text', text: JSON.stringify(REVIEW) }] }), /incomplete/);
  await assert.rejects(via({ provider: 'openai' }, () => reply({ error: { message: 'Bad key sk-key here' } }, 401)).r.review(snap()), (e) => /ChatGPT answered 401: Bad key \(key\)/.test(e.message) && !e.message.includes('sk-key'));
  assert.throws(() => fit({ ...REVIEW, value: 'great' }, SCHEMA)); assert.equal(fit({ ...REVIEW, summary: 'x'.repeat(999) }, SCHEMA).summary.length, 300);
  assert.equal(portable(SCHEMA).properties.value.type, 'string');
});
test('a busy hosted model is tried again; an empty account is not', async () => {
  const busy = via({ provider: 'openai' }, () => reply({ error: { message: 'slow down' } }, 429, { 'retry-after': '0.01' }), openOk);
  await busy.r.review(snap()); assert.equal(busy.sent.length, 2);
  const broke = via({ provider: 'openai' }, () => reply({ error: { message: 'You exceeded your current quota' } }, 429));
  await assert.rejects(broke.r.review(snap()), /quota/); assert.equal(broke.sent.length, 1);
});
test('model lists are cleaned, and common provider names are understood', async () => {
  assert.deepEqual(await listModels('gemini', { fetchImpl: async () => reply({ data: [{ id: 'models/gemini-x' }, { id: 'models/gemini-embedding-1' }] }) }), ['gemini-x']);
  assert.equal(providerId('anthropic'), 'claude'); assert.equal(providerId('ChatGPT'), 'openai'); assert.equal(providerId('openai', 'http://localhost:8080'), 'custom');
  assert.equal(new Reviewer({ provider: 'openai', model: 'm', url: 'http://localhost:8080' }).url, 'http://localhost:8080/v1');
});
test('settings over HTTP: saved, applied, never echoed', async (t) => {
  const { s, store } = make(t, { gh: 'tok', fetchImpl: async (u) => (/\/user$/.test(u) ? reply({ login: 'sam' }) : reply({}, 404)) });
  const app = createApp({ store, settings: s }); await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); t.after(() => app.server.close());
  const hit = async (m, p, b, key = app.key) => { const r = await fetch(`http://127.0.0.1:${app.server.address().port}${p}`, { method: m, headers: { 'x-velvetrope-key': key }, body: b && JSON.stringify(b) }); return { code: r.status, text: await r.text() }; };
  assert.equal((await hit('GET', '/api/settings', null, 'wrong')).code, 401);
  const r = await hit('POST', '/api/settings', claude); assert.equal(r.code, 200); assert.doesNotMatch(r.text, /sk-secret/);
  const st = JSON.parse((await hit('GET', '/api/state')).text); assert.equal(st.account, 'sam'); assert.deepEqual(st.reader, { model: 'claude-opus-5-6', local: false });
  assert.equal((await hit('POST', '/api/settings', { provider: 'openai', model: 'm' })).code, 400);
});
