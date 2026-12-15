import assert from 'node:assert/strict';
import test from 'node:test';
import { POST } from '../src/app/api/notify-signup/route';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://signup.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture';
process.env.RESEND_API_KEY = 'fixture-only';
process.env.VERCEL_ENV = 'production';

function call(token = true) {
  return POST(new Request('https://signup.invalid/api/notify-signup', {
    method: 'POST',
    headers: token ? { Authorization: 'Bearer fixture', 'user-agent': 'stranger' } : {},
    body: JSON.stringify({ email: 'stranger@untouched.invalid', signupMethod: 'stranger' }),
  }));
}
function fixture(t: test.TestContext, overrides: object = {}, failFirst = false) {
  const sends: { key: string | null; body: string }[] = [];
  const user = {
    id: 'fixture-id', email: 'verified@fixture.local', email_confirmed_at: new Date().toISOString(),
    identities: [{ provider: 'google', identity_data: { email_verified: true, email: 'verified@fixture.local' } }],
    created_at: new Date().toISOString(), app_metadata: { provider: 'google' }, ...overrides,
  };
  t.mock.method(globalThis, 'fetch', async (input: string | Request, init: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.href === 'https://signup.invalid/auth/v1/user') return Response.json(user);
    assert.equal(url.href, 'https://api.resend.com/emails');
    const key = new Headers(init.headers).get('idempotency-key');
    sends.push({ key, body: String(init.body) });
    if (failFirst && sends.length === 1) return Response.json({ error: 'private reason' }, { status: 429 });
    return Response.json({ id: 'private-id' });
  });
  return sends;
}

test('signup requires proof of a confirmed account', async t => {
  const sends = fixture(t, { email_confirmed_at: null });
  assert.equal((await call(false)).status, 401);
  assert.equal((await call()).status, 401);
  assert.equal(sends.length, 0);
});
for (const [name, patch] of Object.entries({
  autoConfirmed: { app_metadata: { provider: 'email' } },
  mismatched: { email: 'changed@fixture.local' },
  missingProof: { identities: [] },
  old: { created_at: new Date(Date.now() - 3700_000).toISOString() },
  invalid: { created_at: 'broken' },
  future: { created_at: new Date(Date.now() + 1800_000).toISOString() },
  test: { email: 'synthetic@pitcht.test' },
  audit: { app_metadata: { pitcht_audit_run: true, provider: 'email' } },
})) {
  test('skip signup delivery for ' + name + ' record', async t => {
    const sends = fixture(t, patch);
    assert.equal((await call()).status, 204);
    assert.equal(sends.length, 0);
  });
}

test('partial acceptance is retryable with stable keys, verified recipients and no leaked provider data', async t => {
  const sends = fixture(t, {}, true);
  const first = await call();
  assert.equal(first.status, 503);
  assert.doesNotMatch(await first.text(), /private/);
  const second = await call();
  assert.deepEqual(await second.json(), { accepted: true });
  assert.equal(sends.length, 4);
  assert.deepEqual(sends.slice(0, 2), sends.slice(2));
  assert.equal(new Set(sends.map(x => x.key)).size, 2);
  assert.ok(sends.every(x => x.key?.endsWith('/fixture-id')));
  assert.doesNotMatch(JSON.stringify(sends), /stranger/);
  assert.deepEqual(sends.slice(0, 2).map(x => JSON.parse(x.body).to), ['contact@pitcht.us', 'verified@fixture.local']);
});

test('previews never send signup notifications', async t => {
  const sends = fixture(t);
  process.env.VERCEL_ENV = 'preview';
  try {
    assert.equal((await call()).status, 204);
    assert.equal(sends.length, 0);
  } finally { process.env.VERCEL_ENV = 'production'; }
});

test('an email signup with a confirmed link is eligible', async t => {
  const sends = fixture(t, { app_metadata: { provider: 'email' }, confirmation_sent_at: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await call()).status, 200);
  assert.equal(sends.length, 2);
});
