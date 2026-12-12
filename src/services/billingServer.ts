// Server-only. Keep construction lazy so builds and unrelated endpoints never need credentials.
import Stripe from 'stripe';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';

export type Billing = {
  stripe: Stripe;
  admin: SupabaseClient;
  live: boolean;
  prices: string[];
  origin: string;
};

export class BillingError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function requireBinding(condition: unknown): asserts condition {
  if (!condition) throw new BillingError(403, 'Unable to confirm billing ownership. Please contact support.');
}

// Never mix real funds with a preview build, or sandbox subscriptions with production access.
// A hosted sandbox needs a separate, explicitly designated Supabase project.
export function billingConfig(env: NodeJS.ProcessEnv) {
  const key = env.STRIPE_SECRET_KEY?.trim();
  const supabase = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const mode = key?.startsWith('rkcs_test_') ? 'test' : key?.match(/^[rs]k_(live|test)_/)?.[1];
  const live = mode === 'live';
  const prices = [env.NEXT_PUBLIC_STRIPE_PRICE_MONTHLY, env.NEXT_PUBLIC_STRIPE_PRICE_ANNUAL]
    .map(value => value?.trim() || '');
  const publishable = env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim();
  if (!key || !mode || !supabase || !serviceKey || prices.some(p => !/^price_[A-Za-z0-9]+$/.test(p))
    || prices[0] === prices[1] || (publishable && !publishable.startsWith('pk_' + mode + '_'))
    || live !== (env.VERCEL_ENV === 'production')) {
    throw new Error('Invalid billing configuration');
  }
  if (!live && !['localhost', '127.0.0.1'].includes(new URL(supabase).hostname)
    && supabase !== env.STRIPE_SANDBOX_SUPABASE_URL?.trim()) {
    throw new Error('Sandbox database must be isolated');
  }
  const origin = live ? 'https://app.pitcht.us' : new URL(env.NEXT_PUBLIC_URL || 'http://localhost:3000').origin;
  return { live, prices, origin, key, supabase, serviceKey };
}

export function getBilling(): Billing {
  const { key, supabase, serviceKey, ...settings } = billingConfig(process.env);
  return {
    ...settings,
    stripe: new Stripe(key, { maxNetworkRetries: 1, timeout: 5000 }),
    admin: createClient(supabase, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    }),
  };
}

export async function withBillingUser(
  request: Request,
  action: (billing: Billing, user: User, input: Record<string, unknown>) => Promise<object>,
  create = getBilling,
) {
  try {
    const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) throw new BillingError(401, 'Sign in to manage billing.');
    const input = await request.json().catch(() => null);
    if (!input || typeof input.userId !== 'string') throw new BillingError(400, 'Missing user ID.');
    const billing = create();
    const { data: { user }, error } = await billing.admin.auth.getUser(token);
    if (error || !user || user.is_anonymous || !user.email || !user.email_confirmed_at) {
      throw new BillingError(401, 'Please sign in with a verified email address.');
    }
    requireBinding(user.id === input.userId);
    return Response.json(await action(billing, user, input), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof BillingError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error('[billing] Request failed', error instanceof Stripe.errors.StripeError ? error.type : 'internal');
    return Response.json({ error: 'Billing is temporarily unavailable. Please try again.' }, { status: 503 });
  }
}
