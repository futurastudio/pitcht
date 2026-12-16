import { billingReceipt } from '@/utils/billingReceipt';
import type Stripe from 'stripe';
import { getBilling } from '@/services/billingServer';
import { syncEvent } from '@/services/billingSync';
import { trackServerEvent, flushPostHog } from '@/utils/posthog-server';

export const maxDuration = 30;

export async function POST(request: Request) {
  const signature = request.headers.get('stripe-signature');
  if (!signature) return Response.json({ error: 'Missing signature' }, { status: 400 });
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) return Response.json({ error: 'Billing unavailable' }, { status: 503 });
  let event: Stripe.Event | undefined;
  try {
    const billing = getBilling();
    const body = await request.text();
    try {
      event = billing.stripe.webhooks.constructEvent(body, signature, secret);
    } catch {
      return Response.json({ error: 'Invalid signature' }, { status: 400 });
    }
    const result = await syncEvent(billing, event);
    console.info('pitcht-billing-v1', JSON.stringify(billingReceipt(event.type, result)));
    if (result?.changed) {
      // Only report durable state transitions. Never send cardholder details or payment URLs.
      const action = result.status === 'canceled' ? 'subscription_cancelled'
        : event.type.startsWith('checkout.') ? 'checkout_completed'
        : event.type === 'invoice.payment_failed' && result.status === 'past_due' ? 'payment_failed'
        : (event.type === 'invoice.paid' || event.type === 'invoice.payment_succeeded') && result.status === 'active' ? 'payment_succeeded'
        : 'subscription_updated';
      trackServerEvent(action, result.userId, { status: result.status, $insert_id: event.id });
      await flushPostHog();
    }
    return Response.json({ received: true });
  } catch {
    // Stripe retries unconfirmed writes. Never echo raw webhook bodies or database errors.
    if (event) console.error('pitcht-billing-v1', JSON.stringify(billingReceipt(event.type, undefined, true)));
    else console.error('[billing] Could not initialize webhook handler');
    return Response.json({ error: 'Reconciliation unavailable' }, { status: 503 });
  }
}
