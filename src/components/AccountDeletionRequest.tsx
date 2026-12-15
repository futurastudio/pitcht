'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/utils/api';
import { supabase } from '@/services/supabase';

type Receipt = { status: 'pending' | 'reviewing'; requestedAt: string; requestId: string };
type State = Receipt | { status: 'loading' | 'ready' | 'confirm' | 'sending' | 'unavailable' };

async function loadRequest(accountId: string, submit: boolean, signal?: AbortSignal): Promise<State> {
  const timeout = AbortSignal.timeout(15_000);
  try {
    const { data: { session }, error } = await supabase.auth.getSession();
    if (error || !session || session.user.id !== accountId) return { status: 'unavailable' };
    const response = await apiFetch('/api/account-deletion-request', {
      method: submit ? 'POST' : 'GET',
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        Authorization: 'Bearer ' + session.access_token,
        ...(submit ? { 'Content-Type': 'application/json' } : {}),
      },
      body: submit ? JSON.stringify({ expectedUserId: accountId, confirmation: 'REQUEST_DELETION' }) : undefined,
    });
    if (response.status !== (submit ? 202 : 200)) return { status: 'unavailable' };
    const data = await response.json();
    if (!submit && data.status === 'none') return { status: 'ready' };
    if ((data.status === 'pending' || data.status === 'reviewing') && typeof data.requestId === 'string' &&
        data.requestId && typeof data.requestedAt === 'string' && Number.isFinite(Date.parse(data.requestedAt))) {
      return { status: data.status, requestedAt: data.requestedAt, requestId: data.requestId };
    }
  } catch {
    // A timeout can happen after the server accepted a request. Offer a fresh status check.
  }
  return { status: 'unavailable' };
}

export default function AccountDeletionRequest({ accountId }: { accountId: string }) {
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    void loadRequest(accountId, false, controller.signal).then((result) => {
      if (!controller.signal.aborted) setState(result);
    });
    return () => controller.abort();
  }, [accountId]);

  async function checkOrSubmit(submit: boolean) {
    setState({ status: submit ? 'sending' : 'loading' });
    setState(await loadRequest(accountId, submit));
  }

  return (
    <section className="pt-6 border-t border-red-500/30 space-y-3" aria-labelledby="deletion-heading">
      <h3 id="deletion-heading" className="text-lg font-semibold">Request account deletion</h3>
      <p className="text-white/75 text-sm">
        We review requests to delete your account, recordings, transcripts and feedback.
        Submitting a request keeps your account open during review. Paid plans can still renew.
        You can cancel separately under Manage Subscription &amp; Billing.
      </p>
      <div aria-live="polite" className="text-sm">
        {state.status === 'loading' && <p>Checking your request status…</p>}
        {state.status === 'ready' && (
          <button
            type="button"
            className="px-5 py-2.5 rounded-full border border-red-300/40 text-red-200 hover:bg-red-400/10"
            onClick={() => setState({ status: 'confirm' })}
          >
            Request deletion
          </button>
        )}
        {state.status === 'confirm' && (
          <div className="p-4 rounded-2xl border border-white/20 bg-white/5 space-y-3">
            <p>Send a deletion request for the account shown above? Your subscription will stay unchanged.</p>
            <div className="flex flex-wrap items-center gap-4">
              <button type="button" onClick={() => void checkOrSubmit(true)}
                className="px-5 py-2.5 rounded-full bg-red-400/20 text-red-100 border border-red-300/50">
                Confirm deletion request
              </button>
              <button type="button" onClick={() => setState({ status: 'ready' })}>Go back</button>
            </div>
          </div>
        )}
        {state.status === 'sending' && <p>Submitting your request…</p>}
        {state.status === 'unavailable' && (
          <p>We couldn’t confirm the status. Check again or email us from the address you use for Pitcht.</p>
        )}
        {'requestId' in state && (
          <div className="space-y-1">
            <p className="font-medium">{state.status === 'reviewing' ? 'Request under review' : 'Request received'}</p>
            <p className="text-white/70">Submitted {new Date(state.requestedAt).toLocaleDateString()}</p>
            <p className="break-all text-white/70">Reference {state.requestId}</p>
          </div>
        )}
        {(state.status === 'unavailable' || 'requestId' in state) && (
          <button type="button" className="mt-3 underline underline-offset-4" onClick={() => void checkOrSubmit(false)}>
            Check status
          </button>
        )}
      </div>
      <a className="inline-block text-purple-300 underline underline-offset-4 text-sm"
        href="mailto:contact@pitcht.us?subject=Pitcht%20account%20deletion">
        contact@pitcht.us
      </a>
    </section>
  );
}
