import { createHash } from 'node:crypto';
import { BillingError, requireBinding, type Billing } from './billingServer';
import { assertCustomerOwner, syncSubscription } from './billingSync';

const conflict = () => new BillingError(409, 'You already have a subscription or payment in progress. Manage billing in Settings.');

async function accountRows({ admin }: Billing, userId: string) {
  const { data, error } = await admin.from('subscriptions')
    .select('stripe_subscription_id,stripe_customer_id,status').eq('user_id', userId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

// Repair a stale row when its owner comes back after a missed webhook. Require an
// existing exact binding. This path cannot mint a grant or adopt an internal row.
async function refreshExisting(billing: Billing, userId: string, row: {
  stripe_customer_id: string; stripe_subscription_id: string;
}) {
  requireBinding(/^sub_[A-Za-z0-9]+$/.test(row.stripe_subscription_id)
    && /^cus_[A-Za-z0-9]+$/.test(row.stripe_customer_id));
  const state = await syncSubscription(billing, row.stripe_subscription_id, {
    userId, customer: row.stripe_customer_id, existingOnly: true,
  });
  requireBinding(!state.customerDeleted);
  return state.status;
}

export async function createPortal(billing: Billing, user: { id: string }) {
  const rows = (await accountRows(billing, user.id)).filter(row => row.status !== 'canceled');
  if (!rows.length) throw new BillingError(404, 'No current subscription found.');
  requireBinding(rows.length === 1);
  const row = rows[0];
  await refreshExisting(billing, user.id, row);
  const portal = await billing.stripe.billingPortal.sessions.create({
    customer: row.stripe_customer_id,
    return_url: billing.origin + '/settings',
  });
  return { url: portal.url };
}

async function checkoutCustomer(billing: Billing, user: { id: string; email?: string }) {
  const { stripe } = billing;
  const rows = await accountRows(billing, user.id);
  if (rows.length) {
    const current = rows.filter(row => row.status !== 'canceled');
    if (current.length > 1) throw conflict();
    const prior = current[0] || rows[0];
    requireBinding(rows.every(row => row.stripe_customer_id === prior.stripe_customer_id));
    if (await refreshExisting(billing, user.id, prior) !== 'canceled') throw conflict();
    return prior.stripe_customer_id;
  }

  // Reuse our own pending customer across abandoned checkouts. Never adopt an email match alone.
  requireBinding(user.email);
  const customers = await stripe.customers.list({ email: user.email, limit: 100 });
  const owned = customers.data.filter(c => c.metadata?.userId === user.id);
  // An unbound legacy customer could still be paying. Fail closed for review.
  requireBinding(customers.data.length === owned.length && owned.length <= 1 && !customers.has_more);
  const customer = owned[0] || await stripe.customers.create({
    email: user.email,
    metadata: { userId: user.id },
  }, { idempotencyKey: 'pitcht-customer-' + user.id });
  requireBinding(customer.livemode === billing.live && customer.metadata.userId === user.id);
  await assertCustomerOwner(billing, customer.id, user.id);
  return customer.id;
}

export async function createCheckout(billing: Billing, user: { id: string; email?: string }, input: Record<string, unknown>) {
  const { stripe, origin } = billing;
  const priceId = input.priceId;
  if (typeof priceId !== 'string' || !billing.prices.includes(priceId)) {
    throw new BillingError(400, 'Please select a monthly or annual plan.');
  }
  const customer = await checkoutCustomer(billing, user);
  const [previous, open] = await Promise.all([
    stripe.checkout.sessions.list({ customer, limit: 1 }),
    stripe.checkout.sessions.list({ customer, status: 'open', limit: 2, expand: ['data.line_items'] }),
  ]);
  const latest = previous.data[0];
  const pending = open.data[0];
  if (open.has_more || open.data.length > 1 || (latest?.status === 'open' && latest.id !== pending?.id)) throw conflict();
  // Check Stripe even if a webhook is missing or delayed. An unpaid or pending
  // subscription must be resolved on its original account before another checkout.
  const subscriptions = await stripe.subscriptions.list({ customer, status: 'all', limit: 100 });
  if (subscriptions.has_more || subscriptions.data.some(s => !['canceled', 'incomplete_expired'].includes(s.status))) {
    throw conflict();
  }
  if (pending) {
    requireBinding(pending.client_reference_id === user.id && pending.mode === 'subscription'
      && pending.livemode === billing.live && pending.customer === customer
      && pending.metadata?.flow === 'pitcht-pro' && pending.payment_status === 'unpaid');
    const items = pending.line_items;
    requireBinding(items && !items.has_more && items.data.length === 1 && items.data[0].quantity === 1);
    if (items.data[0].price?.id === priceId && pending.url) return { url: pending.url };
    // Switching plans invalidates only this user's open, unpurchased session from this flow.
    // If it was just paid, Stripe refuses expiration and this request stops here.
    await stripe.checkout.sessions.expire(pending.id);
  }

  // Simultaneous requests for different plans share a key. Stripe rejects the loser
  // rather than creating a second payable session. Expiry advances the key.
  const attempt = createHash('sha256').update([customer, pending?.id || latest?.id || 'first'].join(':')).digest('hex');
  const session = await stripe.checkout.sessions.create({
    customer,
    client_reference_id: user.id,
    mode: 'subscription',
    line_items: [{ price: priceId, quantity: 1 }],
    metadata: { flow: 'pitcht-pro' },
    subscription_data: { metadata: { userId: user.id } },
    success_url: origin + '/success?session_id={CHECKOUT_SESSION_ID}',
    cancel_url: origin + '/pricing',
    allow_promotion_codes: true,
  }, { idempotencyKey: 'pitcht-checkout-' + attempt });
  requireBinding(session.livemode === billing.live && session.url && session.client_reference_id === user.id);
  return { url: session.url };
}
