import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { verifiedAccount, canStartPractice } from '../src/services/practiceServer';
import { MAX_AUDIO_BYTES } from '../src/utils/practiceLimits';

// No live providers. The SDK can only reach the transport defined in this test file.
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture';
process.env.OPENAI_API_KEY = 'fixture';
process.env.ANTHROPIC_API_KEY = 'fixture';
const auth = { authorization: 'Bearer fixture' };
const endpoint = 'https://fixture.invalid/api/test';

function mockDb(t: test.TestContext, options: { count?: number; paid?: boolean; failed?: boolean; anonymous?: boolean; confirmed?: boolean } = {}) {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | Request, init: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    assert.equal(url.hostname, 'fixture.invalid');
    calls.push(url.pathname);
    if (url.pathname === '/auth/v1/user') {
      assert.equal(new Headers(init.headers).get('authorization'), auth.authorization);
      return Response.json({ id: 'fixture-user', email: 'tester@example.test', is_anonymous: options.anonymous,
        email_confirmed_at: options.confirmed === false ? null : '2026-01-01T00:00:00Z' });
    }
    assert.equal(url.searchParams.get('user_id'), 'eq.fixture-user');
    if (url.pathname === '/rest/v1/subscriptions') {
      if (options.failed) return Response.json({ message: 'unavailable' }, { status: 403 });
      return Response.json(options.paid ? [{ status: 'active' }] : []);
    }
    assert.equal(url.pathname, '/rest/v1/sessions');
    assert.equal(url.searchParams.get('status'), 'eq.completed');
    return new Response(null, { headers: { 'content-range': '*/' + (options.count ?? 0) } });
  });
  return calls;
}

test('all metered routes require a login before accepting input', async t => {
  const calls = mockDb(t);
  for (const route of [await import('../src/app/api/generate-questions/route'),
    await import('../src/app/api/generate-feedback/route'), await import('../src/app/api/transcribe/route')]) {
    assert.equal((await route.POST(new NextRequest(endpoint, { method: 'POST' }))).status, 401);
  }
  assert.equal(calls.length, 0);
});

for (const options of [{ anonymous: true }, { confirmed: false }]) {
  test('practice requires a confirmed account ' + JSON.stringify(options), async t => {
    mockDb(t, options);
    assert.equal(await verifiedAccount(new Request(endpoint, { headers: auth })), null);
  });
}

for (const [count, paid, allowed] of [[2, false, true], [3, false, false], [12, true, true]] as const) {
  test('plan check for ' + count + ' completions, paid ' + paid, async t => {
    const calls = mockDb(t, { count, paid });
    const account = await verifiedAccount(new Request(endpoint, { headers: auth }));
    assert.ok(account);
    assert.equal(await canStartPractice(account), allowed);
    assert.equal(calls.includes('/rest/v1/sessions'), !paid);
  });
}

for (const failed of [true, false]) {
  test(failed ? 'plan failure is retryable' : 'exhausted free plan stops generation', async t => {
    mockDb(t, { count: 3, failed });
    const { POST } = await import('../src/app/api/generate-questions/route');
    const response = await POST(new NextRequest(endpoint, {
      method: 'POST', headers: auth, body: JSON.stringify({ sessionType: 'internship-interview' }),
    }));
    assert.equal(response.status, failed ? 503 : 403);
  });
}

test('rejects invalid and oversized recordings before transcription', async t => {
  mockDb(t);
  const { POST } = await import('../src/app/api/transcribe/route');
  for (const size of [0, MAX_AUDIO_BYTES + 1]) {
    const body = new FormData();
    body.set('audio', new File([new Uint8Array(size)], 'example.webm', { type: 'audio/webm' }));
    const result = await POST(new NextRequest(endpoint, { method: 'POST', headers: auth, body }));
    assert.equal(result.status, size ? 413 : 400);
  }
});

test('deletion is explicit and cannot partially destroy an account', async t => {
  const calls = mockDb(t);
  const { POST } = await import('../src/app/api/delete-account/route');
  assert.equal((await POST()).status, 503);
  assert.deepEqual(calls, []);
});
