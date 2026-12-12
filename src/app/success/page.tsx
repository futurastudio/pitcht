'use client';

import { apiFetch } from '@/utils/api';
import React, { useEffect, useEffectEvent, useState, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/services/supabase';
import Header from '@/components/Header';

function SuccessContent() {
  const sessionId = useSearchParams().get('session_id');
  const { user, loading } = useAuth();

  if (loading) return <div role="status" className="p-8 text-white">Checking your account…</div>;
  if (!user) {
    return (
      <main className="min-h-screen text-white p-8 relative">
        <div className="absolute inset-0 bg-black/40 backdrop-blur-sm -z-10" />
        <div className="absolute inset-0 bg-[url('/grid.svg')] opacity-10 -z-10" />
        <div className="max-w-2xl mx-auto text-center pt-20">
          <p className="text-white/60">Please log in to view this page.</p>
          <Link href="/" className="text-white/80 hover:text-white underline">
            Go to Home
          </Link>
        </div>
      </main>
    );
  }

  // Never reuse a confirmation across checkouts or signed-in users.
  return <CheckoutResult key={user.id + '/' + sessionId} userId={user.id} sessionId={sessionId} />;
}

function CheckoutResult({ userId, sessionId }: { userId: string; sessionId: string | null }) {
  const { subscriptionStatus, refreshSubscriptionStatus } = useAuth();
  const [verification, setVerification] = useState<'checking' | 'verified' | 'failed'>(
    sessionId ? 'checking' : 'failed'
  );
  const [pollExpired, setPollExpired] = useState(false);
  const refresh = useEffectEvent(() => refreshSubscriptionStatus());
  const active = verification === 'verified' && (subscriptionStatus.isPremium || subscriptionStatus.isTrialing);
  const needsHelp = !active && (verification === 'failed' || pollExpired);

  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;

    const attempt = async (remaining: number) => {
      try {
        const { data: { session }, error } = await supabase.auth.getSession();
        if (controller.signal.aborted) return;
        if (error || !session || session.user.id !== userId) {
          setVerification('failed');
          return;
        }
        const response = await apiFetch('/api/verify-subscription', {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ sessionId, userId }),
        });
        if (response.ok && (await response.json())?.success === true) {
          if (!controller.signal.aborted) setVerification('verified');
          return;
        }
      } catch {
        // Do not send checkout identifiers or provider error details to telemetry.
      }
      if (controller.signal.aborted) return;
      if (remaining > 1) retry = setTimeout(() => void attempt(remaining - 1), 3000);
      else setVerification('failed');
    };

    void attempt(6);
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [sessionId, userId]);

  useEffect(() => {
    if (verification !== 'verified' || active || pollExpired) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (remaining: number) => {
      await refresh().catch(() => undefined);
      if (cancelled) return;
      timer = setTimeout(() => {
        if (remaining > 1) void poll(remaining - 1);
        else setPollExpired(true);
      }, 2000);
    };
    void poll(8);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [verification, active, pollExpired]);

  return (
    <main className="min-h-screen text-white p-8 pb-24 relative overflow-hidden flex flex-col items-center justify-center">
      {/* Same background treatment as home page */}
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm -z-10" />
      <div className="absolute inset-0 bg-[url('/grid.svg')] opacity-10 -z-10" />

      {active && <Confetti />}
      <Header />

      <div className="max-w-2xl w-full relative z-10 mt-8">
        <div className="bg-white/10 backdrop-blur-xl border border-white/20 rounded-3xl p-10 text-center shadow-2xl">
          <h1 aria-live="polite" className="text-4xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-white via-white/90 to-white/60 mb-3">
            {active ? 'Welcome to Pitcht Pro!' : needsHelp ? 'We couldn’t confirm your access' : 'Checking your subscription'}
          </h1>

          {!active && !needsHelp && (
            <p role="status" className="text-white/70 text-lg mb-6">
              We’re checking your checkout and account. Please keep this page open.
            </p>
          )}
          {needsHelp && (
            <div role="alert" className="bg-white/5 backdrop-blur-lg border border-white/10 rounded-2xl p-5 mb-6 text-left space-y-3">
              <p className="text-white/80 text-sm">
                {sessionId
                  ? 'You can retry verification without another purchase. If you see a charge, contact support before checking out again.'
                  : 'This link is missing checkout details. Check your subscription in Settings or contact support.'}
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                {sessionId && (
                  <button
                    onClick={() => window.location.reload()}
                    className="px-4 py-2 rounded-full text-xs font-semibold text-black bg-white hover:bg-white/90 transition-colors"
                  >
                    Retry verification
                  </button>
                )}
                <Link href="/settings" className="text-white/80 text-sm underline">Check Settings</Link>
                <a
                  href="mailto:contact@pitcht.us?subject=Pitcht%20Pro%20activation%20issue"
                  className="text-white/70 hover:text-white text-xs underline"
                >
                  Email support
                </a>
              </div>
            </div>
          )}

          {active && (
            <>
              {/* Status strip */}
              <div className="bg-white/5 backdrop-blur-lg border border-white/10 rounded-2xl p-5 mb-8">
                <div className="grid grid-cols-3 gap-4 divide-x divide-white/10">
                  <div>
                    <p className="text-white/50 text-xs uppercase tracking-wide mb-1">Status</p>
                    <p className="text-white font-semibold text-sm">
                      {subscriptionStatus.isPremium ? 'Pro active' : 'Trial active'}
                    </p>
                  </div>
                  <div className="pl-4">
                    <p className="text-white/50 text-xs uppercase tracking-wide mb-1">Sessions</p>
                    <p className="text-white font-semibold text-sm">Unlimited</p>
                  </div>
                  <div className="pl-4">
                    <p className="text-white/50 text-xs uppercase tracking-wide mb-1">Billing</p>
                    <Link href="/settings" className="text-white font-semibold text-sm hover:text-white/80 transition-colors">
                      Settings →
                    </Link>
                  </div>
                </div>
              </div>

              {/* What's included */}
              <div className="text-left mb-8">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {[
                    ['Unlimited sessions', 'Practice as much as you need'],
                    ['Full session history', 'Review all past recordings'],
                    ['Progress tracking', 'See improvement over time'],
                    ['AI coaching', 'Tailored to every answer'],
                  ].map(([title, sub]) => (
                    <div key={title} className="flex items-start gap-3 bg-white/5 rounded-2xl p-4">
                      <span className="text-green-400 mt-0.5 flex-shrink-0">✓</span>
                      <div>
                        <p className="text-white font-medium text-sm">{title}</p>
                        <p className="text-white/50 text-xs">{sub}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* CTAs */}
          <div className="space-y-3">
            <Link
              href="/"
              className="block w-full bg-white/10 hover:bg-white/20 active:bg-white/30 backdrop-blur-lg border border-white/20 hover:border-white/40 transition-all duration-200 py-3.5 rounded-full font-semibold text-white"
            >
              {active ? 'Start practicing →' : 'Back to home'}
            </Link>
            <Link
              href="/history"
              className="block w-full bg-white/5 hover:bg-white/10 backdrop-blur-lg border border-white/10 transition-all duration-200 py-3.5 rounded-full font-medium text-white/70 hover:text-white"
            >
              View Session History
            </Link>
          </div>
        </div>

        {/* Footer note */}
        <div className="mt-6 text-center space-y-1">
          <p className="text-white/40 text-sm">
            Questions?{' '}
            <a href="mailto:contact@pitcht.us" className="text-white/60 hover:text-white/80 transition-colors">
              contact@pitcht.us
            </a>
          </p>
        </div>
      </div>
    </main>
  );
}

function Confetti() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 3000);
    return () => clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <div aria-hidden="true" className="fixed inset-0 pointer-events-none z-50 motion-reduce:hidden">
      {Array.from({ length: 50 }, (_, i) => (
        <div
          key={i}
          className="absolute w-2 h-2 rounded-full"
          style={{
            background: i % 2 === 0 ? 'rgba(255,255,255,0.6)' : 'rgba(255,255,255,0.3)',
            left: `${(i * 37) % 100}%`,
            top: '-10%',
            animation: `pitcht-celebrate ${1800 + (i * 73) % 600}ms linear ${(i * 41) % 550}ms forwards`,
          }}
        />
      ))}
      <style jsx global>{`
        @keyframes pitcht-celebrate {
          0% { transform: translateY(0) rotate(0deg); opacity: 1; }
          100% { transform: translateY(110vh) rotate(720deg); opacity: 0; }
        }
      `}</style>
    </div>
  );
}

export default function SuccessPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-gradient-to-br from-gray-900 via-purple-900 to-gray-900 flex items-center justify-center">
        <div className="text-white">Loading...</div>
      </div>
    }>
      <SuccessContent />
    </Suspense>
  );
}
