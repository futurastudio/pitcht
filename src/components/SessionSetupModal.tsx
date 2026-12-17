'use client';

import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { startTipTimer } from '@/utils/measurement';
import { trackEvent } from '@/utils/analytics';
import { practiceContext } from '@/utils/coaching';
import { MAX_CONTEXT_CHARS } from '@/utils/practiceLimits';
import type { PracticeDraft } from '@/utils/practiceDraft';
import { useInterview } from '@/context/InterviewContext';
import { useAuth } from '@/context/AuthContext';
import { canUserStartSession } from '@/services/subscriptionManager';
import { apiFetch } from '@/utils/api';

import PaywallModal from './PaywallModal';
import SignupModal from './SignupModal';
import LoginModal from './LoginModal';
import type { SessionType } from '@/types/interview';

interface SessionSetupModalProps {
    isOpen: boolean;
    draft?: PracticeDraft;
    onClose: () => void;
    sessionType: string;
    sessionTitle: string;
}

export default function SessionSetupModal({ isOpen, onClose, sessionType, sessionTitle, draft }: SessionSetupModalProps) {
    const router = useRouter();
    const { setSessionType, setSessionContext, setQuestions, clearSession } = useInterview();
    const { user, subscriptionStatus } = useAuth();
    const [context, setContext] = useState(draft?.context ?? '');
    const [experience, setExperience] = useState(draft?.experience ?? '');
    const [focus, setFocus] = useState(draft?.focus ?? '');
    const goals = sessionType === 'presentation'
        ? ['Open with a clear point', 'Explain a difficult idea', 'Handle a tough question', 'Ask for a decision']
        : [...(sessionType === 'job-interview' ? ['Land my first job', 'Switch careers', 'Move into a more senior role', 'Interview for an internal promotion'] : ['Use an example from school', 'Talk about my first work experience']),
            'Explain my own contribution', 'Keep my answers short', 'Ask the employer a question'];
    const [single, setSingle] = useState(draft?.single ?? false);
    const [isGenerating, setIsGenerating] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [showPaywall, setShowPaywall] = useState(false);
    const [paywallReason, setPaywallReason] = useState('');

    // Auth gate: show signup/login when unauthenticated user tries to start
    const [showSignup, setShowSignup] = useState(false);
    const [showLogin, setShowLogin] = useState(false);

    /**
     * pendingResume: set to true when the user completes signup/login inside
     * this modal. A useEffect watches for the user to appear in AuthContext
     * and then triggers the full start flow — no arbitrary setTimeout needed.
     */
    const pendingResume = useRef(false);

    /**
     * Core generate-and-navigate logic.
     * Only called once auth + paywall checks have passed.
     */
    const runGenerate = useCallback(async (contextValue: string) => {
        if (single) startTipTimer();
        trackEvent('practice_requested', { mode: single ? 'single' : 'mock', session_type: sessionType });
        setIsGenerating(true);
        setError(null);

        try {
            const response = await apiFetch('/api/generate-questions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sessionType: sessionType as SessionType,
                    context: contextValue.trim(),
                    mode: single ? 'single' : 'mock',
                }),
            });

            const data = await response.json();

            if (!response.ok) {
                throw new Error(data.error || 'Failed to generate questions');
            }

            clearSession();
            setSessionType(sessionType);
            setSessionContext(contextValue.trim());
            setQuestions(data.questions);

            router.push('/interview');

        } catch (err) {
            console.error('Error generating questions:', err);
            setError(err instanceof Error ? err.message : 'An unexpected error occurred');
            setIsGenerating(false);
        }
    }, [single, sessionType, clearSession, setSessionType, setSessionContext, setQuestions, router]);

    /**
     * Full start flow with auth + paywall checks.
     * Reads from component state directly — always uses current values.
     */
    const runStart = useCallback(async () => {
        const description = practiceContext(context, experience, focus);
        if (description.length > MAX_CONTEXT_CHARS) {
            setError('Please shorten your posting and notes to 20,000 characters combined.');
            return;
        }
        // Gate 1: Not authenticated — show signup modal, preserve context state
        if (!user) {
            setShowSignup(true);
            return;
        }

        setIsGenerating(true);
        setError(null);

        // Gate 2: Authenticated but on free tier — check session limit
        if (!subscriptionStatus.isPremium && !subscriptionStatus.isTrialing) {
            const check = await canUserStartSession(user.id).catch(() => null);
            if (!check) {
                setError('Couldn’t check your plan. Try again in a moment.');
                setIsGenerating(false);
                return;
            }

            if (!check.allowed) {
                setShowPaywall(true);
                setPaywallReason(check.reason || "You've reached your session limit.");
                setIsGenerating(false);

                return;
            }
        }

        await runGenerate(description);
    }, [user, subscriptionStatus, experience, context, focus, runGenerate]);

    // Login may publish its auth event before or after closing the dialog.
    // Resume exactly once after both steps have completed.
    useEffect(() => {
        if (!isOpen) {
            pendingResume.current = false;
            return;
        }
        if (!user || showSignup || showLogin || !pendingResume.current) return;
        pendingResume.current = false;
        void Promise.resolve().then(runStart);
    }, [user, showSignup, showLogin, isOpen, runStart]);

    /**
     * Called by SignupModal after account creation succeeds.
     * Sets a pending flag — useEffect picks it up once AuthContext has the user.
     */
    const handleSignupComplete = useCallback(() => {
        setShowSignup(false);
        pendingResume.current = true;
        // Note: useEffect on [user] will fire the full runStart once user is set
    }, []);

    /**
     * Called by LoginModal after login succeeds.
     * Same pattern — wait for AuthContext to update, then resume.
     */
    const handleLoginComplete = useCallback(() => {
        setShowLogin(false);
        pendingResume.current = true;
    }, []);

    const returnDraft = { type: sessionType as SessionType, context, single, experience, focus };
    // Early return AFTER all hooks — respects React rules of hooks
    if (!isOpen) return null;

    return (
        <>
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                {/* Backdrop */}
                <div
                    className="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
                    onClick={isGenerating ? undefined : onClose}
                />

                {/* Modal Content */}
                <div className="relative w-full max-w-lg max-h-[90dvh] overflow-y-auto overscroll-contain bg-zinc-950/95 sm:bg-white/10 backdrop-blur-xl border border-white/20 shadow-2xl rounded-3xl p-5 sm:p-8 animate-in fade-in zoom-in duration-200">
                    {isGenerating ? (
                        <div className="py-14 text-center text-white" role="status">
                            <div className="mx-auto mb-5 h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-white" />
                            Preparing your practice…
                        </div>
                    ) : (
                        <form onSubmit={event => { event.preventDefault(); void runStart(); }} className="space-y-4 text-white">
                            <h2 className="text-2xl font-semibold tracking-tight">{sessionTitle}</h2>
                            <div role="group" aria-label="Practice length" className="grid grid-cols-2 rounded-full bg-black/30 p-1">
                                {['One question', 'Full mock'].map((label, index) => (
                                    <button type="button" key={label} onClick={() => setSingle(index === 0)} aria-pressed={single === (index === 0)}
                                        className="rounded-full py-2 text-sm font-medium aria-pressed:bg-white aria-pressed:text-black">{label}</button>
                                ))}
                            </div>
                            <p className="text-sm text-sky-100">{single ? 'Record, get one coaching tip and retry. All takes count as one session when you finish.' : 'Practice a set of questions. Finish after a saved answer or complete the set for review.'}</p>
                            <div>
                                <label className="block text-sm font-medium mb-2" htmlFor="posting">
                                    {sessionType === 'presentation' ? 'Topic and audience' : 'Role or job posting'} <span className="text-white/60"> · optional</span>
                                </label>
                                <textarea id="posting" value={context} onChange={e => setContext(e.target.value)} maxLength={20000}
                                    className="block w-full rounded-2xl border border-white/20 bg-black/25 p-4 text-sm focus:outline-white/70"
                                    placeholder={sessionType === 'presentation' ? 'A five-minute demo for my class' : 'Paste a posting or leave blank for general practice'} rows={3} />
                                {sessionType !== 'presentation' && <button type="button" className="mt-2 text-sm text-sky-200 underline underline-offset-4"
                                    onClick={() => setContext('Sample role — Marketing ' + (sessionType === 'internship-interview' ? 'intern' : 'assistant') + ' at a local arts nonprofit. Plan student outreach, coordinate events with a small team and report what worked.')}>
                                    Use a sample posting
                                </button>}
                            </div>
                            <label htmlFor="focus" className="block text-sm font-medium">
                                What do you want to work on? <span className="text-white/60"> · optional</span>
                                <select id="focus" value={focus} onChange={e => setFocus(e.target.value)}
                                    className="mt-2 block w-full rounded-2xl border border-white/20 bg-black/25 px-3 py-3 text-sm [color-scheme:dark]">
                                    <option value="">Choose for me</option>
                                    {goals.map(goal => <option key={goal} value={goal}>{goal}</option>)}
                                </select>
                            </label>
                            <label htmlFor="experience" className="block text-sm font-medium">
                                {sessionType === 'presentation' ? 'What should your audience remember?' : 'Your experience or a story you could tell'} <span className="text-white/60"> · optional</span>
                                <textarea id="experience" value={experience} onChange={e => setExperience(e.target.value)} maxLength={600}
                                    className="mt-2 block w-full rounded-2xl border border-white/20 bg-black/25 px-4 py-3 text-sm"
                                    placeholder={sessionType === 'presentation' ? 'The decision I want my audience to make…' : sessionType === 'job-interview' ? 'I’ve managed a café for three years and want to move into customer support.' : 'I organized a campus event or helped a classmate…'} rows={2} />
                            </label>
                            <p className="text-xs text-white/75 leading-relaxed">
                                Choose video or microphone only before recording. Pitcht saves your answers to your account for replay. AI uses your context, transcript and delivery metrics for coaching. Skip sensitive details.{' '}
                                <a href="/privacy" target="_blank" rel="noopener noreferrer" className="underline">Privacy</a>
                            </p>
                            {!user && <p className="text-sm text-white/80">Sign in or create an account next. Three free sessions in total, no card required.</p>}
                            {error && <p role="alert" className="text-sm text-red-200">{error}</p>}
                            <div className="flex justify-end gap-3">
                                <button type="button" onClick={onClose} className="px-3 py-3 text-sm">Cancel</button>
                                <button className="rounded-full bg-white px-6 py-3 text-sm font-semibold text-black" type="submit">
                                    {user ? 'Start practice' : 'Continue →'}
                                </button>
                            </div>
                        </form>
                    )}
                </div>

                {/* Paywall Modal */}
                <PaywallModal
                    isOpen={showPaywall}
                    onClose={() => {
                        setShowPaywall(false);
                        onClose();
                    }}
                    reason={paywallReason}
                />
            </div>

            {/* Signup Modal — triggered when unauthenticated user hits Start */}
            <SignupModal
                returnDraft={returnDraft}
                isOpen={showSignup}
                onClose={() => setShowSignup(false)}
                onLogin={() => {
                    setShowSignup(false);
                    setShowLogin(true);
                }}
                onSignupComplete={handleSignupComplete}
            />

            {/* Login Modal — triggered from "Already have an account?" in SignupModal */}
            <LoginModal
                returnDraft={returnDraft}
                isOpen={showLogin}
                onClose={() => setShowLogin(false)}
                onSignup={() => {
                    setShowLogin(false);
                    setShowSignup(true);
                }}
                onLoginComplete={handleLoginComplete}
            />
        </>
    );
}
