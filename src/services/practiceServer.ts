import { createClient } from '@supabase/supabase-js';
import { TRIAL_SESSION_LIMIT } from '@/utils/practiceLimits';

export async function verifiedAccount(request: Request) {
  const token = request.headers.get('authorization')?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!token) return null;

  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
  );
  const { data: { user }, error } = await db.auth.getUser(token);
  if (error || !user || user.is_anonymous || !user.email || !user.email_confirmed_at) return null;
  return { user, db };
}

// Admission only. A student may finish and review an already admitted last session.
export async function canStartPractice({ user, db }: NonNullable<Awaited<ReturnType<typeof verifiedAccount>>>) {
  const plan = await db.from('subscriptions').select('status')
    .eq('user_id', user.id).in('status', ['active', 'trialing']).limit(1);
  if (plan.error || !plan.data) return null;
  if (plan.data.length > 0) return true;

  const usage = await db.from('sessions').select('id', { head: true, count: 'exact' })
    .eq('user_id', user.id).eq('status', 'completed');
  if (usage.error || usage.count === null) return null;
  return usage.count < TRIAL_SESSION_LIMIT;
}
