import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createApp } from '../src/server.js';
import { Store } from '../src/store.js';
import { triage } from '../src/triage.js';
import { summaryTable } from '../src/action.js';
import { snap } from './fixtures.js';

async function setup(t) {
  const writes = [], store = new Store(':memory:');
  store.save(await triage(snap()));
  const app = createApp({ store, reviewer: null, gh: { request: async (...a) => { writes.push(a); return { html_url: 'https://github.com/x' }; } } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => { app.server.close(); store.close(); });
  const port = app.server.address().port;
  const hit = (method, path, { key = app.key, host = `127.0.0.1:${port}`, body } = {}) => new Promise((ok, no) => {
    const q = request({ port, host: '127.0.0.1', method, path, headers: { host, 'x-velvetrope-key': key } }, (r) => { let d = ''; r.on('data', (c) => { d += c; }).on('end', () => ok({ code: r.statusCode, headers: r.headers, body: d })); });
    q.on('error', no); q.end(body && JSON.stringify(body));
  });
  return { hit, writes, store };
}
test('needs the key and a local host name', async (t) => {
  const { hit } = await setup(t);
  assert.equal((await hit('GET', '/api/state', { key: 'nope' })).code, 401);
  assert.equal((await hit('GET', '/', { host: 'evil.example' })).code, 403);
  const page = await hit('GET', '/');
  assert.equal(page.code, 200); assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(JSON.parse((await hit('GET', '/api/state')).body).reports.length, 1);
});
test('publishes only what was asked, and only known labels', async (t) => {
  const { hit, writes } = await setup(t);
  const base = { repo: 'acme/widget', number: 7 };
  assert.equal((await hit('POST', '/api/publish', { body: { ...base, kind: 'label', label: 'anything' } })).code, 400);
  assert.equal((await hit('POST', '/api/publish', { body: { ...base, kind: 'close' } })).code, 400);
  assert.equal((await hit('POST', '/api/publish', { body: { ...base, kind: 'comment', body: ' ' } })).code, 400);
  assert.equal(writes.length, 0);
  assert.equal((await hit('POST', '/api/publish', { body: { ...base, kind: 'comment', body: 'Hi' } })).code, 200);
  assert.deepEqual(writes, [['POST', '/repos/acme/widget/issues/7/comments', { body: 'Hi' }]]);
});
test('the page is told when nothing changed, and never gets the fingerprints', async (t) => {
  const { hit, store } = await setup(t), get = async (q = '') => JSON.parse((await hit('GET', `/api/state${q}`)).body);
  const s = await get();
  assert.ok(s.reports[0].lane && s.reports[0].label && !s.reports[0].touches);
  assert.equal((await get(`?rev=${s.rev}`)).unchanged, true);
  store.decide('acme/widget', 7, 'genuine');
  assert.equal((await get(`?rev=${s.rev}`)).reports[0].decision, 'genuine');
});
test('a deeper read needs a model and a known pull request', async (t) => {
  const { hit } = await setup(t);
  assert.equal((await hit('POST', '/api/deep', { body: { repo: 'acme/widget', number: 99 } })).code, 400);
  assert.match((await hit('POST', '/api/deep', { body: { repo: 'acme/widget', number: 7 } })).body, /needs a model/);
});
test('decisions are stored and validated', async (t) => {
  const { hit, store } = await setup(t);
  assert.equal((await hit('POST', '/api/decide', { body: { repo: 'acme/widget', number: 7, decision: 'evil' } })).code, 400);
  assert.equal((await hit('POST', '/api/decide', { body: { repo: 'acme/widget', number: 7, decision: 'slop' } })).code, 200);
  assert.equal(store.decisions('acme/widget').length, 1);
});
test('the job summary cannot be broken by a hostile title', async () => {
  const r = await triage(snap({ title: 'a | b\n# [x](http://evil) @everyone <img>' }));
  const row = summaryTable({ repo: 'a/b', skipped: 0, reports: [r] }).split('\n').find((l) => l.includes('#7'));
  assert.equal(row.match(/(?<!\\)\|/g).length, 4); assert.doesNotMatch(row, /\[x\]|@everyone|<img/);
});
test('no code path can close, merge or approve a pull request', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const src = new URL('../src/', import.meta.url);
  for (const f of readdirSync(src).filter((x) => x.endsWith('.js'))) {
    const t = readFileSync(new URL(f, src), 'utf8');
    assert.doesNotMatch(t, /'(PUT|PATCH|DELETE)'|\/merge\b|\/reviews\b|mutation\s*[({]/, f);
  }
});
