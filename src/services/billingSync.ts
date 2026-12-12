import type Stripe from 'stripe';
import { BillingError, requireBinding, type Billing } from './billingServer';

type Reference = string | { id: string } | null | undefined;
const idOf = (ref: Reference) => typeof ref === 'string' ? ref : ref?.id;

export function invoiceSubscription(invoice: {
  parent?: { type?: string; subscription_details?: { subscription?: Reference } | null } | null;
  subscription?: Reference;
}) {
  // Stripe Basil moved this field. The delivery version can differ from the SDK version.
  const nested = idOf(invoice.parent?.subscription_details?.subscription);
  const legacy = idOf(invoice.subscription);
  requireBinding(!legacy || !nested || legacy === nested);
  if (invoice.parent?.type === 'subscription_details') requireBinding(nested);
  return nested || legacy;
}

const columns = 'user_id,stripe_customer_id,stripe_subscription_id,stripe_price_id,status,current_period_start,current_period_end,cancel_at_period_end,canceled_at,updated_at';
type Status = 'active' | 'trialing' | 'past_due' | 'canceled';
const entitled = (status: string) => status === 'active' || status === 'trialing';
const statusFor = (status: Stripe.Subscription.Status): Status => {
  if (status === 'active' || status === 'trialing') return status;
  if (status === 'canceled' || status === 'incomplete_expired') return 'canceled';
  // The deployed table has four states. Other nonterminal states never grant Pro.
  return 'past_due';
};

export async function assertCustomerOwner(billing: Billing, customer: string, userId: string) {
  const { data, error } = await billing.admin.from('subscriptions').select('user_id')
    .eq('stripe_customer_id', customer).neq('user_id', userId).limit(1);
  if (error) throw error;
  requireBinding(data?.length === 0);
}

// Metadata is written by our server on subscription creation. Email is never ownership proof.
async function fetchSubscription(billing: Billing, id: string, expectedCustomer?: string, expectedUser?: string) {
  const sub = await billing.stripe.subscriptions.retrieve(id, { expand: ['customer'] });
  const customer = sub.customer;
  const userId = sub.metadata?.userId;
  requireBinding(sub.id === id && sub.livemode === billing.live && userId && typeof customer !== 'string');
  requireBinding(!expectedCustomer || customer.id === expectedCustomer);
  requireBinding(!expectedUser || userId === expectedUser);
  if (customer.deleted) {
    requireBinding(sub.status === 'canceled');
  } else {
    requireBinding(customer.livemode === billing.live && (!customer.metadata?.userId || customer.metadata.userId === userId));
  }
  await assertCustomerOwner(billing, customer.id, userId);
  return { sub, userId, customer };
}

function confirmCheckout(billing: Billing, checkout: Stripe.Checkout.Session, subId: string, customerId: string, userId: string) {
  requireBinding(checkout.livemode === billing.live && checkout.mode === 'subscription'
    && checkout.client_reference_id === userId && idOf(checkout.customer) === customerId
    && idOf(checkout.subscription) === subId);
  if (checkout.status !== 'complete' || !['paid', 'no_payment_required'].includes(checkout.payment_status)) {
    throw new BillingError(409, 'Payment is still pending.');
  }
}

type Source = { customer?: string; userId?: string; checkout?: Stripe.Checkout.Session; existingOnly?: boolean };

// Read the row BEFORE retrieving canonical Stripe state. If another event wins a race,
// the version check fails and Stripe retries against a fresh snapshot. Never upsert owners.
export async function syncSubscription(billing: Billing, id: string, source: Source = {}) {
  const { admin, stripe } = billing;
  const { data: row, error } = await admin.from('subscriptions').select(columns)
    .eq('stripe_subscription_id', id).maybeSingle();
  if (error) throw error;
  if (source.existingOnly) requireBinding(row);
  const { sub, userId, customer } = await fetchSubscription(billing, id, source.customer, source.userId);
  if (row) requireBinding(row.user_id === userId && row.stripe_customer_id === customer.id);
  const status = statusFor(sub.status);
  if (source.checkout) confirmCheckout(billing, source.checkout, id, customer.id, userId);
  const result = { status, userId, customerDeleted: !!customer.deleted, changed: false };
  if (!row && !entitled(status)) return result;

  // A subscription event can beat Checkout's paid event. Require an independently
  // matching paid Checkout before the first grant in either arrival order.
  if (!row && !source.checkout) {
    const sessions = await stripe.checkout.sessions.list({ subscription: id, limit: 1 });
    const checkout = sessions.data[0];
    if (!checkout || checkout.payment_status === 'unpaid') {
      throw new BillingError(409, 'Waiting for paid Checkout.');
    }
    confirmCheckout(billing, checkout, id, customer.id, userId);
  }
  const item = sub.items.data[0];
  requireBinding(item && sub.items.data.length === 1 && !sub.items.has_more);
  const price = item.price.id;
  if (entitled(status)) requireBinding(billing.prices.includes(price) && item.quantity === 1);
  const start = item.current_period_start;
  const end = item.current_period_end;
  requireBinding(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > 0 && end > start);

  // Stripe records a scheduled cancellation when requested. Keep access active
  // until Stripe actually transitions the subscription to canceled.
  const scheduled = sub.cancel_at_period_end === true;
  const canceledAt = sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null;
  if (row && row.status === status && row.stripe_price_id === price
    && row.cancel_at_period_end === scheduled
    && (canceledAt ? Date.parse(row.canceled_at) === Date.parse(canceledAt) : row.canceled_at == null)
    && Date.parse(row.current_period_start) === start * 1000 && Date.parse(row.current_period_end) === end * 1000) {
    return result;
  }
  if (entitled(status) && (!row || !entitled(row.status))) {
    const other = await admin.from('subscriptions').select('stripe_subscription_id')
      .eq('user_id', userId).in('status', ['active', 'trialing']).neq('stripe_subscription_id', id).limit(1);
    if (other.error) throw other.error;
    if (other.data?.length) throw new BillingError(409, 'Review existing subscription before adding another.');
  }
  const values = {
    stripe_price_id: price,
    status,
    current_period_start: new Date(start * 1000).toISOString(),
    current_period_end: new Date(end * 1000).toISOString(),
    cancel_at_period_end: scheduled,
    canceled_at: canceledAt,
    // Never reuse the observed version, even if two requests run in one millisecond.
    updated_at: new Date(Math.max(Date.now(), (Date.parse(row?.updated_at) || 0) + 1)).toISOString(),
  };
  const table = admin.from('subscriptions');
  let write;
  if (row) {
    const update = table.update(values).eq('stripe_subscription_id', id)
      .eq('user_id', userId).eq('stripe_customer_id', customer.id).eq('status', row.status);
    for (const column of ['updated_at', 'cancel_at_period_end', 'canceled_at'] as const) {
      if (row[column] === null) update.is(column, null);
      else update.eq(column, row[column]);
    }
    write = update;
  } else {
    // A concurrent first insert hits the unique subscription index and is safe to retry.
    write = table.insert({ ...values, user_id: userId, stripe_subscription_id: id, stripe_customer_id: customer.id });
  }
  const saved = await write.select('stripe_subscription_id').single();
  if (saved.error || saved.data?.stripe_subscription_id !== id) throw new Error('Billing write not confirmed');
  return { ...result, changed: true };
}

export async function syncCheckout(billing: Billing, checkout: Stripe.Checkout.Session, userId: string) {
  const id = idOf(checkout.subscription);
  const customer = idOf(checkout.customer);
  requireBinding(id && customer && userId);
  confirmCheckout(billing, checkout, id, customer, userId);
  return syncSubscription(billing, id, { customer, userId, checkout });
}

export async function verifyCheckout(billing: Billing, user: { id: string }, input: Record<string, unknown>) {
  const id = input.sessionId;
  if (typeof id !== 'string' || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) {
    throw new BillingError(400, 'Invalid Checkout session.');
  }
  const checkout = await billing.stripe.checkout.sessions.retrieve(id);
  requireBinding(checkout.id === id);
  const result = await syncCheckout(billing, checkout, user.id);
  if (!entitled(result.status)) throw new BillingError(409, 'Subscription is not active.');
  return { success: true };
}

export async function syncEvent(billing: Billing, event: Stripe.Event) {
  requireBinding(event.livemode === billing.live && !event.account);
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object;
      if (session.mode !== 'subscription' || session.payment_status === 'unpaid') return;
      return syncCheckout(billing, session, session.client_reference_id || '');
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed': {
      const sub = event.data.object;
      return syncSubscription(billing, sub.id, { customer: idOf(sub.customer) });
    }
    case 'invoice.paid':
    case 'invoice.payment_failed':
    case 'invoice.payment_succeeded': {
      const invoice = event.data.object;
      const id = invoiceSubscription(invoice);
      if (id) return syncSubscription(billing, id, { customer: idOf(invoice.customer) });
      return;
    }
    case 'charge.refunded':
    case 'charge.dispute.created':
    case 'radar.early_fraud_warning.created':
    case 'checkout.session.async_payment_failed':
      // A refund or dispute alone is not authorization to cancel or refund another invoice.
      console.warn('[billing] Stripe event requires manual review', event.type, event.id);
  }
}
