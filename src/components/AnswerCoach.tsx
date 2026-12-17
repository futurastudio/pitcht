'use client';

import { isAudioPath } from '@/utils/recording';
import TakeChanges from './TakeChanges';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { Recording } from '@/context/InterviewContext';
import { supabase } from '@/services/supabase';
import { trackEvent } from '@/utils/analytics';
import { takeTipTime } from '@/utils/measurement';
import { coachingTip } from '@/utils/takes';
import { RotateCcw, Check, Play } from 'lucide-react';

function Take({ take, index }: { take: Recording; index: number }) {
    const [replay, setReplay] = useState('');
    const [failed, setFailed] = useState(false);
    async function play() {
        if (!take.videoUrl) return;
        setFailed(false);
        try {
            const { data, error } = await supabase.storage.from('recordings').createSignedUrl(take.videoUrl, 300);
            if (error || !data?.signedUrl) throw new Error();
            setReplay(data.signedUrl);
        } catch { setFailed(true); }
    }
    return (
        <article className="min-w-0 rounded-2xl border border-white/15 bg-white/[0.06] p-5">
            <div className="flex items-center justify-between gap-3">
                <h3 className="font-semibold">Take {index}</h3>
                {take.videoUrl && !replay && <button onClick={play} className="flex items-center gap-1 text-sm text-sky-200">
                    <Play size={14} /> Replay
                </button>}
            </div>
            {replay && isAudioPath(take.videoUrl) && <audio controls className="mt-3 w-full" src={replay} onError={() => { setFailed(true); setReplay(''); }} />}
            {replay && !isAudioPath(take.videoUrl) && <video controls playsInline className="mt-3 w-full rounded-xl" src={replay} onError={() => { setFailed(true); setReplay(''); }} />}
            {failed && <p role="alert">Replay unavailable. Try again.</p>}
            <p className="mt-2 text-xs text-white/65">{take.wordsPerMinute ?? '—'} words/min · {take.fillerWordCount ?? '—'} possible fillers</p>
            <p className="mt-4 max-h-56 overflow-auto whitespace-pre-wrap text-sm leading-6 text-white/90 [overflow-wrap:anywhere]">{take.transcript || (take.processing ? 'Transcribing…' : 'Transcript unavailable')}</p>
            {take.coach?.summary && <p className="mt-4 border-t border-white/10 pt-3 text-sm text-sky-100">{take.coach.summary}</p>}
        </article>
    );
}

type Props = {
    question: string;
    takes: Recording[];
    onRetry: () => void;
    onFinish: () => void;
    onFollowUp?: (text: string) => void;
    saving: boolean;
};

export default function AnswerCoach({ question, takes, onRetry, onFinish, onFollowUp, saving }: Props) {
    const latest = takes[takes.length - 1];
    const tip = coachingTip(latest.coach?.improvements);
    const [compare, setCompare] = useState(false);
    const viewed = useRef(false);
    useEffect(() => {
        if (!latest.coach || viewed.current) return;
        viewed.current = true;
        trackEvent('coaching_viewed', {
            take: takes.length, seconds: latest.feedbackWaitSeconds, seconds_to_tip: takes.length === 1 ? takeTipTime() : undefined,
            has_evidence: Boolean(tip?.evidence), has_follow_up: Boolean(tip?.followUp && onFollowUp),
        });
    }, [latest, takes.length, tip, onFollowUp]);

    return (
        <main className="min-h-dvh bg-gradient-to-b from-slate-900 to-zinc-950 px-5 py-9 text-white sm:py-14">
            <div className="mx-auto max-w-3xl space-y-6">
                <div className="flex items-center justify-between text-sm text-white/75">
                    <span>Pitcht · One question</span>
                    <span className="flex items-center gap-2 text-emerald-200"><Check size={16} /> Take {takes.length} saved</span>
                </div>
                <h1 className="text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">{question}</h1>
                <TakeChanges transcripts={takes.map(t => t.transcript)}
                    goal={coachingTip(takes[takes.length - 2]?.coach?.improvements)?.suggestion} />
                <section aria-live="polite" className="rounded-3xl border border-sky-200/25 bg-sky-200/10 p-6 backdrop-blur-xl">
                    {tip ? <>
                        <h2 className="text-xs font-semibold uppercase tracking-widest text-sky-200">Try this on your next take</h2>
                        {tip.evidence && <blockquote className="mt-3 border-l-2 border-sky-300/60 pl-3 text-sm text-white/80">“{tip.evidence}”</blockquote>}
                        <p className="my-3 text-xl leading-snug">{tip.suggestion}</p>
                        {tip.example && <details className="my-4 text-sm text-sky-100">
                            <summary className="cursor-pointer">See a way to start</summary>
                            <p className="mt-2 leading-relaxed">{tip.example}</p>
                        </details>}
                        {latest.coach?.strengths?.[0]?.detail && <p className="text-sm text-white/80"><strong>Keep doing this. </strong>{latest.coach.strengths[0].detail}</p>}
                    </> : latest.processing ? (latest.transcript ? 'Choosing one change for your next take…' : 'Transcribing your answer…') :
                        latest.coach?.summary || 'Coaching is unavailable for this take. Your recording is saved. Finish to retry processing in the review.'}
                </section>
                <div className="flex flex-wrap gap-3">
                    <button disabled={saving} className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-sm font-semibold text-black disabled:opacity-50" onClick={onRetry}>
                        <RotateCcw size={16} /> Retry same question
                    </button>
                    <button disabled={saving} className="rounded-full border border-white/25 px-5 py-3 text-sm font-semibold disabled:opacity-50" onClick={onFinish}>{saving ? 'Saving…' : 'Finish & review'}</button>
                </div>
                <p className="text-sm text-white/70">All takes count as one session when you finish. A retry or follow-up turns your {isAudioPath(latest.videoUrl) ? 'microphone' : 'camera and microphone'} back on for preview. You can return from History.</p>
                {tip?.followUp && onFollowUp && <aside className="rounded-2xl border border-white/15 p-5">
                    <p className="mb-2 text-xs uppercase tracking-widest text-sky-200">Optional follow-up</p>
                    <p>{tip.followUp}</p>
                    <button disabled={saving} onClick={() => onFollowUp(tip.followUp!)} className="mt-3 text-sm font-medium text-sky-200 underline underline-offset-4">Answer follow-up in this session</button>
                </aside>}
                {takes.length > 1 && <button aria-expanded={compare} className="text-sky-200 underline underline-offset-4" onClick={() => {
                    if (!compare) trackEvent('takes_compared', { takes: takes.length });
                    setCompare(!compare);
                }}>{compare ? 'Show latest take' : 'Compare first and latest takes'}</button>}
                <section className={compare ? 'grid gap-4 sm:grid-cols-2' : ''}>
                    {compare && <Take key={takes[0].recordingId} take={takes[0]} index={1} />}
                    <Take key={latest.recordingId} take={latest} index={takes.length} />
                </section>
                <Link href="/" className="inline-block text-sm text-white/75 underline underline-offset-4">Save for later</Link>
            </div>
        </main>
    );
}
