'use client';

import { apiFetch } from '@/utils/api';
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/services/supabase';
import { TRIAL_SESSION_LIMIT } from '@/services/subscriptionManager';
import Header from '@/components/Header';
import TextPreferences from '@/components/TextPreferences';
import AccountDeletionRequest from '@/components/AccountDeletionRequest';
import { toast } from 'sonner';

export default function SettingsPage() {
  const router = useRouter();
  const { user, subscriptionStatus, signOut, refreshSubscriptionStatus } = useAuth();
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingPortal, setIsLoadingPortal] = useState(false);

  // Pull fresh subscription status when the settings page opens.
  // Without this, the "Premium / Trial / Free" badge can lag behind reality
  // (e.g. a user just completed checkout on another tab, or finished a session
  // and came straight here — AuthContext only auto-refreshes on auth events).
  useEffect(() => {
    if (user) {
      refreshSubscriptionStatus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // When the window regains focus (user returns from Stripe billing portal),
  // clear the stuck loading state so the button is usable again AND pull a
  // fresh subscription status in case the portal changed their plan.
  useEffect(() => {
    const handleFocus = () => {
      if (isLoadingPortal) setIsLoadingPortal(false);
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
  }, [isLoadingPortal]);


  if (!user) {
    return (
      <main className="min-h-screen text-white p-8 relative">
        <div className="absolute inset-0 bg-black/80 backdrop-blur-md -z-10" />
        <div className="max-w-2xl mx-auto text-center pt-20">
          <p className="text-white/60">Please log in to view your settings.</p>
          <Link href="/" className="text-purple-400 hover:text-purple-300">
            Go to Home
          </Link>
        </div>
      </main>
    );
  }

  const handleSignOut = async () => {
    setIsLoading(true);
    try {
      await signOut();
      router.push('/');
    } catch (error) {
      console.error('Sign out error:', error);
      setIsLoading(false);
    }
  };

  const handleManageSubscription = async () => {
    if (!user) return;

    setIsLoadingPortal(true);
    try {
      // Get the current session token for authorization
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();

      if (sessionError || !session) {
        console.error('No active session:', sessionError);
        toast.error('Please sign in again to manage your subscription.');
        setIsLoadingPortal(false);
        return;
      }

      const response = await apiFetch('/api/create-portal-session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ userId: user.id, returnOrigin: window.location.origin }),
      });

      const data = await response.json();

      if (response.ok && data.url) {
        window.location.href = data.url;
      } else {
        console.error('Error creating portal session:', data.error);
        if (response.status === 404) {
          toast.error('Unable to access billing portal.', {
            description: 'No current subscription was found. If you have a charge, contact support before starting another checkout.',
            duration: 8000,
          });
        } else {
          toast.error('Failed to open billing portal. Please try again.');
        }
        setIsLoadingPortal(false);
      }
    } catch (error) {
      console.error('Error:', error);
      toast.error('Failed to open billing portal. Please try again.');
      setIsLoadingPortal(false);
    }
  };



  return (
    <main className="min-h-screen text-white p-8 pb-24 relative">
      {/* Background Gradient Overlay */}
      <div className="absolute inset-0 bg-black/80 backdrop-blur-md -z-10" />

      <Header />

      <div className="max-w-4xl mx-auto mt-20 relative z-10">
        {/* Page Header */}
        <div className="mb-12">
          <h1 className="text-4xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-white to-white/60 mb-2">
            Account Settings
          </h1>
          <p className="text-white/60">Manage your Pitcht account and subscription</p>
        </div>

        {/* Account Information */}
        <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-8 mb-6">
          <h2 className="text-2xl font-bold text-white mb-6">Account Information</h2>

          <div className="space-y-4">
            <div>
              <label className="text-white/50 text-sm">Email</label>
              <p className="text-white text-lg">{user.email}</p>
            </div>

            <div>
              <label className="text-white/50 text-sm">Account Type</label>
              <p className="text-white text-lg">
                {subscriptionStatus.isPremium && (
                  <span className="inline-flex items-center gap-2">
                    <span className="w-2 h-2 bg-white/60 rounded-full"></span>
                    Pro
                  </span>
                )}
                {subscriptionStatus.isTrialing && !subscriptionStatus.isPremium && (
                  <span className="inline-flex items-center gap-2">
                    <span className="w-2 h-2 bg-blue-400 rounded-full"></span>
                    Trial Active
                  </span>
                )}
                {!subscriptionStatus.isPremium && !subscriptionStatus.isTrialing && (
                  <span className="inline-flex items-center gap-2">
                    <span className="w-2 h-2 bg-gray-400 rounded-full"></span>
                    Free
                  </span>
                )}
              </p>
            </div>

            {subscriptionStatus.isTrialing && (
              <div>
                <label className="text-white/50 text-sm">Trial Ends</label>
                <p className="text-white text-lg">
                  {subscriptionStatus.trialEndsAt
                    ? new Date(subscriptionStatus.trialEndsAt).toLocaleDateString()
                    : 'Unknown'}
                </p>
              </div>
            )}

            {!subscriptionStatus.isPremium && !subscriptionStatus.isTrialing && (
              <div>
                <label className="text-white/50 text-sm">Free Trial Sessions</label>
                <p className="text-white text-lg">
                  {subscriptionStatus.sessionsThisMonth} / {TRIAL_SESSION_LIMIT} used
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Subscription Management */}
        {!subscriptionStatus.isPremium && (
          <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-8 mb-6">
            <h2 className="text-2xl font-bold text-white mb-4">Upgrade to Pro</h2>
            <p className="text-white/70 mb-6">
              Get unlimited practice sessions, full session history, and advanced analytics.
            </p>
            <Link
              href="/pricing"
              className="inline-block px-6 py-3 bg-white/10 hover:bg-white/20 backdrop-blur-xl border border-white/30 hover:border-white/50 transition-all duration-200 rounded-full font-semibold"
            >
              View Pricing Plans
            </Link>
          </div>
        )}

        {subscriptionStatus.isPremium && (
          <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-8 mb-6">
            <h2 className="text-2xl font-bold text-white mb-6">Pro Subscription</h2>

            {/* Feature List */}
            <div className="mb-6">
              <h3 className="text-lg font-semibold text-white mb-4">Your Pro Features</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="flex items-start gap-3">
                  <span className="text-white/80 mt-1 flex-shrink-0">✓</span>
                  <div>
                    <p className="text-white font-medium">Unlimited practice sessions</p>
                    <p className="text-white/60 text-sm">No limits, practice as much as you need</p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <span className="text-white/80 mt-1 flex-shrink-0">✓</span>
                  <div>
                    <p className="text-white font-medium">Full session history</p>
                    <p className="text-white/60 text-sm">Review all your past recordings</p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <span className="text-white/80 mt-1 flex-shrink-0">✓</span>
                  <div>
                    <p className="text-white font-medium">Progress tracking</p>
                    <p className="text-white/60 text-sm">Charts showing your improvement</p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <span className="text-white/80 mt-1 flex-shrink-0">✓</span>
                  <div>
                    <p className="text-white font-medium">Advanced analytics</p>
                    <p className="text-white/60 text-sm">Deep insights into your performance</p>
                  </div>
                </div>
              </div>
            </div>

            {/* Manage Subscription Button */}
            <button
              onClick={handleManageSubscription}
              disabled={isLoadingPortal}
              className="w-full px-6 py-3 bg-white/10 hover:bg-white/20 border border-white/20 transition-all duration-200 rounded-full font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoadingPortal ? 'Opening Billing Portal...' : 'Manage Subscription & Billing'}
            </button>
            <p className="text-white/50 text-sm mt-3 text-center">
              Update payment method, view invoices, or cancel subscription
            </p>
          </div>
        )}

        {!subscriptionStatus.isPremium && (
          <div className="mb-6 text-center text-sm text-white/75">
            Already have a subscription?{' '}
            <button type="button" className="underline underline-offset-4" onClick={handleManageSubscription} disabled={isLoadingPortal}>
              {isLoadingPortal ? 'Opening billing…' : 'Manage existing billing'}
            </button>
          </div>
        )}

        <TextPreferences key={user.id} userId={user.id} />

        {/* Danger Zone */}
        <div className="bg-white/5 backdrop-blur-xl border border-red-500/30 rounded-3xl p-8">
          <h2 className="text-2xl font-bold text-white mb-6">Account Actions</h2>

          <div className="space-y-4">
            {/* Sign Out */}
            <div>
              <button
                onClick={handleSignOut}
                disabled={isLoading}
                className="px-6 py-3 bg-white/10 hover:bg-white/20 border border-white/20 transition-all duration-200 rounded-full font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading ? 'Signing Out...' : 'Sign Out'}
              </button>
            </div>

            <AccountDeletionRequest key={user.id} accountId={user.id} />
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
