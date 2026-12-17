'use client';

import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import * as Sentry from '@sentry/nextjs';
import { cancelTipTimer } from '@/utils/measurement';
import { trackEvent, AnalyticsEvents } from '@/utils/analytics';
import { useAuth } from '@/context/AuthContext';
import { createSession, getSessionDetails, resumePendingTake, saveRecording as saveRecordingToSupabase } from '@/services/sessionManager';
import type { User } from '@supabase/supabase-js';
import type { FeedbackResponse, Question, SessionType } from '@/types/interview';

export interface Recording {
    questionId: string;
    questionText: string;
    processing?: boolean;
    coach?: Pick<FeedbackResponse, 'summary' | 'improvements' | 'strengths'>;
    videoUrl?: string; // Private Supabase storage path for replay
    recordingId?: string; // Database recording ID - for saving analyses
    timestamp: number;
    transcript?: string; // Transcription from Whisper API
    duration?: number; // Duration in seconds
    videoBlob?: Blob; // Video blob for upload (Sprint 5B)
    // Speech Analysis Metrics
    wordsPerMinute?: number;
    fillerWordCount?: number;
    clarityScore?: number; // 0-100
    pacingScore?: number; // 0-100
    // Sprint 4: Video Analysis Metrics
    eyeContactPercentage?: number; // 0-100
    gazeStability?: number; // 0-100
    dominantEmotion?: string; // e.g., 'confident', 'neutral', 'nervous'
    emotionConfidence?: number; // 0-100
    presenceScore?: number; // 0-100 (combined eye contact + emotion)
}

interface InterviewContextType {
    sessionType: string | null;
    setSessionType: (type: string | null) => void;
    sessionContext: string; // Job description / presentation topic
    setSessionContext: (context: string) => void;
    recordings: Recording[];
    addRecording: (recording: Recording) => Promise<{ recordingId?: string }>;
    updateRecording: (recordingId: string, updates: Partial<Recording>) => void;
    clearSession: () => void;
    repeatSession: (overrideConfig?: { type: string; context: string; questions: Question[] }) => void;
    questions: Question[];
    setQuestions: (questions: Question[]) => void;
    user: User | null;
    sessionId: string | null;
    restoring: boolean;
    sessionFailed: boolean;
    retrySession: () => void;
}

const InterviewContext = createContext<InterviewContextType | undefined>(undefined);

export function InterviewProvider({ children }: { children: ReactNode }) {
    const { user } = useAuth();
    const id = user?.id ?? null;
    const [owner, setOwner] = useState({ id, revision: 0 });
    if (owner.id !== id) {
        // Keep the setup form mounted through guest → login. Sign-out or a
        // direct account switch must instead discard every private child state.
        setOwner({ id, revision: owner.revision + (owner.id ? 1 : 0) });
    }
    return <AccountInterview key={owner.revision}>{children}</AccountInterview>;
}

const resumeKey = 'pitcht_resume_session';

function AccountInterview({ children }: { children: ReactNode }) {
    const { user, loading } = useAuth();
    const ownerId = user?.id;
    const [restoring, setRestoring] = useState(true);
    const [sessionFailed, setSessionFailed] = useState(false);
    const generation = useRef(0);
    const [sessionType, setSessionType] = useState<string | null>(null);
    const [sessionContext, setSessionContext] = useState<string>('');
    const [recordings, setRecordings] = useState<Recording[]>([]);
    const [questions, setQuestions] = useState<Question[]>([]);
    const [sessionId, setSessionId] = useState<string | null>(null);
    const requestId = useRef<string | null>(null);
    const isCreatingSessionRef = useRef(false);

    // Keep only a tab-local pointer. Never restore unowned legacy questions,
    // transcripts, answers or context, even when the next visitor signs in.
    useEffect(() => {
        if (loading) return;
        let cancelled = false;
        const version = generation.current;
        const restore = async () => {
            try {
                for (const key of ['pitcht_session_type', 'pitcht_session_context', 'pitcht_recordings', 'pitcht_questions', 'pitcht_session_id']) {
                    localStorage.removeItem(key);
                }
                const raw = sessionStorage.getItem(resumeKey);
                const requested = new URLSearchParams(window.location.search).get('resume');
                if (requested && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requested)) return;
                const pointer = requested ? { owner: ownerId, session: requested } : raw ? JSON.parse(raw) : null;
                if (!ownerId || pointer?.owner !== ownerId || typeof pointer?.session !== 'string') {
                    sessionStorage.removeItem(resumeKey);
                    return;
                }
                if (window.location.pathname !== '/interview') return;
                await resumePendingTake(ownerId, pointer.session);
                const session = await getSessionDetails(pointer.session);
                if (cancelled || generation.current !== version || session.user_id !== ownerId ||
                    session.id !== pointer.session || !session.questions?.length || session.status !== 'in_progress') return;
                type SavedQuestion = { id: string; question_text: string; question_type: Question['type']; difficulty: number; position: number };
                const restoredQuestions = (session.questions as SavedQuestion[]).slice()
                    .sort((a, b) => a.position - b.position)
                    .map(q => ({ id: q.id, text: q.question_text, type: q.question_type, difficulty: q.difficulty }));
                setSessionId(session.id);
                cancelTipTimer();
                trackEvent('practice_resumed', { mode: restoredQuestions.length === 1 ? 'single' : 'mock' });
                setSessionType(session.session_type);
                setSessionContext(session.context || '');
                setQuestions(restoredQuestions);
                setRecordings(session.recordings.map((row: { id: string; question_id: string; created_at: string; video_url: string; transcript?: string; duration?: number; words_per_minute?: number; filler_word_count?: number; analyses?: Recording["coach"][] | Recording["coach"] }) => ({
                    questionId: row.question_id,
                    questionText: restoredQuestions.find(q => q.id === row.question_id)?.text || '',
                    recordingId: row.id,
                    videoUrl: row.video_url,
                    coach: Array.isArray(row.analyses) ? row.analyses[0] : row.analyses,
                    transcript: row.transcript ?? undefined,
                    duration: row.duration ?? undefined,
                    wordsPerMinute: row.words_per_minute ?? undefined,
                    fillerWordCount: row.filler_word_count ?? undefined,
                    timestamp: Date.parse(row.created_at),
                })));
            } catch {
                // Blocked browser storage or an expired pointer must not break a fresh start.
            } finally {
                if (!cancelled) setRestoring(false);
            }
        };
        void restore();
        return () => { cancelled = true; };
    }, [loading, ownerId]);

    useEffect(() => {
        if (!ownerId || !sessionId) return;
        try {
            sessionStorage.setItem(resumeKey, JSON.stringify({ owner: ownerId, session: sessionId }));
        } catch {
            // The live session remains usable even if browser storage is disabled.
        }
    }, [ownerId, sessionId]);

    // Create Supabase session when questions are generated
    // isCreatingSessionRef guards against duplicate calls while the request is in-flight
    useEffect(() => {
        async function initSession() {
            // Only create if we have: user, sessionType, questions, but no sessionId yet,
            // and no creation already in progress
            if (user && sessionType && questions.length > 0 && !sessionId && !sessionFailed && !isCreatingSessionRef.current) {
                isCreatingSessionRef.current = true;
                const version = generation.current;
                try {
                    requestId.current ??= crypto.randomUUID();
                    const newSessionId = await createSession(
                        user.id,
                        sessionType as SessionType,
                        sessionContext || '',
                        questions,
                        requestId.current
                    );
                    if (generation.current === version) {
                        setSessionId(newSessionId);
                        trackEvent(AnalyticsEvents.SESSION_STARTED, {
                            session_type: sessionType, has_context: Boolean(sessionContext),
                            mode: questions.length === 1 ? 'single' : 'mock',
                        });
                    }
                } catch (error) {
                    if (generation.current !== version) return;
                    console.error('Failed to create Supabase session:', error);
                    setSessionFailed(true);
                    // Reset flag on error so a retry is possible
                    isCreatingSessionRef.current = false;
                }
            }
        }
        initSession();
    }, [user, sessionType, sessionContext, questions, sessionId, sessionFailed]);

    const addRecording = async (recording: Recording): Promise<{ recordingId?: string }> => {
        const version = generation.current;
        // Only committed recordings count for completion and free session usage.
        if (user && sessionId && recording.videoBlob) {
            try {
                const result = await saveRecordingToSupabase(
                    user.id,
                    sessionId,
                    recording.questionId,
                    recording.videoBlob,
                    recording.duration || 0,
                    {
                        // Speech metrics (from analyzeSpeech)
                        wordsPerMinute: recording.wordsPerMinute,
                        fillerWordCount: recording.fillerWordCount,
                        clarityScore: recording.clarityScore,
                        pacingScore: recording.pacingScore,
                        // Video metrics
                        eyeContactPercentage: recording.eyeContactPercentage,
                        gazeStability: recording.gazeStability,
                        dominantEmotion: recording.dominantEmotion,
                        emotionConfidence: recording.emotionConfidence,
                        presenceScore: recording.presenceScore,
                    }
                );

                if (generation.current !== version) return {};
                // Do not retain a large Blob or overwrite earlier attempts for this question.
                setRecordings(prev => [...prev, {
                    ...recording, videoBlob: undefined, videoUrl: result.videoUrl, recordingId: result.id,
                }]);

                // Return recordingId for async transcript updates
                return { recordingId: result.id };
            } catch (error) {
                console.error('Failed to upload recording:', error);
                // Report to Sentry — this is the exact failure that caused every web user's
                // recordings to vanish silently (Fabiana April 2026). Capture rich context so
                // the next recurrence is detected immediately.
                Sentry.captureException(error, {
                    tags: {
                        area: 'interview',
                        subsystem: 'save-recording',
                        platform: typeof window !== 'undefined' && 'electron' in window ? 'electron' : 'web',
                    },
                    extra: {
                        userId: user.id,
                        sessionId,
                        questionId: recording.questionId,
                        blobSize: recording.videoBlob?.size ?? 0,
                        hasTranscript: Boolean(recording.transcript),
                        duration: recording.duration,
                    },
                });
                // Let the interview page offer the original capture for download.
                return {};
            }
        } else {
            // Tracking gap: we had a user/session but no blob, or not signed in.
            // This branch is usually legitimate (skipped question) but we log a breadcrumb
            // so production traces surface any unexpected drops.
            Sentry.addBreadcrumb({
                category: 'interview',
                level: 'info',
                message: 'addRecording: no DB upload attempted',
                data: {
                    hasUser: Boolean(user),
                    hasSessionId: Boolean(sessionId),
                    hasBlob: Boolean(recording.videoBlob),
                    blobSize: recording.videoBlob?.size ?? 0,
                    questionId: recording.questionId,
                },
            });
            return {};
        }
    };

    const updateRecording = (recordingId: string, updates: Partial<Recording>) => {
        setRecordings(prev => prev.map(rec =>
            rec.recordingId === recordingId
                ? { ...rec, ...updates }
                : rec
        ));
    };

    const clearSession = () => {
        generation.current++;
        requestId.current = null;
        isCreatingSessionRef.current = false;
        setSessionFailed(false);
        setSessionType(null);
        setSessionContext('');
        setRecordings([]);
        setQuestions([]);
        setSessionId(null);
        try { sessionStorage.removeItem(resumeKey); } catch { /* Storage is optional. */ }
    };

    const repeatSession = (overrideConfig?: { type: string; context: string; questions: Question[] }) => {
        // Use override if provided (history page), otherwise use current context values (analysis page)
        const currentType = overrideConfig?.type ?? sessionType;
        const currentContext = overrideConfig?.context ?? sessionContext;
        const sourceQuestions = overrideConfig?.questions ?? questions;

        // CRITICAL: regenerate fresh UUIDs for each question. Without this,
        // createSession() re-inserts rows with the previous session's question
        // ids and hits a "duplicate key value violates unique constraint
        // questions_pkey" (23505) — which throws, leaves sessionId=null, and
        // silently drops every recording the user makes on the repeat run.
        // This is the second half of Fabiana's "no recordings" bug; the ref
        // reset below was only half the fix.
        const freshQuestions: Question[] = sourceQuestions.map((q) => ({
            ...q,
            id:
                typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                    ? crypto.randomUUID()
                    : `q-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        }));

        clearSession();

        // Immediately repopulate with the same config (but fresh question ids).
        // sessionId is now null → initSession useEffect will fire and create
        // a fresh DB session (the ref reset above ensures it runs).
        if (currentType) setSessionType(currentType);
        setSessionContext(currentContext);
        setQuestions(freshQuestions);
    };

    return (
        <InterviewContext.Provider value={{
            sessionType,
            setSessionType,
            sessionContext,
            setSessionContext,
            recordings,
            addRecording,
            updateRecording,
            clearSession,
            repeatSession,
            questions,
            setQuestions,
            user,
            sessionId,
            restoring,
            sessionFailed,
            retrySession: () => setSessionFailed(false),
        }}>
            {children}
        </InterviewContext.Provider>
    );
}

export function useInterview() {
    const context = useContext(InterviewContext);
    if (context === undefined) {
        throw new Error('useInterview must be used within an InterviewProvider');
    }
    return context;
}
