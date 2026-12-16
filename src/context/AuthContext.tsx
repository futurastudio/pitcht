'use client';

import { rememberDraft } from '@/utils/practiceDraft';
import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode } from 'react';
import { apiFetch } from '@/utils/api';
import { supabase } from '@/services/supabase';
import { convertAnonymousToRealAccount } from '@/services/auth';
import { TRIAL_SESSION_LIMIT } from '@/services/subscriptionManager';
import { setAuditMode, cancelTipTimer } from '@/utils/measurement';
import { identifyUser, trackEvent, AnalyticsEvents, resetUser } from '@/utils/analytics';
import type { User } from '@supabase/supabase-js';

interface SubscriptionStatus {
  isPremium: boolean;
  isTrialing: boolean;
  trialEndsAt: Date | null;
  sessionsThisMonth: number;
  canStartSession: boolean;
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  subscriptionStatus: SubscriptionStatus;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signUp: (email: string, password: string) => Promise<'signed-in' | 'confirm-email'>;
  signOut: () => Promise<void>;
  /** Sends a password reset email. The link in the email will route the user
   *  to `/auth/reset-password` where they can set a new password. */
  sendPasswordReset: (email: string) => Promise<void>;
  /** Updates the current user's password. Call this on the
   *  `/auth/reset-password` page after Supabase fires PASSWORD_RECOVERY. */
  updatePassword: (newPassword: string) => Promise<void>;
  refreshSubscriptionStatus: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const owner = useRef<string | undefined>(undefined);
  const requestId = useRef(0);
  const [plan, setPlan] = useState<SubscriptionStatus & { owner: string }>();
  const subscriptionStatus = plan && plan.owner === user?.id ? plan : {
    isPremium: false,
    isTrialing: false,
    trialEndsAt: null,
    sessionsThisMonth: 0,
    canStartSession: true,
  };

  const refreshSubscriptionStatus = useCallback(async (forUserId?: string) => {
    const uid = forUserId ?? owner.current;
    if (!uid || uid !== owner.current) return;
    const current = ++requestId.current;
    const setSubscriptionStatus = (value: SubscriptionStatus) => {
      if (uid === owner.current && current === requestId.current) setPlan({ ...value, owner: uid });
    };
    try {
      // Check for active OR trialing premium subscription
      const { data: subscriptions, error } = await supabase
        .from('subscriptions')
        .select('*')
        .eq('user_id', uid)
        .in('status', ['active', 'trialing'])
        .order('created_at', { ascending: false })
        .limit(1);

      // A transient query failure must NOT fall through to the free-tier
      // branch below — that would wrongly paywall a paying subscriber on a
      // flaky connection. Preserve the prior subscriptionStatus instead.
      if (error) {
        console.error('Subscription query failed; preserving prior subscription state:', error);
        return;
      }

      const subscription = subscriptions?.[0];

      if (subscription) {
        const isTrialing = subscription.status === 'trialing';
        const isActive = subscription.status === 'active';
        setSubscriptionStatus({
          isPremium: isActive,  // Only true for paying subscribers, not trialing
          isTrialing,
          trialEndsAt: isTrialing && subscription.current_period_end
            ? new Date(subscription.current_period_end)
            : null,
          sessionsThisMonth: 0,
          canStartSession: true,
        });
        return;
      }

      // Check free trial usage: only count completed sessions, so an abandoned
      // or in-progress session does not consume the trial (no permanent lockout
      // from a refresh or crash). Trial status comes exclusively from the
      // subscriptions table (managed by Stripe webhooks).
      const { count, error: sessionsError } = await supabase
        .from('sessions')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', uid)
        .eq('status', 'completed');

      // Same rule: if we can't read the session count, don't guess. Keep prior
      // state rather than risk locking the user out of a session they're owed.
      if (sessionsError) {
        console.error('Session count query failed; preserving prior subscription state:', sessionsError);
        return;
      }

      const sessionsTotal = count || 0;

      setSubscriptionStatus({
        isPremium: false,
        isTrialing: false,
        trialEndsAt: null,
        sessionsThisMonth: sessionsTotal,
        canStartSession: sessionsTotal < TRIAL_SESSION_LIMIT,
      });
    } catch (error) {
      console.error('Error fetching subscription status:', error);
    }
  }, []);

  useEffect(() => {
    // Keep reads outside the auth lock and reject results for a previous user.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') rememberDraft();
      const current = event === 'SIGNED_OUT' ? null : session?.user;
      if (!current && event !== 'SIGNED_OUT' && event !== 'INITIAL_SESSION') return;
      setAuditMode(Boolean(current?.app_metadata?.pitcht_audit_run));
      if (owner.current !== current?.id || event === 'SIGNED_OUT') {
        requestId.current++;
        cancelTipTimer();
        if (owner.current) resetUser();
        setPlan(undefined);
        owner.current = current?.id;
      }
      setUser(current ?? null);
      setLoading(false);
      if (current) {
        identifyUser(current.id);
        if (event === 'SIGNED_IN') trackEvent(AnalyticsEvents.LOGIN_COMPLETED);
        setTimeout(() => void refreshSubscriptionStatus(current.id), 0);
      }
    });
    return () => {
      owner.current = undefined;
      requestId.current++;
      subscription.unsubscribe();
    };
  }, [refreshSubscriptionStatus]);

  // Email confirmations and Google signups both pass through this event
  // path. Run outside the auth callback and never block a successful login.
  useEffect(() => {
    if (!user?.email_confirmed_at || user.is_anonymous || user.app_metadata?.pitcht_audit_run ||
        !Number.isFinite(Date.parse(user.created_at)) || Date.now() - Date.parse(user.created_at) > 3600_000) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const notify = async (attempt: number) => {
      if (stopped || owner.current !== user.id) return;
      const response = await apiFetch('/api/notify-signup', { method: 'POST' }).catch(() => null);
      if (!stopped && attempt < 2 && (!response || response.status >= 500 || response.status === 429)) {
        timer = setTimeout(() => void notify(attempt + 1), attempt ? 10_000 : 2000);
      }
    };
    timer = setTimeout(() => void notify(0), 0);
    return () => { stopped = true; clearTimeout(timer); };
  }, [user]);

  const signInWithEmail = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) throw error;
    setUser(data.user);
  };

  const signInWithGoogle = async () => {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/auth/callback`,
      },
    });

    if (error) throw error;
  };

  const signUp = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
    });

    if (error) throw error;

    // Confirmation-required and duplicate signups can both have a user
    // object without a session. Neither is an authenticated account.
    if (!data.session || !data.user) return 'confirm-email' as const;

    // If there was an anonymous user, convert their data
    const anonymousUserId = localStorage.getItem('pitcht_anonymous_user_id');
    if (anonymousUserId && data.user) {
      try {
        await convertAnonymousToRealAccount(anonymousUserId, data.user.id);
        localStorage.removeItem('pitcht_anonymous_user_id');
      } catch (err) {
        console.error('Error converting anonymous account:', err);
        // Continue anyway - user is signed up
      }
    }

    setUser(data.user);

    trackEvent(AnalyticsEvents.SIGNUP_COMPLETED, { method: 'email' });
    return 'signed-in' as const;
  };

  const signOut = async () => {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    setUser(null);
  };

  const sendPasswordReset = async (email: string) => {
    // Supabase will email the user a link of the form
    //   https://<supabase-project>.supabase.co/auth/v1/verify?token=...&type=recovery&redirect_to=<redirectTo>
    // which, after verification, lands the browser at `redirectTo` with a
    // recovery session. The /auth/reset-password page handles that session.
    const redirectTo =
      typeof window !== 'undefined'
        ? `${window.location.origin}/auth/reset-password`
        : undefined;
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo,
    });
    if (error) throw error;
  };

  const updatePassword = async (newPassword: string) => {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        subscriptionStatus,
        signInWithEmail,
        signInWithGoogle,
        signUp,
        signOut,
        sendPasswordReset,
        updatePassword,
        refreshSubscriptionStatus,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
