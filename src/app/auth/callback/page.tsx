'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { bindDraftToLogin, rememberDraft } from '@/utils/practiceDraft';
import { authReturn, supabase } from '@/services/supabase';
import { trackEvent, AnalyticsEvents } from '@/utils/analytics';

export default function AuthCallbackPage() {
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    async function finish() {
      const result = await authReturn;
      if (result?.intent !== 'google') throw new Error();
      const { data: { session } } = await supabase.auth.getSession();
      if (disposed) return;
      if (!session || session.user.id !== result.owner) throw new Error();
      bindDraftToLogin(result.owner);
      if (Date.now() - Date.parse(session.user.created_at) < 300_000) {
        trackEvent(AnalyticsEvents.SIGNUP_COMPLETED, { method: 'google' });
      }
      router.replace(new URLSearchParams(location.search).get('next') === '/pricing' ? '/pricing' : '/');
    }
    void finish().catch(() => {
      if (disposed) return;
      rememberDraft();
      window.history.replaceState(window.history.state, '', '/auth/callback');
      setFailed(true);
    });
    return () => { disposed = true; };
  }, [router]);

  return <main className="grid min-h-dvh place-items-center bg-[#070a12] p-6 text-white">
    {failed ? <section role="alert" className="max-w-sm space-y-5 rounded-3xl border border-white/15 bg-white/5 p-7">
      <h1 className="text-2xl font-semibold">Google sign-in didn’t finish</h1>
      <p className="text-white/75">Try signing in again or use your email. No practice session was started.</p>
      <Link href="/?login=true" replace className="inline-block rounded-full bg-white px-5 py-3 font-semibold text-black">Return to sign in</Link>
    </section> : <p role="status">Finishing Google sign-in…</p>}
  </main>;
}
