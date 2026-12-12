import assert from 'node:assert/strict';
import test from 'node:test';
import { GET, POST } from '../src/app/api/account-deletion-request/route';
import { POST as legacyDelete } from '../src/app/api/delete-account/route';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://deletion.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-only';
const owner = '00000000-0000-4000-9000-000000000001';
const other = '00000000-0000-4000-9000-000000000002';
const receipt = {
  user_id: owner,
  request_id: '00000000-0000-4000-9000-000000000003',
  requested_at: '2026-12-12T20:10:00.000Z',
  status: 'pending',
};
const input = { expectedUserId: owner, confirmation: 'REQUEST_DELETION' };

function request(method: 'GET' | 'POST', body: unknown = input, token = 'fixture') {
  return new Request('https://deletion.invalid/api/account-deletion-request', {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
}

function fixture(t: test.TestContext, mode = '') {
  const routes: string[] = [];
  let row: typeof receipt | undefined;
  t.mock.method(globalThis, 'fetch', async (input: string | Request, init: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    routes.push(method + ' ' + url.pathname);
    assert.equal(url.hostname, 'deletion.invalid');
    if (url.pathname === '/auth/v1/user') {
      assert.equal(method, 'GET');
      assert.equal(headers.get('authorization'), 'Bearer fixture');
      if (mode === 'expired') return Response.json({ message: 'denied' }, { status: 401 });
      return Response.json({
        id: owner, is_anonymous: mode === 'anonymous', email: 'fixture@example.test',
        email_confirmed_at: mode === 'unconfirmed' ? null : '2026-12-01T00:00:00Z',
      });
    }
    assert.equal(url.pathname, '/rest/v1/account_deletion_requests');
    assert.equal(headers.get('authorization'), 'Bearer fixture-only');
    if (method === 'POST') {
      assert.equal(url.searchParams.get('on_conflict'), 'user_id');
      assert.match(headers.get('prefer')!, /resolution=ignore-duplicates/);
      assert.deepEqual(JSON.parse(String(init.body)), { user_id: owner });
      if (mode === 'write-error') return Response.json({ message: 'private failure' }, { status: 403 });
      if (mode !== 'missing') row ??= { ...receipt };
      return new Response(null, { status: 201 });
    }
    assert.equal(method, 'GET');
    assert.equal(url.searchParams.get('user_id'), 'eq.' + owner);
    if (mode === 'read-error') return Response.json({ message: 'private failure' }, { status: 403 });
    if (mode === 'wrong-owner') return Response.json([{ ...receipt, user_id: other }]);
    if (mode === 'bad-state') return Response.json([{ ...receipt, status: 'deleted' }]);
    if (mode === 'ambiguous') return Response.json([receipt, receipt]);
    return Response.json(row ? [row] : []);
  });
  return { routes, startReview() { if (row) row.status = 'reviewing'; } };
}

test('legacy clients never receive a false deletion success', async (t) => {
  const { routes } = fixture(t);
  assert.equal((await legacyDelete()).status, 503);
  assert.deepEqual(routes, []);
});

test('missing bearer credentials never reach the database', async (t) => {
  const { routes } = fixture(t);
  assert.equal((await GET(request('GET', null, ''))).status, 401);
  assert.equal((await POST(request('POST', input, ''))).status, 401);
  assert.deepEqual(routes, []);
});

for (const mode of ['anonymous', 'expired', 'unconfirmed']) {
  test(mode + ' login cannot read or submit any request', async (t) => {
    const { routes } = fixture(t, mode);
    assert.equal((await GET(request('GET'))).status, 401);
    assert.equal((await POST(request('POST'))).status, 401);
    assert.deepEqual(routes, ['GET /auth/v1/user', 'GET /auth/v1/user']);
  });
}

test('requires explicit confirmation on the same signed-in account, without arbitrary targets', async (t) => {
  const { routes } = fixture(t);
  for (const body of [null, {}, { ...input, confirmation: false }, { ...input, userId: other }]) {
    assert.equal((await POST(request('POST', body))).status, 400);
  }
  assert.equal((await POST(request('POST', { ...input, expectedUserId: other }))).status, 403);
  assert.ok(routes.every((path) => path === 'GET /auth/v1/user'));
});

test('one durable request survives retries and manual review without account, media or billing writes', async (t) => {
  const { routes, startReview } = fixture(t);
  assert.deepEqual(await (await GET(request('GET'))).json(), { status: 'none' });
  const submitted = await POST(request('POST'));
  assert.equal(submitted.status, 202);
  assert.match(submitted.headers.get('cache-control')!, /no-store/);
  const original = { requestId: receipt.request_id, requestedAt: receipt.requested_at, status: 'pending' };
  assert.deepEqual(await submitted.json(), original);
  startReview();
  const retry = await POST(request('POST'));
  assert.equal(retry.status, 202);
  const current = { ...original, status: 'reviewing' };
  assert.deepEqual(await retry.json(), current);
  assert.deepEqual(await (await GET(request('GET'))).json(), current);
  assert.ok(routes.every((path) => [
    'GET /auth/v1/user', 'GET /rest/v1/account_deletion_requests', 'POST /rest/v1/account_deletion_requests',
  ].includes(path)));
});

for (const mode of ['missing', 'read-error', 'write-error', 'wrong-owner', 'bad-state', 'ambiguous']) {
  test('fails closed without a confirmed receipt — ' + mode, async (t) => {
    fixture(t, mode);
    const response = await POST(request('POST'));
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /private failure|requestId|pending|reviewing/);
  });
}
