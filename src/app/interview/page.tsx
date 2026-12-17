'use client';

import { MAX_AUDIO_BYTES } from '@/utils/practiceLimits';
import { ANSWER_SECONDS, captureIssue, isAudioPath, recordingFormat } from '@/utils/recording';
import { apiFetch } from '@/utils/api';
import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import AnswerCoach from '@/components/AnswerCoach';
import { coachingContext } from '@/utils/coaching';
import { supabase } from '@/services/supabase';
import { coachingTip, sameQuestionTakes } from '@/utils/takes';
import Prompter from '@/components/Prompter';
import Controls from '@/components/Controls';
import ContextModal from '@/components/ContextModal';
import VideoFeed from '@/components/VideoFeed';
import type { EyeTrackingMetrics } from '@/services/faceTracker';
import { useInterview } from '@/context/InterviewContext';
import { useAuth } from '@/context/AuthContext';
import { useCameraStatus } from '@/context/CameraContext';
import { analyzeVideoFile } from '@/services/emotionAnalyzer';
import { calculatePresenceScore } from '@/services/videoAnalyzer';
import { analyzeSpeech, SpeechMetrics } from '@/services/speechAnalyzer';
import { completeSession } from '@/services/sessionManager';
import { trackEvent, AnalyticsEvents } from '@/utils/analytics';
import { toast } from 'sonner';
import * as Sentry from '@sentry/nextjs';

type CapturedTake = {
    blob: Blob; audioBlob: Blob; eyeTracking: EyeTrackingMetrics | null;
    interrupted: boolean; timestamp: number;
};

export default function InterviewPage() {
    const router = useRouter();
    const { addRecording, updateRecording, setQuestions, sessionType, sessionContext, questions, sessionId, recordings, restoring, sessionFailed, retrySession } = useInterview();
    const { user, loading: authLoading } = useAuth();
    const { cameraStatus, setCameraStatus } = useCameraStatus();
    const [audioOnly, setAudioOnly] = useState(false);
    const [preview, setPreview] = useState<'ask' | 'allowed' | 'browse'>('ask');

    const [retrying, setRetrying] = useState(false);
    const single = questions.length === 1 || (questions.length === 2 &&
        recordings.some(r => r.questionId === questions[0]?.id && coachingTip(r.coach?.improvements)?.followUp === questions[1]?.text));
    const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
    const [isRecording, setIsRecording] = useState(false);
    const [isContextModalOpen, setIsContextModalOpen] = useState(false);
    const [interviewContext, setInterviewContext] = useState('');
    const [isTranscribing, setIsTranscribing] = useState(false);
    const [recordingDuration, setRecordingDuration] = useState(0);
    const [sessionElapsed, setSessionElapsed] = useState(0); // Total session time in seconds
    const [countdown, setCountdown] = useState<number | null>(null); // Countdown before recording starts
    const [showExitDialog, setShowExitDialog] = useState(false);
    const [pendingExitPath, setPendingExitPath] = useState<string | null>(null);

    const [saving, setSaving] = useState(false);
    const [recovery, setRecovery] = useState<{ url: string; reason: string; extension: string; retry?: CapturedTake } | null>(null);
    const busy = isRecording || countdown !== null || saving || Boolean(recovery);
    const addingFollowUp = useRef(false);
    const addFollowUp = async (text: string) => {
        if (addingFollowUp.current || !sessionId || questions.length !== 1 || busy) return;
        addingFollowUp.current = true;
        setSaving(true);
        const question = { id: crypto.randomUUID(), text, type: 'challenge' as const, difficulty: 3 };
        try {
            const { error } = await supabase.from('questions').insert({
                id: question.id, session_id: sessionId, question_text: text,
                position: 1, question_type: question.type, difficulty: question.difficulty,
            });
            if (error) throw error;
            setQuestions([...questions, question]);
            setCameraStatus('loading');
            setAudioOnly(isAudioPath(sameQuestionTakes(recordings, questions[0].id).at(-1)?.videoUrl));
            setPreview('allowed');
            setCurrentQuestionIndex(1);
            setRecordingDuration(0);
            trackEvent('follow_up_started');
        } catch {
            toast.error('Couldn’t save the follow-up. Your original answer is still available.');
        } finally {
            addingFollowUp.current = false;
            setSaving(false);
        }
    };
    const busyRef = useRef(false);
    const savingRef = useRef(false);

    useEffect(() => { busyRef.current = busy; }, [busy]);
    useEffect(() => {
        if (recovery) return () => URL.revokeObjectURL(recovery.url);
    }, [recovery]);

    const recordingsCountRef = useRef(0);
    useEffect(() => {
        recordingsCountRef.current = recordings.length;
    }, [recordings]);

    // Track in-flight transcription → DB-update pipelines so we can:
    //   1. Warn the user with a beforeunload prompt if they try to close
    //      the tab while answers are still being saved.
    //   2. Await drainage on the FINAL question before navigating to
    //      /analysis, so the analysis page sees fully-hydrated rows.
    //
    // Counter is for the unload guard (synchronous read).
    // Promise array is for the navigation drain (async wait).
    const pendingTranscriptionsRef = useRef(0);
    const pendingDbUpdatesRef = useRef<Promise<void>[]>([]);

    const initialized = useRef<string | null>(null);
    useEffect(() => {
        if (!sessionId || restoring || initialized.current === sessionId || !questions.length) return;
        initialized.current = sessionId;
        const next = questions.findIndex(q => !recordings.some(r => r.questionId === q.id));
        setCurrentQuestionIndex(next < 0 ? questions.length - 1 : next);
    }, [restoring, sessionId, questions, recordings]);

    useEffect(() => {
        // Wait for auth to resolve before checking
        if (authLoading || restoring) return;
        // Auth guard: must be logged in to access the interview
        if (!user) {
            router.push('/');
            return;
        }
        if (!sessionType || questions.length === 0) {
            // Redirect if no session started or no questions generated
            router.push('/');
        }
    }, [authLoading, restoring, user, sessionType, questions, router]);

    // Session elapsed timer — tracks total time on the interview page
    useEffect(() => {
        const sessionTimer = setInterval(() => {
            setSessionElapsed(prev => prev + 1);
        }, 1000);
        return () => clearInterval(sessionTimer);
    }, []);

    // Warn before closing a tab with unsaved media or processing in flight.
    useEffect(() => {
        const handler = (e: BeforeUnloadEvent) => {
            if (busyRef.current || pendingTranscriptionsRef.current > 0) {
                e.preventDefault();
                // returnValue is the legacy way to trigger the prompt;
                // some browsers ignore custom strings and show a generic
                // "Leave site?" dialog regardless.
                e.returnValue = '';
                return '';
            }
        };
        window.addEventListener('beforeunload', handler);
        return () => window.removeEventListener('beforeunload', handler);
    }, []);

    // ── Browser back-button interception ────────────────────────────────────
    // Push a sentinel history entry on mount so the first browser-back press
    // fires a popstate event rather than immediately leaving the page.
    // Without this, popstate never fires on the first back-press in a Next.js SPA.
    useEffect(() => {
        window.history.pushState({ pitcht_interview: true }, '');

        const handlePopState = () => {
            if (busyRef.current) {
                window.history.pushState({ pitcht_interview: true }, '');
                return;
            }
            if (recordingsCountRef.current === 0) {
                // Re-push the sentinel to keep the user here, then show dialog.
                window.history.pushState({ pitcht_interview: true }, '');
                setShowExitDialog(true);
                setPendingExitPath('/');
            } else {
                // Has recordings — let them go; navigate home cleanly via SPA routing.
                router.push('/');
            }
        };

        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    // router from useRouter() is stable; recordingsCountRef is a ref — safe with []
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Recording timer effect
    useEffect(() => {
        let interval: NodeJS.Timeout | undefined;
        if (isRecording) {
            interval = setInterval(() => {
                setRecordingDuration(prev => prev + 1);
            }, 1000);
        }
        return () => {
            if (interval) clearInterval(interval);
        };
    }, [isRecording]);

    const currentQuestion = questions[currentQuestionIndex];

    // Helper function with retry logic and exponential backoff
    const withRetry = async <T,>(
        operation: () => Promise<T>,
        options: {
            maxAttempts?: number;
            initialDelayMs?: number;
            maxDelayMs?: number;
            onRetry?: (attempt: number, error: Error) => void;
        } = {}
    ): Promise<T> => {
        const {
            maxAttempts = 3,
            initialDelayMs = 2000,
            maxDelayMs = 10000,
            onRetry = () => {},
        } = options;

        let lastError: Error;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                return await operation();
            } catch (error) {
                lastError = error as Error;

                if (attempt < maxAttempts) {
                    // Exponential backoff: 2s, 4s, 8s
                    const delayMs = Math.min(
                        initialDelayMs * Math.pow(2, attempt - 1),
                        maxDelayMs
                    );

                    onRetry(attempt, lastError);

                    await new Promise(resolve => setTimeout(resolve, delayMs));
                }
            }
        }

        throw lastError!;
    };

    // Helper function to transcribe audio
    const transcribeRecording = async (audioBlob: Blob): Promise<{ transcript: string; duration?: number }> => {
        try {
            setIsTranscribing(true);

            if (audioBlob.size === 0 || audioBlob.size > MAX_AUDIO_BYTES) {
                toast.error('Your video was saved', {
                    description: audioBlob.size === 0 ? 'No audio was captured.' : 'The audio exceeds the 4 MB transcription limit. Try again from Analysis.',
                });
                return { transcript: '' };
            }

            // Wrap API call with retry logic
            const result = await withRetry(
                async () => {
                    // Create FormData with the audio-only file
                    const formData = new FormData();
                    const format = recordingFormat(audioBlob.type);
                    const audioFile = new File([audioBlob], 'speech.' + format.extension, { type: format.type });
                    formData.append('audio', audioFile);

                    // Optional: Add context as prompt for better accuracy
                    if (currentQuestion) {
                        formData.append('prompt', currentQuestion.text);
                    }

                    // Call transcribe API
                    const response = await apiFetch('/api/transcribe', {
                        method: 'POST',
                        body: formData,
                    });

                    if (!response.ok) {
                        const errorData = await response.json();
                        throw new Error(errorData.error || 'Transcription failed');
                    }

                    return await response.json();
                },
                {
                    maxAttempts: 3,
                    initialDelayMs: 2000,
                    onRetry: (attempt, error) => {
                        toast.info(`Retrying transcription... (Attempt ${attempt}/3)`, {
                            description: error.message,
                            duration: 2000,
                        });
                    },
                }
            );

            return {
                transcript: result.transcript,
                duration: result.duration,
            };
        } catch (error) {
            console.error('Error transcribing audio after retries:', error);

            // Show user-friendly error notification
            const errorMessage = error instanceof Error
                ? error.message
                : 'Failed to transcribe audio. Please try again.';

            toast.error('Transcription Failed', {
                description: `All retry attempts exhausted. ${errorMessage}`,
                duration: 7000,
            });

            return { transcript: '', duration: undefined };
        }
        // Note: Don't set isTranscribing(false) here - it's handled in the background promise handler
        // after the database update completes (line 405) or fails (line 448)
    };

    // Helper function to generate AI feedback
    const generateAIFeedback = async (
        recordingId: string,
        questionText: string,
        transcript: string,
        duration: number,
        speechMetrics: SpeechMetrics,
        videoMetrics?: {
            eyeContactPercentage?: number;
            gazeStability?: number;
            dominantEmotion?: string;
            emotionConfidence?: number;
            presenceScore?: number;
        }
    ): Promise<void> => {
        try {
            // Get auth token for the API call
            const { supabase: supabaseClient } = await import('@/services/supabase');
            const { data: { session } } = await supabaseClient.auth.getSession();

            if (!user || session?.user.id !== user.id) return;

            const previous = sameQuestionTakes(recordings, currentQuestion.id).at(-1);
            // Call feedback API
            const response = await apiFetch('/api/generate-feedback', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(session?.access_token ? { 'Authorization': `Bearer ${session.access_token}` } : {}),
                },
                body: JSON.stringify({
                    sessionType: sessionType,
                    questionText: questionText,
                    transcript: transcript,
                    context: coachingContext(sessionContext, interviewContext,
                        previous?.transcript, coachingTip(previous?.coach?.improvements)?.suggestion),
                    duration: duration,
                    wordsPerMinute: speechMetrics.wordsPerMinute,
                    fillerWordCount: speechMetrics.fillerWordCount,
                    clarityScore: speechMetrics.clarityScore,
                    pacingScore: speechMetrics.pacingScore,
                    eyeContactPercentage: videoMetrics?.eyeContactPercentage,
                    dominantEmotion: videoMetrics?.dominantEmotion,
                    presenceScore: videoMetrics?.presenceScore,
                }),
            });

            if (!response.ok) {
                throw new Error('Failed to generate feedback');
            }

            const feedback = await response.json();

            // Save to analyses table. Idempotency guard (audit finding N3): the
            // analysis page can independently generate+save for the same
            // recording, so skip if a row already exists and tolerate a
            // concurrent-writer unique violation (23505) once the unique index
            // is applied in prod (scripts/audit-fix-analyses-dedup.sql).
            const { supabase } = await import('@/services/supabase');
            const { data: existing } = await supabase
                .from('analyses')
                .select('id')
                .eq('recording_id', recordingId)
                .limit(1);

            if (existing && existing.length > 0) {
                return;
            }

            const { error } = await supabase
                .from('analyses')
                .insert({
                    recording_id: recordingId,
                    overall_score: feedback.overallScore,
                    content_score: feedback.contentScore,
                    communication_score: feedback.communicationScore,
                    delivery_score: feedback.deliveryScore,
                    summary: feedback.summary,
                    communication_patterns: feedback.communicationPatterns,
                    strengths: feedback.strengths,
                    improvements: feedback.improvements,
                    next_steps: feedback.nextSteps,
                });

            if (error && error.code !== '23505') {
                console.error('Failed to save feedback to database:', error);
                throw error;
            }
            updateRecording(recordingId, { coach: feedback });
        } catch (error) {
            console.error('Error generating AI feedback:', error);
            toast.error('Feedback Generation Failed', {
                description: 'Could not generate AI coaching. You can retry from the analysis page.',
                duration: 5000,
            });
            // Don't throw - this is a non-critical enhancement
        }
    };

    const finishingRef = useRef(false);
    const finish = async (lastQuestionId?: string) => {
        if (!sessionId || finishingRef.current) return;
        finishingRef.current = true;
        setSaving(true);
        try {
            if (pendingTranscriptionsRef.current) {
                toast.info('Finishing your saved answers…');
                await Promise.race([
                    Promise.allSettled([...pendingDbUpdatesRef.current]),
                    new Promise<void>(resolve => setTimeout(resolve, 30000)),
                ]);
            }
            await completeSession(sessionId);
            const answered = new Set(recordings.map(r => r.questionId));
            if (lastQuestionId) answered.add(lastQuestionId);
            trackEvent(AnalyticsEvents.SESSION_COMPLETED, {
                questions_answered: answered.size, mode: single ? 'single' : 'mock',
            });
            router.push('/analysis?sessionId=' + sessionId);
        } catch (error) {
            Sentry.captureException(error, { tags: { area: 'interview', subsystem: 'complete-session' } });
            toast.error('Your answers are saved. Please try Finish again to complete this session.');
        } finally {
            finishingRef.current = false;
            setSaving(false);
        }
    };

    const stopAndSave = async (interrupted = false, previous?: CapturedTake) => {
        if (savingRef.current || finishingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        setIsRecording(false);
        let captured: Blob | undefined;
        try {
            // @ts-expect-error -- window.stopRecording injected by VideoFeed component
            const capture: CapturedTake = previous ?? { ...await window.stopRecording(), interrupted, timestamp: Date.now() };
            const { blob, audioBlob, eyeTracking } = capture;
            captured = blob;

            const issue = captureIssue(blob.size, audioOnly);
            if (issue) {
                if (blob.size) setRecovery({ extension: recordingFormat(blob.type).extension, url: URL.createObjectURL(blob), reason: issue });
                else toast.error(issue);
                return;
            }

            // Older desktop clients expose a native save hook. Only persist the account copy.
            // Read emotion snapshot from the in-browser FaceTrackerService.
            // Works identically on web and Electron — no external service.
            let emotionData: Awaited<ReturnType<typeof analyzeVideoFile>> = null;
            try {
                if (!audioOnly) emotionData = await analyzeVideoFile(blob);
            } catch (error) {
                console.error('Emotion read failed:', error);
            }

            // Combine eye-contact + emotion into a single presence score
            let presenceScore: number | undefined;
            if (eyeTracking && emotionData) {
                presenceScore = calculatePresenceScore(
                    eyeTracking.eyeContactPercentage,
                    emotionData.dominantEmotion,
                    emotionData.confidence
                );
            }

            // Persist to Supabase via InterviewContext.addRecording — this
            // uploads the video blob to Storage AND inserts the recordings
            // row. Transcript + speech metrics are filled in below once
            // the /api/transcribe call resolves.
            let savedRecordingId: string | undefined;
            if (currentQuestion) {
                const recording = await addRecording({
                    questionId: currentQuestion.id,
                    questionText: currentQuestion.text,
                    timestamp: capture.timestamp,
                    transcript: undefined,
                    duration: recordingDuration,
                    videoBlob: blob,
                    wordsPerMinute: undefined,
                    fillerWordCount: undefined,
                    clarityScore: undefined,
                    pacingScore: undefined,
                    eyeContactPercentage: eyeTracking?.eyeContactPercentage,
                    gazeStability: eyeTracking?.gazeStability,
                    dominantEmotion: emotionData?.dominantEmotion,
                    emotionConfidence: emotionData?.confidence,
                    presenceScore,
                });

                savedRecordingId = recording?.recordingId;

                // Background transcription → DB update → AI feedback pipeline.
                // Only runs if we have a DB row to update.
                if (savedRecordingId) {
                    updateRecording(savedRecordingId, { processing: true });
                    const transcriptionPromise = transcribeRecording(audioBlob);
                    // Capture in a const so TS narrows inside the async callback
                    const recordingIdForPipeline: string = savedRecordingId;
                    pendingTranscriptionsRef.current += 1;
                    const dbUpdatePromise: Promise<void> = transcriptionPromise.then(async ({ transcript, duration }) => {
                        if (!transcript || !duration) return;

                        const speechMetrics = analyzeSpeech(transcript, duration);
                        try {
                            const { supabase: sb } = await import('@/services/supabase');
                            const updateData = {
                                transcript: transcript || null,
                                duration: Math.round(duration),
                                words_per_minute: speechMetrics.wordsPerMinute !== undefined ? Math.max(0, Math.min(400, Math.round(speechMetrics.wordsPerMinute))) : null,
                                filler_word_count: speechMetrics.fillerWordCount !== undefined ? Math.max(0, Math.round(speechMetrics.fillerWordCount)) : null,
                                clarity_score: speechMetrics.clarityScore !== undefined ? Math.max(0, Math.min(100, Math.round(speechMetrics.clarityScore))) : null,
                                pacing_score: speechMetrics.pacingScore !== undefined ? Math.max(0, Math.min(100, Math.round(speechMetrics.pacingScore))) : null,
                            };

                            const { error } = await sb
                                .from('recordings')
                                .update(updateData)
                                .eq('id', recordingIdForPipeline)
                                .select();

                            if (error) throw error;

                            setIsTranscribing(false);

                            updateRecording(recordingIdForPipeline, {
                                transcript,
                                duration,
                                ...speechMetrics,
                            });

                            await generateAIFeedback(
                                recordingIdForPipeline,
                                currentQuestion.text,
                                transcript,
                                duration,
                                speechMetrics,
                                {
                                    eyeContactPercentage: eyeTracking?.eyeContactPercentage,
                                    gazeStability: eyeTracking?.gazeStability,
                                    dominantEmotion: emotionData?.dominantEmotion,
                                    emotionConfidence: emotionData?.confidence,
                                    presenceScore,
                                }
                            );
                        } catch (error) {
                            console.error('Error updating recording:', error);
                            Sentry.captureException(error, {
                                tags: { area: 'interview', subsystem: 'transcript-db-update' },
                                extra: { recordingId: recordingIdForPipeline, sessionId },
                            });
                            setIsTranscribing(false);
                            toast.error('Failed to save transcript', {
                                description: 'Your recording was saved but the transcript could not be stored. Try again from the analysis page.',
                                duration: 7000,
                            });
                        }
                    }).catch((error) => {
                        console.error('Background transcription failed:', error);
                        Sentry.captureException(error, {
                            tags: { area: 'interview', subsystem: 'transcription' },
                            extra: { recordingId: savedRecordingId, sessionId },
                        });
                        setIsTranscribing(false);
                        toast.error('Processing Failed', {
                            description: 'Your answer could not be processed. Data has been saved for retry.',
                            duration: 7000,
                        });
                    }).finally(() => {
                        updateRecording(recordingIdForPipeline, { processing: false });
                        // Always clear the transcribing indicator, regardless of
                        // outcome. The .then() above can early-return on an empty
                        // transcript WITHOUT throwing (so .catch never fires),
                        // which previously left the "Transcribing…" badge stuck
                        // for the rest of the session. finally is the only path
                        // hit by every outcome (success, empty, error, throw).
                        setIsTranscribing(false);
                        // Decrement the in-flight counter regardless of outcome.
                        // Both the unload guard and the final-question drain rely
                        // on this hitting zero when the pipeline is fully done.
                        pendingTranscriptionsRef.current = Math.max(0, pendingTranscriptionsRef.current - 1);
                    });
                    pendingDbUpdatesRef.current.push(dbUpdatePromise);
                }
            }

            if (!savedRecordingId) {
                setRecovery({
                    extension: recordingFormat(blob.type).extension, url: URL.createObjectURL(blob),
                    reason: 'We couldn’t confirm the save. Check your connection and try again with this same take.',
                    retry: capture,
                });
                return;
            }
            captured = undefined;

            trackEvent('answer_saved', {
                media: audioOnly ? 'audio' : 'video',
                mode: single ? 'single' : 'mock',
                take: sameQuestionTakes(recordings, currentQuestion.id).length + 1,
            });
            if (single) {
                setRetrying(false);
                return;
            }
            if (interrupted) {
                setPreview('ask');
                toast.info('Recording stopped when you left the tab. Your answer is saved.');
                return;
            }
            if (currentQuestionIndex < questions.length - 1) {
                setCurrentQuestionIndex(prev => prev + 1);
            } else {
                await finish(currentQuestion.id);
            }
        } catch (error) {
            Sentry.captureException(error, { tags: { area: 'interview', subsystem: 'capture' } });
            if (captured?.size) {
                setRecovery({ extension: captured.type.includes('mp4') ? (audioOnly ? 'm4a' : 'mp4') : 'webm', url: URL.createObjectURL(captured), reason: 'An error interrupted saving this answer.' });
            } else {
                toast.error('Could not finish this answer. Check device access and try again.');
            }
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    // A background tab must never start capture or consume a session.
    useEffect(() => {
        const onHidden = () => {
            if (!document.hidden) return;
            setCountdown(null);
            if (isRecording) void stopAndSave(true);
        };
        document.addEventListener('visibilitychange', onHidden);
        return () => document.removeEventListener('visibilitychange', onHidden);
    });

    const handleToggleRecording = () => {
        if (isRecording) void stopAndSave();
        else if (!busy && sessionId && cameraStatus === 'ready') setCountdown(3);
    };

    useEffect(() => {
        if (countdown === null) return;
        const timer = setTimeout(() => {
            if (document.hidden) { setCountdown(null); return; }
            if (countdown > 1) {
                setCountdown(countdown - 1);
                return;
            }
            setCountdown(null);
            try {
                // @ts-expect-error -- window.startRecording injected by VideoFeed component
                window.startRecording();
                setRecordingDuration(0);
                setIsRecording(true);
            } catch {
                toast.error('Could not start recording. Check your selected recording devices.');
            }
        }, 1000);
        return () => clearTimeout(timer);
    }, [countdown]);

    useEffect(() => {
        if (!isRecording || recordingDuration < ANSWER_SECONDS) return;
        const timer = setTimeout(() => void stopAndSave(), 0);
        return () => clearTimeout(timer);
    });

    const handlePreviousQuestion = () => {
        if (busy) return;
        // Go back to previous question if not on first question
        if (currentQuestionIndex > 0) {
            setCurrentQuestionIndex(prev => prev - 1);
        }
    };

    const handleNextQuestion = async () => {
        if (busy) return;

        // Skip current question
        if (currentQuestionIndex < questions.length - 1) {
            setCurrentQuestionIndex(prev => prev + 1);
        } else {
            // Guard: if the user reaches the end without recording anything, handle
            // based on whether they're in skip mode or just haven't recorded yet.
            if (recordings.length === 0) {
                if (cameraStatus === 'skipped') {
                    // User intentionally browsed in read-only mode — go home quietly.
                    router.push('/');
                } else {
                    // Show confirmation dialog (session won't be consumed).
                    setShowExitDialog(true);
                    setPendingExitPath('/');
                }
                return;
            }
            await finish();
        }
    };

    const handleBack = () => {
        if (busy) return;
        // In skip mode the user intentionally chose not to record — go home silently.
        // Otherwise show the "no recordings" confirmation if they haven't recorded yet.
        if (recordings.length === 0 && cameraStatus !== 'skipped') {
            setShowExitDialog(true);
            setPendingExitPath('/');
        } else {
            router.push('/');
        }
    };

    if (authLoading || restoring || !user || !sessionType || !currentQuestion) return null;
    if (sessionFailed) {
        return (
            <main className="min-h-screen grid place-items-center bg-black text-white p-6">
                <div role="alert" className="max-w-sm rounded-2xl border border-white/20 bg-white/10 p-6">
                    <h1 className="text-xl font-semibold">Couldn&apos;t start your session</h1>
                    <p className="my-4 text-white/80">Your free session count is unchanged. Check your connection and try again.</p>
                    <button onClick={retrySession} className="bg-white text-black px-4 py-2 rounded-full">Try again</button>
                    <button onClick={() => router.push('/')} className="px-4 py-2 rounded-full">Back to setup</button>
                </div>
            </main>
        );
    }

    const takes = sameQuestionTakes(recordings, currentQuestion.id);
    if (single && takes.length && !retrying && !recovery) {
        return <AnswerCoach key={takes[takes.length - 1].recordingId} question={currentQuestion.text}
            onFollowUp={questions.length === 1 ? addFollowUp : undefined}
            takes={takes} saving={saving} onFinish={() => void finish()}
            onRetry={() => {
                trackEvent('take_retry_started', { prior_takes: takes.length });
                setRecordingDuration(0);
                setCameraStatus('loading');
                setAudioOnly(isAudioPath(takes.at(-1)?.videoUrl));
                setPreview('allowed');
                setRetrying(true);
            }} />;
    }

    if (preview === 'ask') {
        return (
            <main className="grid min-h-dvh place-items-center bg-gradient-to-b from-slate-900 to-zinc-950 px-5 py-10 text-white">
                <section className="max-w-lg space-y-5 rounded-3xl border border-white/20 bg-white/10 p-6 shadow-xl backdrop-blur-xl sm:p-9">
                    <p className="text-sm font-medium text-sky-200">{single ? 'One question' : 'Full practice'} · Before you record</p>
                    <h1 className="text-2xl font-semibold leading-snug">{currentQuestion.text}</h1>
                    <p className="text-sm leading-6 text-white/80">Choose camera and mic for video, or microphone only for voice practice. Your selected devices turn on for preview. Recording begins only after you press Start recording and the three-second countdown ends.</p>
                    <p className="text-sm leading-6 text-white/80">Pitcht saves each recorded answer for replay and AI coaching. Switching tabs stops recording and tries to save the answer. You can resume later.</p>
                    <button disabled={!sessionId} onClick={() => { setAudioOnly(false); setCameraStatus('loading'); setPreview('allowed'); }}
                        className="w-full rounded-full bg-white px-5 py-3 font-semibold text-black disabled:opacity-60">
                        {sessionId ? 'Preview camera and mic' : 'Saving your questions…'}
                    </button>
                    <button disabled={!sessionId} onClick={() => { setAudioOnly(true); setCameraStatus('loading'); setPreview('allowed'); }}
                        className="w-full rounded-full border border-sky-200/50 bg-sky-200/10 px-5 py-3 font-semibold text-sky-100 disabled:opacity-60">
                        Use microphone only
                    </button>
                    <div className="flex flex-wrap justify-between gap-3 text-sm text-white/85">
                        <button onClick={() => router.push('/')} className="min-h-10">Back home</button>
                        <button onClick={() => { setCameraStatus('skipped'); setPreview('browse'); }} className="min-h-10 underline underline-offset-4">Browse without recording</button>
                    </div>
                </section>
            </main>
        );
    }

    return (
        <main className="relative w-full h-full min-h-dvh overflow-hidden">
            {preview === 'allowed' && <VideoFeed audioOnly={audioOnly} onChangeMode={() => setPreview('ask')} />}

            {recovery && (
                <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
                    <section role="alertdialog" aria-modal="true" aria-labelledby="unsaved-answer" className="w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-3xl bg-zinc-950/95 sm:bg-white/10 border border-white/20 p-6 text-white shadow-xl">
                        <h2 id="unsaved-answer" className="text-xl font-semibold">Keep a copy of your answer</h2>
                        <p className="my-3 text-sm text-white/85">{recovery.reason}</p>
                        <p className="mb-5 text-sm text-white/80">Download this recording before closing the tab or discarding the local copy.</p>
                        {recovery.retry && <button onClick={() => {
                            const take = recovery.retry;
                            if (!take || savingRef.current) return;
                            setRecovery(null);
                            void stopAndSave(take.interrupted, take);
                        }} className="mb-3 w-full rounded-full bg-white py-3 font-semibold text-black">Retry saving this take</button>}
                        <a href={recovery.url} download={`pitcht-answer-${currentQuestionIndex + 1}.${recovery.extension}`} className="block rounded-full bg-white py-3 text-center font-semibold text-black">Download recording</a>
                        <button onClick={() => setRecovery(null)} className="mt-3 w-full rounded-full bg-white/10 py-3 text-sm font-medium">Discard local copy and go back</button>
                    </section>
                </div>
            )}

            {/* Countdown Overlay */}
            {countdown !== null && (
                <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
                    <div className="text-center">
                        <div className="text-9xl font-bold text-white animate-pulse">
                            {countdown}
                        </div>
                        <p className="text-xl text-white/80 mt-4">Get ready...</p>
                    </div>
                </div>
            )}

            {cameraStatus === 'skipped' && (
                <button className="absolute top-24 left-1/2 z-40 -translate-x-1/2 whitespace-nowrap rounded-full bg-white px-5 py-3 text-sm font-medium text-black"
                    onClick={() => { setCameraStatus('loading'); setPreview('ask'); }}>
                    Set up camera and mic
                </button>
            )}

            {/* Session Timeout Warning — shown at 25 min, urgent at 30 min */}
            {sessionElapsed >= 1500 && (
                <div className={`absolute top-0 left-0 right-0 z-40 flex items-center justify-center gap-3 px-6 py-2.5 pointer-events-none ${
                    sessionElapsed >= 1800
                        ? 'bg-red-600/40 border-b border-red-500/50'
                        : 'bg-amber-500/30 border-b border-amber-500/40'
                }`}>
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={sessionElapsed >= 1800 ? 'text-red-300' : 'text-amber-300'}>
                        <circle cx="12" cy="12" r="10"></circle>
                        <polyline points="12 6 12 12 16 14"></polyline>
                    </svg>
                    <span className={`text-xs font-semibold tracking-wide ${sessionElapsed >= 1800 ? 'text-red-100' : 'text-amber-100'}`}>
                        {sessionElapsed >= 1800
                            ? 'Session is 30+ minutes — consider wrapping up to avoid upload issues'
                            : 'Session approaching 30 minutes — plan to finish up soon'}
                    </span>
                </div>
            )}

            {/* Navigation & Tools */}
            <div className="absolute top-4 left-3 right-3 sm:top-6 sm:left-6 sm:right-6 z-30 flex flex-wrap gap-y-2 justify-between items-start pointer-events-none">
                {/* Left side: Back Button + Recording Timer + Transcribing Indicator */}
                <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-3">
                    <button
                        onClick={handleBack}
                        className="flex items-center justify-center w-10 h-10 rounded-full bg-white/10 backdrop-blur-xl border border-white/20 text-white hover:bg-white/20 transition-all"
                        aria-label="Go back"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="15 18 9 12 15 6"></polyline>
                        </svg>
                    </button>

                    {/* Recording Timer */}
                    {isRecording && (
                        <div className="flex items-center gap-2 bg-red-500/20 px-3 py-1.5 rounded-full border border-red-500/30 backdrop-blur-md">
                            <div className="w-1.5 h-1.5 bg-red-500 rounded-full animate-pulse" />
                            <span className="text-red-100 text-[10px] font-mono font-semibold tracking-wide">
                                {Math.floor(recordingDuration / 60)}:{(recordingDuration % 60).toString().padStart(2, '0')}
                            </span>
                        </div>
                    )}

                    {/* Give the speaker time to finish before the automatic stop. */}
                    {isRecording && recordingDuration >= ANSWER_SECONDS - 45 && recordingDuration < ANSWER_SECONDS - 15 && (
                        <div className="flex items-center gap-2 bg-yellow-500/20 px-3 py-1.5 rounded-full border border-yellow-500/30 backdrop-blur-md">
                            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-yellow-300">
                                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                                <line x1="12" y1="9" x2="12" y2="13"></line>
                                <line x1="12" y1="17" x2="12.01" y2="17"></line>
                            </svg>
                            <span className="text-yellow-100 text-[10px] font-mono font-semibold tracking-wide">
                                {ANSWER_SECONDS - recordingDuration}s left
                            </span>
                        </div>
                    )}

                    {isRecording && recordingDuration >= ANSWER_SECONDS - 15 && (
                        <div className="flex items-center gap-2 bg-red-600/30 px-3 py-1.5 rounded-full border border-red-500/50 backdrop-blur-md animate-pulse">
                            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-red-300">
                                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                                <line x1="12" y1="9" x2="12" y2="13"></line>
                                <line x1="12" y1="17" x2="12.01" y2="17"></line>
                            </svg>
                            <span className="text-red-200 text-[10px] font-mono font-semibold tracking-wide">
                                Saving in {Math.max(0, ANSWER_SECONDS - recordingDuration)}s
                            </span>
                        </div>
                    )}

                    {/* Transcription Status Indicator */}
                    {isTranscribing && (
                        <div className="flex items-center gap-2 bg-blue-500/20 px-3 py-1.5 rounded-full border border-blue-500/30 backdrop-blur-md">
                            <div className="w-3 h-3 border-2 border-blue-300/30 border-t-blue-300 rounded-full animate-spin"></div>
                            <span className="text-blue-100 text-[10px] font-mono font-semibold tracking-wide">
                                Transcribing...
                            </span>
                        </div>
                    )}

                </div>

                {/* Question Counter */}
                <div className="pointer-events-auto bg-white/10 backdrop-blur-xl border border-white/20 shadow-xl rounded-full px-2 sm:px-4 py-2">
                    <span className="text-white/80 font-medium text-sm">
                        Question {currentQuestionIndex + 1} / {questions.length}
                    </span>
                </div>

                {recordings.length > 0 && !busy && (
                    <button onClick={() => void finish()} className="pointer-events-auto rounded-full bg-white px-3 py-2 text-sm font-semibold text-black">
                        Finish ({recordings.length})
                    </button>
                )}
                {/* Filters / Context Button */}
                <button
                    aria-label="Add coaching context"
                    onClick={() => setIsContextModalOpen(true)}
                    className="pointer-events-auto flex items-center justify-center w-10 h-10 rounded-full bg-white/10 backdrop-blur-xl border border-white/20 text-white hover:bg-white/20 transition-all"
                >
                    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="4" y1="21" x2="4" y2="14"></line>
                        <line x1="4" y1="10" x2="4" y2="3"></line>
                        <line x1="12" y1="21" x2="12" y2="12"></line>
                        <line x1="12" y1="8" x2="12" y2="3"></line>
                        <line x1="20" y1="21" x2="20" y2="16"></line>
                        <line x1="20" y1="12" x2="20" y2="3"></line>
                        <line x1="1" y1="14" x2="7" y2="14"></line>
                        <line x1="9" y1="8" x2="15" y2="8"></line>
                        <line x1="17" y1="16" x2="23" y2="16"></line>
                    </svg>
                </button>
            </div>

            <Prompter
                question={currentQuestion.text}
                isRecording={isRecording}
                recordingDuration={recordingDuration}
            />

            <p role="status" className="absolute bottom-1.5 left-1/2 -translate-x-1/2 z-20 w-[96%] max-w-xl rounded-xl bg-black/70 px-2 py-1 text-center text-[11px] leading-tight text-white">
                {saving ? 'Saving your answer…' : !sessionId ? 'Preparing your session…' :
                    preview === 'browse' ? 'Browsing only. Your camera and microphone are off.' :
                    audioOnly ? 'Camera off. Pitcht saves your audio and transcript for AI coaching. Answers stop at 3 min 30 sec.' :
                    'Pitcht saves your video, audio and transcript for AI coaching. Answers stop at 3 min 30 sec.'}
            </p>
            <Controls
                isRecording={isRecording}
                onToggleRecording={handleToggleRecording}
                onPreviousQuestion={handlePreviousQuestion}
                single={single}
                onNextQuestion={handleNextQuestion}
                currentQuestionIndex={currentQuestionIndex}
                recordingDuration={recordingDuration}
                isTranscribing={busy}
                recordingDisabled={!isRecording && (busy || cameraStatus !== 'ready' || !sessionId)}
            />

            <ContextModal
                isOpen={isContextModalOpen}
                onClose={() => setIsContextModalOpen(false)}
                onSave={setInterviewContext}
                initialContext={interviewContext}
            />

            {/* Exit Without Recording Dialog */}
            {showExitDialog && (
                <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
                    <div className="relative w-full max-w-md mx-4 max-h-[90dvh] overflow-y-auto bg-zinc-950/95 sm:bg-white/10 backdrop-blur-xl border border-white/20 shadow-2xl rounded-3xl p-8 animate-in fade-in zoom-in duration-200">
                        {/* Icon */}
                        <div className="flex items-center justify-center w-14 h-14 rounded-full bg-amber-400/20 border border-amber-400/30 mx-auto mb-5">
                            <svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-amber-300">
                                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                                <line x1="12" y1="9" x2="12" y2="13"></line>
                                <line x1="12" y1="17" x2="12.01" y2="17"></line>
                            </svg>
                        </div>

                        {/* Title */}
                        <h2 className="text-xl font-bold text-white text-center mb-2">
                            Leave without recording?
                        </h2>

                        {/* Body */}
                        <p className="text-white/70 text-sm text-center leading-relaxed mb-7">
                            You haven&apos;t recorded any answers yet. Record at least one answer to get AI feedback on your interview skills.
                        </p>

                        {/* Actions */}
                        <div className="flex flex-col gap-3">
                            <button
                                onClick={() => setShowExitDialog(false)}
                                className="w-full py-3 rounded-2xl text-sm font-bold text-black bg-white hover:bg-white/90 transition-colors shadow-lg"
                            >
                                Go Back &amp; Record
                            </button>
                            <button
                                onClick={() => {
                                    setShowExitDialog(false);
                                    if (pendingExitPath) router.push(pendingExitPath);
                                }}
                                className="w-full py-3 rounded-2xl text-sm font-semibold text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                            >
                                Leave Anyway
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </main>
    );
}
