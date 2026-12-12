'use client';

import { apiFetch } from '@/utils/api';
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/services/supabase';
import { trackEvent, AnalyticsEvents } from '@/utils/analytics';
import Header from '@/components/Header';
import { toast } from 'sonner';

export default function PricingPage() {
  const router = useRouter();
  const { user, subscriptionStatus, refreshSubscriptionStatus } = useAuth();
  const [isLoading, setIsLoading] = useState<string | null>(null);
  // Default to annual — anchoring users on the better-value price reduces
  // decision friction and lifts annual conversion. Users can toggle to monthly.
  const [billing, setBilling] = useState<'monthly' | 'annual'>('annual');

  const monthlyPriceId = process.env.NEXT_PUBLIC_STRIPE_PRICE_MONTHLY!;
  const annualPriceId = process.env.NEXT_PUBLIC_STRIPE_PRICE_ANNUAL!;
  const selectedPriceId = billing === 'annual' ? annualPriceId : monthlyPriceId;
  const isCheckoutInFlight = isLoading !== null;

  // Refresh subscription on every mount so the page always reflects the real
  // account state — whether the user just paid, just cancelled, or came back
  // to check pricing again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (user) refreshSubscriptionStatus();
  }, []);

  // When the window regains focus (Electron: user returns from system browser
  // after visiting Stripe), clear the stuck loading state and re-check status.
  useEffect(() => {
    const handleFocus = () => {
      if (isLoading) setIsLoading(null);
      if (user) refreshSubscriptionStatus();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') handleFocus();
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, user]);

  const handleSubscribe = async (priceId: string, planName: string) => {
    if (!user) {
      // Stay on pricing — Header reads ?signup=true and opens the modal,
      // so users keep the plan context while signing up.
      trackEvent(AnalyticsEvents.UPGRADE_CLICKED, { plan: planName, billing, authenticated: false });
      router.push('/pricing?signup=true');
      return;
    }

    setIsLoading(priceId);
    trackEvent(AnalyticsEvents.UPGRADE_CLICKED, { plan: planName, billing, authenticated: true });

    try {
      // Get the current session token for authorization
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();

      if (sessionError || !session) {
        console.error('No active session:', sessionError);
        toast.error('Please sign in again to subscribe.');
        setIsLoading(null);
        return;
      }

      // Create Stripe checkout session
      const response = await apiFetch('/api/create-checkout-session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          priceId,
          userId: user.id,
          returnOrigin: window.location.origin,
        }),
      });

      const data = await response.json();

      if (data.error) {
        console.error('Checkout error:', data.error);
        toast.error(data.error);
        setIsLoading(null);
        return;
      }

      // Redirect to Stripe Checkout
      if (data.url) {
        trackEvent(AnalyticsEvents.CHECKOUT_STARTED, { plan: planName, billing, price_id: priceId });
        // In Electron, open in the system browser; on web, navigate directly
        const isElectron = typeof window !== 'undefined' &&
          typeof (window as Window & { electron?: unknown }).electron !== 'undefined';
        if (isElectron) {
          window.open(data.url, '_blank');
        } else {
          window.location.href = data.url;
        }
        // Keep loading state — user is leaving the page
        return;
      } else {
        throw new Error('No checkout URL received');
      }
    } catch (error) {
      console.error('Error creating checkout session:', error);
      toast.error('Failed to start checkout. Please try again.');
      setIsLoading(null);
    }
  };

  return (
    <main className="min-h-screen text-white p-8 pb-24 relative">
      {/* Background Gradient Overlay */}
      <div className="absolute inset-0 bg-black/80 backdrop-blur-md -z-10" />

      <Header />

      <div className="max-w-6xl mx-auto mt-20 relative z-10">
        {/* Page Header */}
        <div className="text-center mb-12">
          <h1 className="text-5xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-white to-white/60 mb-4">
            Simple, Transparent Pricing
          </h1>
          <p className="text-white/60 text-lg max-w-2xl mx-auto">
            Try Pitcht free with 3 sessions. No credit card required. Cancel anytime.
          </p>
        </div>

        {/* Pricing Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 max-w-5xl mx-auto">
          {/* Free Tier */}
          <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-8 relative">
            <div className="text-center mb-6">
              <h3 className="text-2xl font-bold text-white mb-2">Free</h3>
              <div className="text-5xl font-bold text-white mb-4">
                $0<span className="text-xl text-white/50">/month</span>
              </div>
              <p className="text-white/60 text-sm">Perfect for trying out Pitcht</p>
            </div>

            <div className="space-y-4 mb-8">
              <div className="flex items-start gap-3">
                <span className="text-green-400 mt-1">✓</span>
                <div>
                  <p className="text-white font-medium">3 free sessions</p>
                  <p className="text-white/50 text-sm">Full access to all features</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-green-400 mt-1">✓</span>
                <div>
                  <p className="text-white font-medium">No credit card required</p>
                  <p className="text-white/50 text-sm">Sign up and start practicing</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-green-400 mt-1">✓</span>
                <div>
                  <p className="text-white font-medium">AI-powered feedback</p>
                  <p className="text-white/50 text-sm">Speech + video analysis</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-green-400 mt-1">✓</span>
                <div>
                  <p className="text-white font-medium">Basic analytics</p>
                  <p className="text-white/50 text-sm">Performance metrics</p>
                </div>
              </div>
            </div>

            {!user ? (
              <Link
                href="/pricing?signup=true"
                className="block w-full bg-white/10 hover:bg-white/20 active:bg-white/30 backdrop-blur-lg border border-white/20 transition-all duration-200 py-3 rounded-full text-center font-semibold"
              >
                Start Free Trial
              </Link>
            ) : subscriptionStatus.isTrialing ? (
              <div className="w-full bg-white/5 border border-white/10 py-3 rounded-full text-center text-white/50">
                Current Plan (Trial Active)
              </div>
            ) : !subscriptionStatus.isPremium ? (
              <div className="w-full bg-white/5 border border-white/10 py-3 rounded-full text-center text-white/50">
                Current Plan
              </div>
            ) : null}
          </div>

          {/* Pro — with monthly/annual toggle */}
          <div className="bg-white/10 backdrop-blur-xl border border-white/20 rounded-3xl p-8 relative shadow-2xl">
            {/* Popular Badge */}
            <div className="absolute -top-4 left-1/2 transform -translate-x-1/2">
              <span className="bg-white text-black px-3.5 py-1 rounded-full text-xs font-bold shadow-xl tracking-wide uppercase">
                Most Popular
              </span>
            </div>

            <div className="text-center mb-6">
              <h3 className="text-2xl font-bold text-white mb-4">Pro</h3>

              {/* Billing Toggle */}
              <div role="tablist" aria-label="Billing period" className="inline-flex items-center bg-black/30 border border-white/10 rounded-full p-1 mb-5">
                <button
                  role="tab"
                  aria-selected={billing === 'monthly'}
                  type="button"
                  onClick={() => setBilling('monthly')}
                  disabled={isCheckoutInFlight}
                  className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                    billing === 'monthly'
                      ? 'bg-white text-black'
                      : 'text-white/60 hover:text-white/90'
                  }`}
                >
                  Monthly
                </button>
                <button
                  role="tab"
                  aria-selected={billing === 'annual'}
                  type="button"
                  onClick={() => setBilling('annual')}
                  disabled={isCheckoutInFlight}
                  className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                    billing === 'annual'
                      ? 'bg-white text-black'
                      : 'text-white/60 hover:text-white/90'
                  }`}
                >
                  Annual
                  <span className="bg-emerald-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">
                    Save $30
                  </span>
                </button>
              </div>

              {/* Price — flips with billing toggle */}
              <div className="text-5xl font-bold text-white mb-1" aria-live="polite">
                ${billing === 'annual' ? '12.42' : '14.99'}<span className="text-xl text-white/50">/month</span>
              </div>
              {/* Fixed min-height so card doesn't jump on toggle */}
              <p className="text-white/60 text-sm min-h-[20px]">
                {billing === 'annual'
                  ? 'Billed annually as $149/year — 2 months free'
                  : 'Billed monthly. Cancel anytime.'}
              </p>
            </div>

            <div className="space-y-4 mb-8">
              <div className="flex items-start gap-3">
                <span className="text-green-400 mt-1">✓</span>
                <div>
                  <p className="text-white font-medium">Unlimited sessions</p>
                  <p className="text-white/50 text-sm">Practice as much as you need</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-green-400 mt-1">✓</span>
                <div>
                  <p className="text-white font-medium">Full session history</p>
                  <p className="text-white/50 text-sm">Review all past recordings</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-green-400 mt-1">✓</span>
                <div>
                  <p className="text-white font-medium">Progress tracking</p>
                  <p className="text-white/50 text-sm">See improvement trends over time</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-green-400 mt-1">✓</span>
                <div>
                  <p className="text-white font-medium">Eye contact & speech metrics</p>
                  <p className="text-white/50 text-sm">Every session, every answer</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-green-400 mt-1">✓</span>
                <div>
                  <p className="text-white font-medium">AI coaching on your answers</p>
                  <p className="text-white/50 text-sm">Tailored to your job description</p>
                </div>
              </div>
            </div>

            {subscriptionStatus.isPremium ? (
              <div className="w-full bg-white/10 border border-white/20 py-3 rounded-full text-center text-white font-semibold">
                Current Plan ✓
              </div>
            ) : (
              <button
                onClick={() =>
                  handleSubscribe(
                    selectedPriceId,
                    billing === 'annual' ? 'Pro Annual' : 'Pro Monthly'
                  )
                }
                disabled={isCheckoutInFlight}
                className="w-full bg-white text-black hover:bg-white/90 active:bg-white/80 transition-all duration-200 py-3 rounded-full font-bold shadow-lg disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading === selectedPriceId
                  ? 'Loading...'
                  : !user
                  ? 'Get Pro'
                  : subscriptionStatus.isTrialing
                  ? 'Upgrade to Pro'
                  : 'Get Pro'}
              </button>
            )}
          </div>
        </div>

        {/* FAQ / Additional Info */}
        <div className="max-w-3xl mx-auto mt-16 text-center">
          <h2 className="text-2xl font-bold text-white mb-6">Frequently Asked Questions</h2>
          <div className="space-y-4 text-left">
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-6">
              <h3 className="text-white font-semibold mb-2">Can I cancel anytime?</h3>
              <p className="text-white/60 text-sm">
                Yes! You can cancel your subscription at any time. You&apos;ll continue to have access until the end of your current billing period.
              </p>
            </div>
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-6">
              <h3 className="text-white font-semibold mb-2">What happens after my free sessions?</h3>
              <p className="text-white/60 text-sm">
                Your free sessions stay in your history. Upgrade to Pro to keep practicing with unlimited sessions. You can review your saved answers in History.
              </p>
            </div>
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-6">
              <h3 className="text-white font-semibold mb-2">Do you offer refunds?</h3>
              <p className="text-white/60 text-sm">
                For a refund request, email <a className="underline" href="mailto:contact@pitcht.us">contact@pitcht.us</a> from your account address.
                Include the charge date. See the <Link className="underline" href="/terms">Terms of Service</Link> for details.
              </p>
            </div>
          </div>
        </div>

        {/* Back to Home */}
        <div className="text-center mt-12">
          <Link
            href="/"
            className="inline-block text-white/60 hover:text-white transition-colors"
          >
            ← Back to Home
          </Link>
        </div>
      </div>
    </main>
  );
}
