import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { healthFailure, hasFreshInterview } from '../scripts/audit-health';
import { ownsClip, removeFixture, verifyIdentity } from '../scripts/audit-test-accounts';
import { pickFixture } from '../scripts/audit-fixtures';
import { persistedAnswer } from '../scripts/audit-db-assertions';
import { passed, persistRun, requiredCheckpoints } from '../scripts/audit-reporter';

const now = Date.parse('2026-12-12T21:00:00Z');
const timestamp = new Date(now).toISOString();
const pass = { status: 'pass' };
const checks = { database: pass, storage: pass, anthropic: pass, openai: pass };

test('health requires four checks, a fresh response and a healthy 200', () => {
  const body = { status: 'healthy', timestamp, checks };
  assert.equal(healthFailure(200, body, now), null);
  for (const item of [null, {}, { ...body, status: 'degraded' }, { ...body, timestamp: 'invalid' },
    { ...body, timestamp: new Date(now - 301_000).toISOString() }, { ...body, checks: { database: pass } }]) {
    assert.ok(healthFailure(200, item, now));
  }
  assert.ok(healthFailure(503, body, now));
  const warning = healthFailure(200, { ...body, checks: { ...checks, storage: { status: 'warn', message: 'private' } } }, now);
  assert.match(warning!, /storage/);
  assert.doesNotMatch(warning!, /private/);
});

test('heartbeat rejects skipped, stale, malformed or unrelated jobs', () => {
  const run = { display_title: 'Pitcht verified interview', created_at: timestamp, status: 'completed',
    conclusion: 'success', head_branch: 'main' };
  assert.equal(hasFreshInterview({ workflow_runs: [run] }, now), true);
  assert.equal(hasFreshInterview({ workflow_runs: [run] }, now + 27 * 3600_000), false);
  for (const entry of [{ ...run, conclusion: 'skipped' }, { ...run, display_title: 'digest' },
    { ...run, head_branch: 'other' }, null]) {
    assert.equal(hasFreshInterview({ workflow_runs: [entry] }, now), false);
  }
});

test('only uptime checks may be scheduled, with no messaging, pooled secrets, public artifacts or ignored failures', () => {
  const audit = readFileSync('.github/workflows/audit.yml', 'utf8');
  const health = readFileSync('.github/workflows/health.yml', 'utf8');
  assert.doesNotMatch(audit, /schedule:|cron:/);
  assert.doesNotMatch(audit + health, /repository_dispatch:|upload-artifact|continue-on-error|RESEND_|AUDIT_TEST_ACCOUNT_PASSWORD|\$\$\{\{/);
  assert.match(audit, /vars.PITCHT_AUDIT_ENABLED == 'true' && inputs.confirm/);
  assert.doesNotMatch(health, /SUPABASE_|ANTHROPIC_|secrets\./);
});

const runId = 'a1b2c3d4-0000-4444-9999-000000000000';
const userId = 'a1b2c3d4-0000-4444-9999-111111111111';
const sessionId = 'a1b2c3d4-0000-4444-9999-222222222222';
const account = { runId, userId, email: 'audit-e2e-' + runId + '@pitcht.test', password: 'fixture' };
const user = {
  id: userId, email: account.email,
  app_metadata: { pitcht_audit_run: runId }, user_metadata: { is_audit_account: true },
};
const clip = '1797109346235.webm';
const path = userId + '/' + sessionId + '/' + clip;
const fixture = pickFixture(0);

test('cleanup requires the UUID, exact synthetic identity and a server-controlled run tag', () => {
  verifyIdentity(user, account);
  for (const value of [null, { ...user, email: 'other@pitcht.test' }, { ...user, id: runId },
    { ...user, app_metadata: {} }, { ...user, user_metadata: {} }]) {
    assert.throws(() => verifyIdentity(value, account));
  }
  assert.equal(ownsClip(path, userId, sessionId), true);
  assert.equal(ownsClip(path.replace(clip, runId + '.webm'), userId, sessionId), true);
  assert.equal(ownsClip(path.replace(clip, runId + '/other.webm'), userId, sessionId), false);
  for (const suffix of ['audio.webm', 'mp4', 'm4a']) {
    assert.equal(ownsClip(path.replace('webm',suffix), userId, sessionId), true);
    assert.equal(ownsClip(path.replace('webm',suffix), runId, sessionId), false);
  }
  assert.equal(ownsClip(path.replace('webm','audio.webm.other'), userId, sessionId), false);
  assert.equal(ownsClip(path, userId, runId), false);
  assert.equal(ownsClip(path.replace(clip, '../' + clip), userId, sessionId), false);
});

// Use the real client with a transport that only serves fixture responses.
function mockClient(mode = '') {
  const deleted: string[] = [];
  const queries: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'audit.invalid') throw new Error('Network disallowed');
    const resource = url.pathname.split('/').at(-1)!;
    const json = (value: unknown, status = 200) => Response.json(value, { status });
    queries.push(url.pathname + url.search);
    if (init?.method === 'DELETE') {
      deleted.push(resource);
      if (resource === 'recordings') {
        assert.deepEqual(JSON.parse(String(init.body)).prefixes, [path]);
        return json([{ name: path }]);
      }
      if (resource === 'sessions') {
        assert.equal(url.searchParams.get('user_id'), 'eq.' + userId);
        assert.equal(url.searchParams.get('id'), 'eq.' + sessionId);
        return json([{ id: sessionId }]);
      }
      if (resource === userId) return json(mode === 'empty-delete' ? {} : user);
      throw new Error('Unexpected write');
    }
    if (resource === userId && deleted.includes(userId)) {
      if (mode === 'still-present') return json(user);
      if (mode === 'denied') return json({ code: 'forbidden', message: 'denied' }, 403);
      return new Response(JSON.stringify({ code: 'user_not_found', message: 'User not found' }), {
        status: 404, headers: { 'Content-Type': 'application/json', 'X-Supabase-Api-Version': '2024-01-01' },
      });
    }
    if (resource === userId) return json(mode === 'untagged' ? { ...user, app_metadata: {} } : user);
    if (resource === 'subscriptions') return json(mode === 'subscribed' ? [{ id: 'unexpected' }] : []);
    if (resource === 'sessions') return json(deleted.includes('sessions') ? [] : [{
      id: sessionId, user_id: userId, status: 'completed', questions: [{ count: 7 }],
      session_type: fixture.sessionType, context: mode === 'foreign' ? 'unknown' : fixture.jd,
    }]);
    if (url.pathname.includes('/object/list/')) {
      if (deleted.includes('recordings')) return json([]);
      const root = JSON.parse(String(init?.body)).prefix === userId;
      return json([{ name: root ? sessionId : mode === 'unknown-file' ? 'unknown.txt' : clip }]);
    }
    if (resource === 'questions') return json([]);
    if (resource === 'recordings') {
      if (mode === 'db-error') return json({ message: 'query failed' }, 400);
      return json(deleted.includes('sessions') ? [] : [{
        video_url: mode === 'mislinked' ? 'other' : path,
        transcript: 'synthetic', duration: 18, words_per_minute: 120,
        analyses: mode === 'missing' ? [] : [{ summary: 'feedback' }],
      }]);
    }
    if (resource === 'audit_runs') return json({ message: 'write error' }, 400);
    throw new Error('Unimplemented request');
  };
  const sb = createClient('https://audit.invalid', 'fixture', {
    global: { fetch: mockFetch }, auth: { persistSession: false, autoRefreshToken: false },
  });
  return { sb, deleted, queries };
}

test('recordings are joined by session and must contain coaching before passing', async () => {
  const { sb, queries } = mockClient();
  assert.equal((await persistedAnswer(sb, account, fixture))?.summary, 'feedback');
  assert.ok(queries.some((query) => query.includes('/recordings?') && query.includes('session_id=eq.' + sessionId)));
  assert.equal(await persistedAnswer(mockClient('missing').sb, account, fixture), undefined);
  await assert.rejects(persistedAnswer(mockClient('db-error').sb, account, fixture));
});

test('unverified, subscribed, mismatched or unreadable fixtures fail before the first delete', async () => {
  for (const mode of ['untagged', 'subscribed', 'foreign', 'unknown-file', 'mislinked', 'db-error']) {
    const { sb, deleted } = mockClient(mode);
    await assert.rejects(removeFixture(sb, account, fixture));
    assert.deepEqual(deleted, []);
  }
});

test('cleanup only removes the exact seeded recording, owned session and tagged auth identity', async () => {
  const { sb, deleted } = mockClient();
  await removeFixture(sb, account, fixture);
  assert.deepEqual(deleted, ['recordings', 'sessions', userId]);
});

test('incomplete, failed and unpersisted audit runs cannot pass', async () => {
  const ok = { verdict: 'PASS' as const, reason: 'ok' };
  const run = { startedAt: new Date(), checkpoints: Object.fromEntries(requiredCheckpoints.map((name) => [name, ok])) };
  assert.equal(passed({ ...run, checkpoints: {} }), false);
  assert.equal(passed({ ...run, failedReason: 'error' }), false);
  assert.equal(passed({ ...run, checkpoints: { playback: ok, cleanup: ok } }), false);
  assert.equal(passed(run), true);
  await assert.rejects(persistRun(mockClient().sb, run), /persist/);
});

test('cleanup verifies an empty Auth delete response by reading back the exact ID', async () => {
  const { sb, deleted } = mockClient('empty-delete');
  await removeFixture(sb, account, fixture);
  assert.deepEqual(deleted, ['recordings', 'sessions', userId]);
});

test('cleanup never treats a remaining user or denied lookup as confirmed removal', async () => {
  for (const mode of ['still-present', 'denied']) {
    await assert.rejects(removeFixture(mockClient(mode).sb, account, fixture), /unconfirmed/);
  }
});
