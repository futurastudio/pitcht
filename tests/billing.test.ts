import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import Stripe from 'stripe';
import { POST as webhook } from '../src/app/api/webhooks/stripe/route';
import { billingConfig, withBillingUser, type Billing } from '../src/services/billingServer';
import { createCheckout, createPortal } from '../src/services/billingCheckout';
import { invoiceSubscription, syncEvent, verifyCheckout } from '../src/services/billingSync';

const user = { id: 'user-1', email: 'payer@example.test', email_confirmed_at: '2026-08-14T00:00:00Z' };
const monthly = 'price_month', annual = 'price_year';
const customer = { id: 'cus_1', livemode: false, metadata: {} };
const owner = { userId: user.id };
const checkout = {
  id: 'cs_test_one', mode: 'subscription', status: 'complete', payment_status: 'paid',
  client_reference_id: user.id, customer: customer.id, subscription: 'sub_1', livemode: false,
};
const binding = {
  user_id: user.id, stripe_customer_id: customer.id, stripe_subscription_id: 'sub_1',
  stripe_price_id: monthly, status: 'active', cancel_at_period_end: false, canceled_at: null, current_period_start: '2026-09-01T00:00:00Z',
  current_period_end: '2026-10-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z',
};
const event = (type: string, object: object) => ({ type, livemode: false, data: { object } }) as Stripe.Event;
const renewal = event('invoice.payment_succeeded', {
  parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1' } }, customer: customer.id,
});
type Row = Record<string, unknown>;

// Use the actual Supabase query builder with in-memory transport. No credentials,
// network requests, customer data, Stripe mutations or real database needed.
function fixture(rows: Row[] = [{ ...binding }]) {
  const writes: { method: string; query: URLSearchParams; data: Row }[] = [];
  const rest: typeof fetch = async (url, options) => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname === '/auth/v1/user') return Response.json(user);
    assert.equal(pathname, '/rest/v1/subscriptions');
    const matches = rows.filter(row => [...searchParams].every(([column, predicate]) => {
      if (['select', 'order', 'limit'].includes(column)) return true;
      if (predicate.startsWith('in.')) return predicate.slice(4, -1).split(',').includes(String(row[column]));
      if (predicate.startsWith('neq.')) return predicate.slice(4) !== row[column];
      if (predicate === 'is.null') return row[column] === null;
      if (predicate.startsWith('eq.')) return predicate.slice(3) === String(row[column]);
      throw new Error('Unexpected filter ' + column);
    }));
    const method = options?.method || 'GET';
    if (method === 'GET') return Response.json(matches);
    const data = JSON.parse(String(options?.body));
    writes.push({ method, query: searchParams, data });
    if (method === 'POST') rows.push(data);
    else {
      if (matches.length !== 1) return Response.json({ message: 'conflict' }, { status: 406 });
      Object.assign(matches[0], data);
    }
    return Response.json({ stripe_subscription_id: binding.stripe_subscription_id });
  };
  const sub = {
    id: 'sub_1', status: 'active', metadata: { ...owner }, customer: { ...customer },
    livemode: false, cancel_at_period_end: false, canceled_at: null as number | null,
    items: { data: [{ price: { id: monthly }, quantity: 1, current_period_start: 1793491200, current_period_end: 1796083200 }] },
  };
  const sessions = [{ ...checkout }] as Row[];
  const attempts: { input: Row; key: string }[] = [];
  const subscriptions: Row[] = [];
  const stripe = {
    subscriptions: { retrieve: async () => sub, list: async () => ({ data: subscriptions }) },
    checkout: { sessions: {
      retrieve: async () => sessions[0],
      list: async ({ status }: { status?: string }) => ({ data: sessions.filter(s => !status || status === s.status) }),
      create: async (input: Row, opts: { idempotencyKey: string }) => {
        attempts.push({ input, key: opts.idempotencyKey });
        return { ...checkout, url: 'https://checkout.example.test' };
      },
    } },
    customers: { list: async () => ({ data: [] }), create: async () => ({ ...customer, metadata: owner }) },
    billingPortal: { sessions: { create: async ({ customer }: { customer: string }) => ({ url: 'https://portal.example.test/' + customer }) } },
  };
  const billing: Billing = {
    admin: createClient('https://supabase.example.test', 'dummy', { global: { fetch: rest }, auth: { persistSession: false } }),
    stripe: stripe as unknown as Stripe, live: false, prices: [monthly, annual], origin: 'https://example.test',
  };
  return { billing, rows, writes, sub, sessions, attempts, subscriptions, stripe };
}

test('matches nested and legacy invoice subscriptions and rejects ambiguous IDs', () => {
  assert.equal(invoiceSubscription({ subscription: { id: 'legacy' } }), 'legacy');
  assert.equal(invoiceSubscription({ parent: { subscription_details: { subscription: { id: 'current' } } } }), 'current');
  assert.equal(invoiceSubscription({ parent: null }), undefined);
  assert.throws(() => invoiceSubscription({ subscription: 'a', parent: { subscription_details: { subscription: 'b' } } }));
});

test('a renewal refreshes both period bounds, scopes the update and deduplicates replay', async () => {
  const x = fixture();
  await syncEvent(x.billing, renewal);
  assert.equal(x.rows[0].current_period_start, '2026-11-01T00:00:00.000Z');
  assert.equal(x.rows[0].current_period_end, '2026-12-01T00:00:00.000Z');
  await syncEvent(x.billing, renewal);
  assert.equal(x.writes.length, 1);
  const { query, data } = x.writes[0];
  for (const column of ['stripe_subscription_id', 'user_id', 'stripe_customer_id', 'updated_at'] as const) {
    assert.equal(query.get(column), 'eq.' + binding[column]);
  }
  assert.equal(data.user_id, undefined);
});

test('cancellation by subscription ID preserves a later subscription and ignores an old paid event', async () => {
  const x = fixture([{ ...binding }, { ...binding, stripe_subscription_id: 'sub_new' }]);
  x.sub.status = 'canceled';
  x.sub.canceled_at = 1793491200;
  await syncEvent(x.billing, event('customer.subscription.deleted', { id: x.sub.id, customer: customer.id }));
  await syncEvent(x.billing, renewal);
  assert.equal(x.rows[0].status, 'canceled');
  assert.equal(x.rows[1].status, 'active');
  assert.equal(x.writes.length, 1);
});

test('failed payment and recovery read current Stripe status, not the delivery order', async () => {
  const x = fixture();
  const failure = event('invoice.payment_failed', { subscription: x.sub.id, customer: customer.id });
  x.sub.status = 'past_due';
  await syncEvent(x.billing, failure);
  assert.equal(x.rows[0].status, 'past_due');
  x.sub.status = 'active';
  await syncEvent(x.billing, failure);
  assert.equal(x.rows[0].status, 'active');
});

test('an intervening write fails reconciliation so Stripe can retry without clobbering a newer row', async () => {
  const x = fixture();
  x.stripe.subscriptions.retrieve = async () => {
    x.rows[0].updated_at = '2026-11-20T00:00:00Z';
    x.rows[0].status = 'canceled';
    return x.sub;
  };
  await assert.rejects(syncEvent(x.billing, renewal), /not confirmed/);
  assert.equal(x.rows[0].status, 'canceled');
});

test('first paid Checkout binds customer and owner once across verify, async and invoice events', async () => {
  const x = fixture([]);
  await syncEvent(x.billing, renewal);
  await syncEvent(x.billing, event('checkout.session.async_payment_succeeded', checkout));
  assert.deepEqual(await verifyCheckout(x.billing, user, { sessionId: checkout.id }), { success: true });
  assert.equal(x.writes.length, 1);
  assert.equal(x.writes[0].method, 'POST');
  assert.equal(x.rows[0].user_id, user.id);
  assert.equal(x.rows[0].stripe_customer_id, customer.id);
});

test('unpaid Checkout, foreign caller, mismatched customer or metadata cannot provision access', async () => {
  for (const patch of [{ payment_status: 'unpaid' }, { status: 'open' }, { customer: 'cus_other' }, { client_reference_id: 'other' }, { livemode: true }]) {
    const x = fixture([]);
    Object.assign(x.sessions[0], patch);
    await assert.rejects(verifyCheckout(x.billing, user, { sessionId: checkout.id }));
    assert.equal(x.writes.length, 0);
  }
  const x = fixture([]);
  await syncEvent(x.billing, event('checkout.session.completed', { ...checkout, payment_status: 'unpaid' }));
  await assert.rejects(verifyCheckout(x.billing, { id: 'other' }, { sessionId: checkout.id }));
  x.sub.metadata.userId = 'other';
  await assert.rejects(verifyCheckout(x.billing, user, { sessionId: checkout.id }));
  assert.equal(x.writes.length, 0);
});

test('rejects mismatched modes, owners, customers, duplicate grants and unknown prices', async () => {
  for (const rows of [[{ ...binding, user_id: 'other' }], [{ ...binding, stripe_customer_id: 'other' }],
    [{ ...binding, user_id: 'other', stripe_subscription_id: 'other' }], [{ ...binding, stripe_subscription_id: 'internal' }]]) {
    const x = fixture(rows);
    await assert.rejects(syncEvent(x.billing, renewal));
    assert.equal(x.writes.length, 0);
  }
  const x = fixture();
  await assert.rejects(syncEvent(x.billing, { ...renewal, livemode: true }));
  x.sub.items.data[0].price.id = 'price_foreign';
  await assert.rejects(syncEvent(x.billing, renewal));
  await assert.rejects(createCheckout(x.billing, user, { priceId: 'price_foreign' }));
  assert.equal(x.writes.length, 0);
});

test('checkout protects prior grants, reuses open sessions and blocks unpaid subscriptions', async () => {
  const existing = fixture();
  await assert.rejects(createCheckout(existing.billing, user, { priceId: monthly }));
  assert.equal(existing.rows[0].current_period_end, '2026-12-01T00:00:00.000Z');
  const x = fixture([]);
  x.sessions.splice(0);
  const buy = () => createCheckout(x.billing, user, { priceId: monthly, returnOrigin: 'https://wrong.example' });
  await Promise.all([buy(), buy()]);
  assert.equal(x.attempts[0].key, x.attempts[1].key);
  assert.equal(x.attempts[0].input.success_url, 'https://example.test/success?session_id={CHECKOUT_SESSION_ID}');
  assert.equal(x.attempts[0].input.client_reference_id, user.id);
  x.sessions.push({
    ...checkout, status: 'open', payment_status: 'unpaid', metadata: { flow: 'pitcht-pro' },
    line_items: { data: [{ quantity: 1, price: { id: monthly } }] }, url: 'https://existing.example.test',
  });
  assert.deepEqual(await buy(), { url: 'https://existing.example.test' });
  x.subscriptions.push({ status: 'unpaid' });
  await assert.rejects(buy());
  assert.equal(x.attempts.length, 2);
});

test('portal requires the canonical customer and owner even after local status says active', async () => {
  const x = fixture();
  assert.deepEqual(await createPortal(x.billing, user), { url: 'https://portal.example.test/cus_1' });
  x.sub.metadata.userId = 'other';
  await assert.rejects(createPortal(x.billing, user));
  x.sub.metadata.userId = user.id;
  Object.assign(x.sub.customer, { deleted: true });
  await assert.rejects(createPortal(x.billing, user));
});

test('billing routes reject missing credentials and caller ID mismatches before the action', async () => {
  const x = fixture();
  const action = async () => ({ okay: true });
  const check = (userId: string, auth = '') => withBillingUser(new Request('https://example.test', {
    method: 'POST', headers: { authorization: auth }, body: JSON.stringify({ userId }),
  }), action, () => x.billing);
  assert.equal((await check(user.id)).status, 401);
  assert.equal((await check('other', 'Bearer dummy')).status, 403);
  assert.equal((await check(user.id, 'Bearer dummy')).status, 200);
});

const testConfig: NodeJS.ProcessEnv = {
  NODE_ENV: 'test', VERCEL_ENV: 'preview', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_SERVICE_ROLE_KEY: 'dummy', STRIPE_SECRET_KEY: ['sk', 'test', 'dummy'].join('_'),
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: ['pk', 'test', 'dummy'].join('_'),
  NEXT_PUBLIC_STRIPE_PRICE_MONTHLY: monthly, NEXT_PUBLIC_STRIPE_PRICE_ANNUAL: annual,
  STRIPE_WEBHOOK_SECRET: 'synthetic-webhook-secret',
};

test('billing config rejects mixed modes and sandbox writes against an undesignated hosted project', () => {
  assert.equal(billingConfig(testConfig).live, false);
  const temporary = { ...testConfig, STRIPE_SECRET_KEY: ['rkcs', 'test', 'dummy'].join('_') };
  assert.equal(billingConfig(temporary).live, false);
  assert.throws(() => billingConfig({ ...temporary, VERCEL_ENV: 'production' }));
  assert.throws(() => billingConfig({ ...temporary, STRIPE_SECRET_KEY: ['rkcs', 'live', 'dummy'].join('_') }));
  const live = { ...testConfig, VERCEL_ENV: 'production', STRIPE_SECRET_KEY: ['rk', 'live', 'dummy'].join('_'),
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: ['pk', 'live', 'dummy'].join('_') };
  assert.equal(billingConfig(live).live, true);
  assert.throws(() => billingConfig({ ...live, VERCEL_ENV: 'preview' }));
  assert.throws(() => billingConfig({ ...live, VERCEL_ENV: undefined }));
  assert.throws(() => billingConfig({ ...testConfig, VERCEL_ENV: 'production' }));
  assert.throws(() => billingConfig({ ...testConfig, NEXT_PUBLIC_SUPABASE_URL: 'https://hosted.example.test' }));
  assert.throws(() => billingConfig({ ...testConfig, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: ['pk', 'live', 'dummy'].join('_') }));
});

test('webhook verifies the raw payload signature before dispatching', async () => {
  const before = process.env;
  try {
    process.env = { ...testConfig };
    const stripe = new Stripe(testConfig.STRIPE_SECRET_KEY!);
    const payload = JSON.stringify(event('unrelated.event', {}));
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: testConfig.STRIPE_WEBHOOK_SECRET! });
    const invoke = (body: string) => webhook(new Request('https://example.test', { method: 'POST', headers: { 'stripe-signature': signature }, body }));
    assert.equal((await invoke(payload + ' ')).status, 400);
    assert.equal((await invoke(payload)).status, 200);
  } finally {
    process.env = before;
  }
})
test('a returning canceled subscriber can resubscribe despite an old active row', async () => {
  const x = fixture();
  x.sub.status = 'canceled';
  x.sub.canceled_at = 1793491200;
  x.subscriptions.push({ status: 'canceled' });
  await createCheckout(x.billing, user, { priceId: annual });
  assert.equal(x.rows[0].status, 'canceled');
  assert.equal(x.attempts[0].input.customer, customer.id);
  assert.deepEqual(x.attempts[0].input.line_items, [{ price: annual, quantity: 1 }]);
});

test('reviewing a stale account in the portal synchronizes the exact row without touching Stripe billing', async () => {
  const x = fixture();
  x.sub.status = 'canceled';
  x.sub.canceled_at = 1793491200;
  await createPortal(x.billing, user);
  assert.equal(x.rows[0].status, 'canceled');
  assert.equal(x.attempts.length, 0);
});

test('internal grants and conflicting customer IDs fail closed before a new checkout', async () => {
  const internal = fixture([{ ...binding, stripe_subscription_id: 'internal' }]);
  await assert.rejects(createCheckout(internal.billing, user, { priceId: monthly }));
  assert.equal(internal.writes.length, 0);
  assert.equal(internal.attempts.length, 0);
  const conflict = fixture([]);
  Object.assign(conflict.stripe.customers, { list: async () => ({ data: [customer] }) });
  await assert.rejects(createCheckout(conflict.billing, user, { priceId: monthly }));
  assert.equal(conflict.attempts.length, 0);
});

test('switching plans replaces only a verified open Checkout session', async () => {
  const x = fixture([]);
  Object.assign(x.sessions[0], {
    status: 'open', payment_status: 'unpaid', metadata: { flow: 'pitcht-pro' },
    line_items: { data: [{ quantity: 1, price: { id: monthly } }] },
  });
  let expired = '';
  Object.assign(x.stripe.checkout.sessions, { expire: async (id: string) => { expired = id; } });
  await createCheckout(x.billing, user, { priceId: annual });
  assert.equal(expired, checkout.id);
  assert.equal(x.attempts.length, 1);
  expired = '';
  x.sessions[0].client_reference_id = 'other';
  await assert.rejects(createCheckout(x.billing, user, { priceId: annual }));
  assert.equal(expired, '');
});
test('payment pending at checkout does not provision early even if a subscription event arrives first', async () => {
  const x = fixture([]);
  x.sessions[0].payment_status = 'unpaid';
  await assert.rejects(syncEvent(x.billing, event('customer.subscription.created', x.sub)));
  assert.equal(x.writes.length, 0);
  await syncEvent(x.billing, event('checkout.session.async_payment_succeeded', checkout));
  assert.equal(x.writes.length, 1);
});

test('multiple pending sessions block a new purchase even when the latest session is closed', async () => {
  const x = fixture([]);
  x.sessions.push({ status: 'open' }, { status: 'open' });
  await assert.rejects(createCheckout(x.billing, user, { priceId: monthly }), /payment in progress/);
  assert.equal(x.attempts.length, 0);
});

test('period-end cancellation and resumption preserve paid access with unchanged dates', async () => {
  const x = fixture();
  await syncEvent(x.billing, renewal);
  x.sub.cancel_at_period_end = true;
  x.sub.canceled_at = 1793491200;
  const update = event('customer.subscription.updated', x.sub);
  await syncEvent(x.billing, update);
  assert.equal(x.rows[0].status, 'active');
  assert.equal(x.rows[0].cancel_at_period_end, true);
  assert.equal(x.rows[0].canceled_at, '2026-11-01T00:00:00.000Z');
  assert.equal(x.writes[1].query.get('cancel_at_period_end'), 'eq.false');
  assert.equal(x.writes[1].query.get('canceled_at'), 'is.null');
  await syncEvent(x.billing, update);
  assert.equal(x.writes.length, 2);
  x.sub.cancel_at_period_end = false;
  x.sub.canceled_at = null;
  await syncEvent(x.billing, update);
  assert.equal(x.rows[0].cancel_at_period_end, false);
  assert.equal(x.rows[0].canceled_at, null);
});
