import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { GET as cron } from '../src/app/api/cron/sms-check/route';
import { POST as inbound } from '../src/app/api/sms/inbound/route';
import { POST as send } from '../src/app/api/sms/send/route';
import { POST as verify } from '../src/app/api/sms/verify/route';
import { handleInbound, sendReminder, smsDatabase } from '../src/services/smsAgent';
import {
  makeChallenge, smsCalendar, smsSlot, validChallenge, verificationId,
} from '../src/services/smsPolicy';

const origin = 'https://sms.invalid';
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const phone = '+12025550100';
const sender = '+12025550101';
const token = 'fixture-twilio-auth';
const accountSid = 'AC' + '0'.repeat(32);
const endpoint = origin + '/api/sms/inbound';
const sid = (id: number) => 'SM' + String(id).padStart(32, '0');
const fixture = {
  id: other, user_id: owner, phone_number: phone, timezone: 'America/New_York',
  sms_opt_in: true, sms_consent_at: '2026-03-01T17:00:00.000Z', updated_at: '2026-03-01T17:00:00.000Z',
  sms_unsubscribed_at: null as string | null, phone_verified: true,
};

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: origin, SUPABASE_SERVICE_ROLE_KEY: 'fixture-only',
  NEXT_PUBLIC_APP_URL: '', NEXT_PUBLIC_URL: origin + '/', TWILIO_ACCOUNT_SID: accountSid,
  TWILIO_AUTH_TOKEN: token, TWILIO_PHONE_NUMBER: sender, CRON_SECRET: 'fixture-cron',
});

const command = (Body: string, id: number) => ({
  Body, MessageSid: sid(id), AccountSid: accountSid, To: sender, From: phone,
});
function hook(params: Record<string, string>, valid = true, duplicate = false) {
  const signed = endpoint + Object.keys(params).sort().map(k => k + params[k]).join('');
  const signature = createHmac('sha1', token).update(signed).digest('base64');
  const form = new URLSearchParams(params);
  if (duplicate) form.append('From', phone);
  return inbound(new Request(endpoint, {
    method: 'POST', headers: { 'x-twilio-signature': valid ? signature : 'bad' }, body: form,
  }));
}
function request(input: unknown, secret = 'fixture') {
  return new Request(origin, {
    method: 'POST', body: JSON.stringify(input),
    headers: secret ? { Authorization: 'Bearer ' + secret } : {},
  });
}
const check = (expectedUserId = owner, credential = 'fixture') =>
  verify(request({ expectedUserId, phoneNumber: phone }, credential));

type Row = Record<string, string>;
function sandbox(t: test.TestContext) {
  const prefs = [{ ...fixture }];
  const messages: Row[] = [];
  const calls: string[] = [];
  const sends: string[] = [];
  const failures = new Set<string>();
  const changes: { onClaim?: () => void; onGrant?: () => void } = {};
  let seq = 0;
  const tick = () => new Date(Date.now() + (++seq)).toISOString();
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.origin, origin, 'no real network requests');
    const table = url.pathname.split('/').pop()!;
    const method = init.method ?? 'GET';
    calls.push(method + ' ' + table);
    if (failures.has(method + ' ' + table)) return Response.json({ message: 'fixture' }, { status: 403 });
    if (table === 'user') return Response.json({
      id: owner, email: 'owner@example.test', email_confirmed_at: fixture.updated_at,
    });
    if (table === 'sessions') return Response.json([{ id: other, created_at: '2020-01-01T00:00:00Z' }]);
    assert.ok(table === 'sms_preferences' || table === 'sms_messages');
    if (method === 'POST') {
      assert.equal(table, 'sms_messages');
      const row = JSON.parse(String(init.body));
      if (messages.some(m => (row.twilio_sid && m.twilio_sid === row.twilio_sid) || (row.id && row.id === m.id))) {
        return Response.json({ code: '23505' }, { status: 409 });
      }
      messages.unshift({ id: 'message-' + seq, sent_at: tick(), ...row });
      if (row.message === 'Phone confirmation pending') changes.onClaim?.();
      return new Response(null, { status: 201 });
    }
    const rows = (table === 'sms_messages' ? messages : prefs).filter(row => {
      for (const [key, value] of url.searchParams.entries()) {
        const field = String((row as Row)[key]);
        if (value.startsWith('eq.') && field !== value.slice(3)) return false;
        if (value.startsWith('is.') && field !== value.slice(3)) return false;
        if (value.startsWith('in.(') && !value.includes(field)) return false;
        if (value.startsWith('gte.') && field < value.slice(4)) return false;
      }
      return true;
    });
    if (method === 'PATCH') {
      for (const row of rows) Object.assign(row, JSON.parse(String(init.body)), { updated_at: tick() });
      if (table === 'sms_preferences' && JSON.parse(String(init.body)).sms_opt_in) changes.onGrant?.();
      if (!url.searchParams.has('select')) return new Response(null, { status: 204 });
    }
    return Response.json(rows.slice(0, Number(url.searchParams.get('limit') ?? rows.length)));
  });
  const deliver = async (to: string, body: string) => {
    assert.equal(to, phone);
    sends.push(body);
    return { status: 'queued', sid: sid(500 + sends.length) };
  };
  function verified() {
    messages.unshift({
      id: verificationId(prefs[0]), user_id: owner, phone_number: phone, trigger: 'user_reply',
      direction: 'inbound', status: 'delivered', twilio_sid: sid(90), message: 'Phone verified', sent_at: tick(),
    });
  }
  return { db: smsDatabase(), prefs, messages, calls, sends, failures, deliver, verified, changes };
}

test('the scheduler fails closed, including a missing secret and unknown triggers', async t => {
  const { calls } = sandbox(t);
  const secret = process.env.CRON_SECRET!;
  delete process.env.CRON_SECRET;
  try {
    assert.equal((await cron(request(null, 'undefined'))).status, 401);
    assert.equal((await send(request({}, 'undefined'))).status, 401);
  } finally {
    process.env.CRON_SECRET = secret;
  }
  for (const trigger of ['ai_reply', 'toString', 'invalid']) {
    assert.equal((await send(request({ userId: owner, trigger }, secret))).status, 400);
  }
  assert.deepEqual(calls, []);
});

test('Twilio signature, account, sender, SID and form cardinality are checked before DB access', async t => {
  const { calls } = sandbox(t);
  const params = command('STOP', 1);
  assert.equal((await hook(params, false)).status, 403);
  assert.equal((await hook(params, true, true)).status, 403);
  assert.equal((await hook({ ...params, AccountSid: 'other' })).status, 403);
  assert.equal((await hook({ ...params, To: phone })).status, 403);
  assert.equal((await hook({ ...params, MessageSid: '' })).status, 400);
  assert.equal((await hook({ ...params, From: 'invalid' })).status, 400);
  assert.deepEqual(calls, []);
});

test('missing receiver configuration never issues a challenge or sends an SMS', async t => {
  const { messages, sends, prefs } = sandbox(t);
  prefs[0].sms_opt_in = false;
  delete process.env.TWILIO_ACCOUNT_SID;
  try {
    assert.equal((await check()).status, 503);
    assert.equal((await hook(command('some text', 20))).status, 403);
  } finally {
    process.env.TWILIO_ACCOUNT_SID = accountSid;
  }
  assert.deepEqual(sends, []);
  assert.deepEqual(messages, []);
});

test('challenge requires authenticated matching ownership, exact opt-in and one matching preference', async t => {
  const { prefs, messages, calls } = sandbox(t);
  assert.equal((await check(owner, '')).status, 401);
  assert.equal((await check(other)).status, 403);
  prefs[0].sms_opt_in = false;
  prefs[0].sms_consent_at = '';
  assert.equal((await check()).status, 409);
  Object.assign(prefs[0], fixture);
  prefs.push({ ...fixture, user_id: other, sms_opt_in: false });
  assert.equal((await check()).status, 409);
  assert.equal((await hook(command('START', 10))).status, 200);
  assert.equal((await hook(command('Could you coach me?', 11))).status, 200);
  assert.equal((await hook({ ...command('unsubscribe me', 12), OptOutType: 'STOP' })).status, 200);
  assert.ok(prefs.every(p => p.sms_opt_in === false && p.sms_consent_at === null && !!p.sms_unsubscribed_at));
  assert.deepEqual(messages.map(m => m.message), ['STOP']);
  assert.ok(!calls.some(c => /sessions|recordings/.test(c)));
});

test('signed confirmation is bound to one consent version and expires after ten minutes', async t => {
  const { prefs, messages } = sandbox(t);
  prefs[0].sms_opt_in = false;
  const pending = await check();
  assert.match(pending.headers.get('cache-control')!, /no-store/);
  const challenge = await pending.json();
  assert.equal(challenge.verified, false, 'self-reported phone_verified is insufficient');
  assert.equal(challenge.to, sender);
  assert.equal(prefs[0].sms_opt_in, false);
  assert.equal(validChallenge(prefs[0], challenge.text), true);
  assert.equal(validChallenge(fixture, challenge.text, Date.parse(challenge.expiresAt)), false);
  for (const change of [
    { phone_number: sender }, { user_id: other }, { sms_consent_at: 'changed' }, { updated_at: 'changed' },
  ]) assert.equal(validChallenge({ ...fixture, ...change }, challenge.text), false);
  const params = command(challenge.text, 20);
  assert.equal((await hook({ ...params, Body: params.Body + 'X' })).status, 200);
  assert.equal(messages.length, 0);
  assert.equal(await (await hook(params)).text(), '<Response/>');
  await hook(params);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].message, 'Phone verified');
  assert.equal(prefs[0].sms_opt_in, true);
  assert.notEqual(prefs[0].updated_at, fixture.updated_at);
  assert.equal(messages[0].id, verificationId(prefs[0]));
  assert.deepEqual(await (await check()).json(), { verified: true });
  prefs[0].updated_at = new Date(Date.parse(prefs[0].updated_at) + 1_000).toISOString();
  await hook({ ...params, MessageSid: sid(21) });
  assert.equal((await check()).status, 409);
});

test('pending consent never activates on a stale grant, a concurrent phone claim, or failed proof write', async t => {
  const { prefs, failures, changes, messages, sends } = sandbox(t);
  prefs[0].sms_opt_in = false;
  const text = () => makeChallenge(prefs[0]).text;
  changes.onClaim = () => { prefs[0].updated_at = '2026-04-01T17:00:00Z'; };
  assert.equal((await hook(command(text(), 22))).status, 200);
  assert.equal(prefs[0].sms_opt_in, false);
  changes.onClaim = undefined;
  changes.onGrant = () => { prefs.push({ ...fixture, id: owner, user_id: other }); };
  assert.equal((await hook(command(text(), 23))).status, 503);
  assert.equal(prefs[0].sms_opt_in, false);
  prefs.pop();
  changes.onGrant = undefined;
  failures.add('PATCH sms_messages');
  assert.equal((await hook(command(text(), 24))).status, 503);
  assert.equal(prefs[0].sms_opt_in, false);
  assert.ok(!messages.some(m => m.message === 'Phone verified'));
  assert.deepEqual(sends, []);
  failures.clear();
  assert.equal((await hook(command(text(), 25))).status, 200);
  assert.equal(prefs[0].sms_opt_in, true);
  assert.equal(messages.filter(m => m.message === 'Phone verified').length, 1);
});

test('STOP survives preference edits, START requires fresh consent, and replay cannot undo that consent', async t => {
  const { verified, prefs } = sandbox(t);
  verified();
  const stop = command('stop now', 30);
  const start = command('START', 31);
  assert.equal((await hook(stop)).status, 200);
  prefs[0] = { ...fixture }; // Even forcing every client field back cannot clear the marker.
  assert.equal((await check()).status, 409);
  await hook(start);
  assert.equal(prefs[0].sms_opt_in, false);
  assert.equal(prefs[0].sms_consent_at, null);
  prefs[0].sms_consent_at = fixture.sms_consent_at;
  await hook(stop);
  await hook(start);
  assert.equal(prefs[0].sms_opt_in, false);
  assert.equal((await (await check()).json()).verified, false);
});

test('partial STOP or START failures are reported, suppressed and repairable without restoring an old proof', async t => {
  const { prefs, failures, verified } = sandbox(t);
  verified();
  failures.add('PATCH sms_preferences');
  const stop = command('STOP', 40);
  const start = command('START', 41);
  assert.equal((await hook(stop)).status, 503);
  assert.equal((await check()).status, 409);
  assert.equal((await hook(start)).status, 503);
  assert.equal((await check()).status, 409);
  failures.clear();
  assert.equal((await hook(stop)).status, 200);
  assert.equal(prefs[0].sms_opt_in, false);
  Object.assign(prefs[0], fixture);
  assert.equal((await hook(start)).status, 200);
  assert.equal(prefs[0].sms_opt_in, false);
  prefs[0].sms_consent_at = fixture.sms_consent_at;
  assert.equal((await (await check()).json()).verified, false);
  failures.add('POST sms_messages');
  assert.equal((await hook(command('STOP', 42))).status, 503);
  assert.equal(prefs[0].sms_opt_in, false);
});

test('user-editable verification never permits reminders, coaching, or account lookups', async t => {
  const { db, messages, calls, sends, deliver } = sandbox(t);
  assert.equal(await sendReminder(db, owner, phone, undefined, deliver), false);
  await handleInbound(db, command('How did I do?', 50), deliver, async () => 'unexpected');
  assert.deepEqual(sends, []);
  assert.deepEqual(messages, []);
  assert.ok(!calls.some(c => /sessions|recordings|user/.test(c)));
});

test('verified coaching is single-use, logs safely, skips verification content and caps at three replies', async t => {
  const { db, messages, calls, sends, deliver, verified } = sandbox(t);
  verified();
  const inputs: string[] = [];
  const ask = (id: number, text = 'private question ' + id) =>
    handleInbound(db, command(text, id), deliver, async body => { inputs.push(body); return 'Try one example.'; });
  await ask(60, 'please ' + makeChallenge(fixture).text);
  await Promise.all([ask(61), ask(61)]);
  for (const id of [62, 63, 64]) await ask(id);
  assert.deepEqual(inputs, ['private question 61', 'private question 62', 'private question 63']);
  assert.equal(sends.length, 3);
  assert.equal(messages.filter(m => m.trigger === 'ai_reply' && m.status === 'sent').length, 3);
  assert.ok(messages.every(m => !/private question|VERIFY/.test(m.message)));
  assert.ok(!calls.some(c => /sessions|recordings/.test(c)));
});

test('a STOP mid-generation cancels delivery', async t => {
  const { db, sends, deliver, verified } = sandbox(t);
  verified();
  await handleInbound(db, command('question', 70), deliver, async () => {
    await hook(command('STOP', 71));
    return 'try this';
  });
  assert.equal(sends.length, 0);
});

test('local calendar handles midnight, both DST transitions, invalid zones and weekly reminder cap', () => {
  const local = (iso: string, zone = 'America/New_York') => smsCalendar(zone, new Date(iso))!;
  const spring = local('2026-03-09T03:59:59Z');
  assert.equal(spring.dayKey, '2026-03-08');
  assert.ok(spring.isToday('2026-03-08T05:00:00Z'));
  assert.ok(!spring.isToday('2026-03-08T04:59:59Z'));
  const fall = local('2026-11-02T04:59:59Z');
  assert.ok(fall.isToday('2026-11-01T04:00:00Z'));
  assert.ok(!fall.isToday('2026-11-01T03:59:59Z'));
  assert.equal(local('2026-06-01T04:30:00Z', 'Pacific/Honolulu').monday, false);
  assert.equal(local('2026-06-01T04:30:00Z', 'America/New_York').monday, true);
  assert.equal(smsCalendar('bad-zone', new Date()), null);
  assert.equal(local('2026-06-01T12:59:59Z').inWindow, false);
  const morning = local('2026-06-01T13:00:00Z');
  assert.equal(morning.inWindow, true);
  assert.equal(local('2026-06-02T00:00:00Z').inWindow, false);
  const yesterday = { trigger: 'weekly_recap', sent_at: '2026-06-01T02:00:00Z' };
  assert.ok(smsSlot(owner, false, morning, [yesterday]));
  assert.equal(smsSlot(owner, false, morning, [yesterday, yesterday, yesterday]), null);
  assert.equal(smsSlot(owner, false, morning, [{ ...yesterday, sent_at: '2026-06-01T04:00:00Z' }]), null);
});

test('manual and scheduled reminders share one durable slot under concurrency', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-11T17:00:00Z') });
  const { db, sends, messages, verified, deliver } = sandbox(t);
  verified();
  const reminder = (manual: boolean) => sendReminder(db, owner, phone, manual ? 'inactivity_nudge' : undefined, deliver);
  const results = await Promise.all([reminder(true), reminder(false)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await reminder(false), false);
  assert.equal(sends.length, 1);
  assert.match(sends[0], /app\.pitcht\.us/);
  assert.doesNotMatch(sends[0], /pitcht\.com|2020/);
  assert.equal(messages.filter(m => m.status === 'sent').length, 1);
});

for (const failure of ['GET sms_messages', 'POST sms_messages', 'PATCH sms_messages', 'provider']) {
  test('no false success or duplicate send after ' + failure + ' error', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-11T17:00:00Z') });
    const { db, failures, verified, deliver, sends } = sandbox(t);
    verified();
    failures.add(failure);
    const attempt = () => sendReminder(db, owner, phone, undefined, async (to, body) => {
      const result = await deliver(to, body);
      return failure === 'provider' ? { ...result, status: 'failed' } : result;
    });
    await assert.rejects(attempt);
    if (failure.startsWith('GET') || failure.startsWith('POST')) {
      assert.equal(sends.length, 0);
    } else {
      failures.clear();
      assert.equal(await attempt(), false);
      assert.equal(sends.length, 1);
    }
  });
}
