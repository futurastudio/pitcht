import { verifiedAccount } from '@/services/practiceServer';

// The caller supplies no address, template or account ID. Supabase verifies the
// bearer token and supplies the email, signup time and original provider.
async function deliver(key: string, id: string, payload: object) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      'Idempotency-Key': id,
    },
    signal: AbortSignal.timeout(7000),
    redirect: 'error',
    body: JSON.stringify(payload),
  });
  if (!response.ok || !(await response.json())?.id) throw new Error('Email not accepted');
}

const unavailable = () => Response.json({ error: 'Signup notifications are unavailable.' }, { status: 503 });

export async function POST(request: Request) {
  try {
    const account = await verifiedAccount(request);
    if (!account) return Response.json({ error: 'Please verify your account.' }, { status: 401 });
    const { user } = account;
    const email = user.email!;
    const age = Date.now() - Date.parse(user.created_at);
    const provider = user.app_metadata?.provider ?? '';
    // Password accounts can be auto-confirmed in Supabase. A timestamp
    // alone does not prove that the address received a confirmation link.
    const confirmed = provider === 'google'
      ? user.identities?.some(identity => identity.provider === 'google'
        && identity.identity_data?.email_verified === true && identity.identity_data.email === email)
      : provider === 'email' && !!user.confirmation_sent_at &&
        Date.parse(user.confirmation_sent_at) <= Date.parse(user.email_confirmed_at!);
    // Keep the eligibility window well within the provider's 24h replay window.
    if (!Number.isFinite(age) || age < -60_000 || age > 3600_000 ||
        !confirmed || user.app_metadata?.pitcht_audit_run ||
        /[\r\n,;<>\s]/.test(email) || /(?:\.test|\.invalid|@example\.(?:com|net|org))$/i.test(email) ||
        process.env.VERCEL_ENV !== 'production') {
      return new Response(null, { status: 204 });
    }

    const key = process.env.RESEND_API_KEY?.trim();
    if (!key) {
      console.error('[notify-signup] Email configuration unavailable');
      return unavailable();
    }
    // Each payload is deterministic. A retry after partial acceptance reuses
    // both IDs, without changing timestamps or sending either message twice.
    const results = await Promise.allSettled([
      deliver(key, 'signup-admin/' + user.id, {
        from: 'Pitcht Alerts <alerts@pitcht.us>',
        to: 'contact@pitcht.us',
        subject: 'New Pitcht signup',
        text: [email, provider, user.created_at].join('\n'),
      }),
      deliver(key, 'signup-welcome/' + user.id, {
        from: 'Jose from Pitcht <contact@pitcht.us>',
        to: email,
        subject: 'Welcome to Pitcht',
        text: [
          'Your account includes three free practice sessions. No credit card is required.',
          'Choose a role and record a practice answer. Pitcht saves video and audio to your account and uses AI services for transcription and coaching. You can review saved answers in History.',
          'Start practicing at https://app.pitcht.us',
          'Reply to this email if you need help.',
          'Jose from Pitcht',
        ].join('\n\n'),
      }),
    ]);
    if (results.some(result => result.status === 'rejected')) {
      console.error('[notify-signup] Delivery failed', results.map(result => result.status));
      return unavailable();
    }
    return Response.json({ accepted: true });
  } catch {
    console.error('[notify-signup] Verification unavailable');
    return unavailable();
  }
}
