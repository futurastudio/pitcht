import { isAudioPath } from '@/utils/recording';

type Measures = {
    path?: string | null;
    duration?: number | null;
    wpm?: number | null;
    hesitations?: number | null;
    gaze?: number | null;
};

export function PracticeMeasures({ path, duration, wpm, hesitations, gaze }: Measures) {
    const audio = isAudioPath(path);
    const seconds = duration && duration > 0 ? Math.round(duration) : undefined;
    return (
        <section className="space-y-5 rounded-3xl border border-white/20 bg-white/10 p-5 text-white shadow-xl backdrop-blur-xl sm:p-6">
            <h3 className="text-lg font-semibold">What the recording shows</h3>
            <dl className="divide-y divide-white/10">
                {[
                    ['Length', seconds ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : '—'],
                    ['Words per minute', seconds && wpm != null ? wpm : '—'],
                    ['Possible fillers in transcript', hesitations ?? '—'],
                    ...(audio ? [] : [['Gaze near camera', gaze != null ? gaze + '%' : '—']]),
                ].map(([label, value]) => (
                    <div key={label} className="flex items-baseline justify-between gap-3 py-3">
                        <dt className="text-sm text-white/75">{label}</dt>
                        <dd className="text-lg font-medium tabular-nums">{value}</dd>
                    </div>
                ))}
            </dl>
            <p className="text-sm leading-6 text-white/75">
                {seconds && seconds < 15 ? 'Short answers can make pace look unusually fast or slow. ' : ''}
                The transcript can miss pauses and filler words. Listen back before deciding what to change.
            </p>
            <p className="text-xs leading-5 text-white/65">
                {audio ? 'Microphone only. Your camera stayed off for this take.' : gaze == null ?
                    'Camera gaze was unavailable for this take.' :
                    'Gaze is a rough camera estimate. Screen position and lighting can affect it.'}
            </p>
        </section>
    );
}

export function PracticeScores({ content, clarity, delivery }: {
    content?: number | null; clarity?: number | null; delivery?: number | null;
}) {
    const scores = [
        { name: 'Content', value: content },
        { name: 'Communication', value: clarity },
        { name: 'Delivery', value: delivery },
    ].filter(s => s.value != null);
    if (!scores.length) return null;
    return <div>
        <dl className="flex flex-wrap gap-3">
            {scores.map(s => <div key={s.name} className="min-w-28 flex-1 rounded-xl bg-white/5 p-3">
                <dt className="text-xs text-white/75">{s.name}</dt>
                <dd className="text-lg font-semibold">{s.value}<span className="text-xs font-normal text-white/60"> / 100</span></dd>
            </div>)}
        </dl>
        <p className="mt-2 text-xs leading-5 text-white/65">AI estimates for this answer. Interviewers may weigh different things.</p>
    </div>;
}
