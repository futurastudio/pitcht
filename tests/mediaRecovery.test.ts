import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { planRecovery, runRecovery, type Inventory, type RecoveryStore } from '../src/services/mediaRecovery';
import { uptimeNotice } from '../src/services/uptimeNotice';
import { GET } from '../src/app/api/cron/recording-backup/route';

const uuid = '01234567-89ab-cdef-0123-456789abcdef';
const source = {
  key: 'v1/' + 'a'.repeat(64) + '-' + 'b'.repeat(64),
  bytes: 1000, tag: 'abc', path: uuid + '/' + uuid + '/1234567890123.webm',
};
const now = new Date().toISOString();
const saved = { key: source.key, bytes: source.bytes, tag: source.tag, seen: now };
const old = new Date(Date.parse(now) - 5 * 86400000).toISOString();
const snapshot = (): Inventory => ({ at: now, sources: [source], copies: [], unlinked: 4, missing: 1 });
function mock(doc: Inventory) {
  const actions: string[] = [];
  const api: RecoveryStore = {
    async checkBuckets() { actions.push('check'); },
    async scan() { actions.push('scan'); return structuredClone(doc); },
    async copy(row) { assert.equal(row.path, source.path); actions.push('copy'); doc.copies.push(saved); },
    async expire(keys) { assert.deepEqual(keys, [saved.key]); actions.push('expiry'); doc.copies = []; },
    async release() { actions.push('release'); },
  };
  return { actions, api };
}

test('daily job copies missing objects once, reconciles and never returns paths', async () => {
  const { actions, api } = mock(snapshot());
  const dry = await runRecovery(api, true);
  assert.equal(dry.projected, 1000);
  assert.deepEqual(actions, ['check', 'scan', 'release']);
  const first = await runRecovery(api);
  assert.ok(first.ok);
  assert.equal(first.copied, 1);
  assert.equal(first.used, 1000);
  assert.equal(first.missing, 1);
  assert.equal(first.unlinked, 4);
  assert.equal(JSON.stringify(first).includes(uuid), false);
  assert.equal((await runRecovery(api)).copied, 0);
  assert.equal(actions.filter(a => a === 'copy').length, 1);
});

test('only expire a stale backup after reconfirming the source is gone', async () => {
  const doc = { ...snapshot(), sources: [], copies: [{ ...saved, seen: old }] };
  const { actions, api } = mock(doc);
  assert.equal((await runRecovery(api)).expired, 1);
  assert.deepEqual(actions, ['check', 'scan', 'scan', 'expiry', 'scan', 'scan', 'release']);
  const restored = mock({ ...snapshot(), copies: [{ ...saved, seen: old }] });
  assert.equal((await runRecovery(restored.api)).expired, 0);
  const recent = mock({ ...snapshot(), sources: [], copies: [saved] });
  assert.equal((await runRecovery(recent.api)).retained, 1);
});

test('keep an object if it becomes active before expiry', async () => {
  const doc = { ...snapshot(), copies: [{ ...saved, seen: old }] };
  const { api, actions } = mock(doc);
  let attempt = 0;
  api.scan = async () => attempt++ ? doc : { ...doc, sources: [] };
  assert.equal((await runRecovery(api)).expired, 0);
  assert.equal(actions.includes('expiry'), false);
});

test('no copy above 10 GB including retained versions', async () => {
  const doc = snapshot();
  doc.copies = [{ ...saved, key: saved.key.replace('a','c'), bytes: 9_999_999_999 }];
  const { api, actions } = mock(doc);
  assert.equal((await runRecovery(api)).limited, true);
  assert.equal(actions.includes('copy'), false);
});

test('deny malformed, stale or ambiguous inventory and invalid destinations', async () => {
  for (const bad of [{ at: old }, { sources: [source, source] }, { copies: [saved, saved] },
    { copies: [{ ...saved, key: source.path }] }, { sources: [{ ...source, path: '../abc' }] },
    { copies: [{ ...saved, bytes: -1 }] }, { copies: [{ ...saved, seen: 'never' }] }]) {
    const { api, actions } = mock({ ...snapshot(), ...bad });
    await assert.rejects(runRecovery(api));
    assert.deepEqual(actions, ['check', 'scan', 'release']);
  }
  const { api, actions } = mock(snapshot());
  api.checkBuckets = async () => { throw Error('public'); };
  await assert.rejects(runRecovery(api));
  assert.deepEqual(actions, []);
});

test('storage errors and lost acknowledgements never cause a blind overwrite', async () => {
  const doc = snapshot();
  const { api, actions } = mock(doc);
  api.copy = async () => { doc.copies = [saved]; throw Error('timeout'); };
  const lost = await runRecovery(api);
  assert.equal(lost.ok, false);
  assert.equal(lost.errors, 1);
  assert.equal((await runRecovery(api)).ok, true);
  assert.equal(actions.filter(s => s === 'release').length, 2);
  assert.equal(planRecovery({ ...doc, copies: [{ ...saved, tag: 'changed' }] }).mismatched, 1);
  assert.equal(planRecovery({ ...doc, copies: [{ ...saved, tag: 'multipart-2' }] }).multipart, 1);
  assert.equal(planRecovery({ ...doc, copies: [{ ...saved, bytes: 333 }] }).mismatched, 1);
});

test('cron rejects an unauthenticated request and cannot run in a preview', async t => {
  const previous = { ...process.env };
  t.after(() => { process.env = previous; });
  process.env.CRON_SECRET = 'local-only';
  const url = 'https://local.invalid/api/cron/recording-backup';
  process.env.VERCEL_ENV = 'production';
  assert.equal((await GET(new Request(url))).status, 401);
  process.env.VERCEL_ENV = 'preview';
  assert.equal((await GET(new Request(url, { headers: { authorization: 'Bearer local-only' } }))).status, 401);
  const config = JSON.parse(readFileSync('vercel.json','utf8'));
  assert.equal(config.crons.filter((c: {path: string}) => c.path === new URL(url).pathname).length, 1);
});

test('Vercel and GitHub send a fixed payload with one shared hourly idempotency key', async () => {
  const keys: string[] = [];
  const workflow = readFileSync('.github/workflows/health-notice.yml', 'utf8');
  const send: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(init?.redirect, 'error');
    const key = new Headers(init?.headers).get('Idempotency-Key')!;
    keys.push(key);
    const payload = JSON.parse(String(init?.body));
    assert.deepEqual(payload.to, ['contact@pitcht.us']);
    for (const part of [payload.text, payload.from, payload.subject, payload.to[0], 'failed-', 'pitcht-health/', 'slice(0, 13)']) {
      assert.ok(workflow.includes(part));
    }
    return Response.json({ id: 'test-only' });
  };
  for (const time of ['10:01','10:54','11:05']) {
    assert.equal(await uptimeNotice('fake', send, new Date('2026-12-17T' + time + ':00Z')), 'accepted');
  }
  assert.equal(keys[0], 'pitcht-health/failed-2026-12-17T10');
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
  assert.equal(await uptimeNotice(undefined,send), 'unconfigured');
  assert.equal(await uptimeNotice('fake', async () => new Response(null,{status:503})), 'failed');
});

test('persistent production failure sends a single fixed notice after three rounds', async t => {
  const { GET: check } = await import('../src/app/api/cron/uptime/route');
  const previous = { ...process.env };
  t.after(() => { process.env = previous; });
  process.env.VERCEL_ENV = 'production';
  process.env.CRON_SECRET = 'fake-cron';
  process.env.RESEND_API_KEY = 'fake-alert';
  const calls: string[] = [];
  t.mock.method(globalThis, 'setTimeout', (fn: () => void) => { fn(); });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url);
    if (url === 'https://api.resend.com/emails') {
      assert.equal(init.method, 'POST');
      assert.equal(calls.length, 13);
      return Response.json({ id: 'simulated' });
    }
    assert.equal(init.method, 'GET');
    assert.equal(init.headers, undefined);
    return new Response('sensitive example', { status: 503 });
  });
  const response = await check(new Request('https://local.invalid/api/cron/uptime',
    { headers: { authorization: 'Bearer fake-cron' } }));
  const data = await response.json();
  assert.equal(response.status, 503);
  assert.equal(data.notice, 'accepted');
  assert.equal(calls.length, 13);
  assert.equal(JSON.stringify(data).includes('sensitive example'), false);
});
