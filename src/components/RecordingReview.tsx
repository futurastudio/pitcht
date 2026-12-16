'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, Mic, Video } from 'lucide-react';
import { getVideoUrl } from '@/services/supabase';
import { isAudioPath, isAccountRecording } from '@/utils/recording';

type ReviewProps = {
  userId?: string;
  path?: string | null;
  hasTranscript: boolean;
};

export default function RecordingReview({ userId, path, hasTranscript }: ReviewProps) {
  if (!isAccountRecording(userId, path)) {
    return <p className="text-sm text-white/70">Playback is unavailable for this take.</p>;
  }
  // Changing takes (or accounts) discards the player and any pending link.
  return <ReviewPanel key={path} path={path} hasTranscript={hasTranscript} />;
}

function ReviewPanel({ path, hasTranscript }: { path: string; hasTranscript: boolean }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const Icon = isAudioPath(path) ? Mic : Video;
  return (
    <div className="rounded-2xl border border-white/10 bg-white/5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
        className="flex w-full items-center gap-3 rounded-2xl px-5 py-3.5 text-sm font-medium text-white/80 transition-colors hover:bg-white/5 hover:text-white"
      >
        <Icon aria-hidden size={16} />
        {open ? 'Hide Recording' : 'Review Recording'}
        <ChevronDown aria-hidden size={16} className={`ml-auto transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <Playback key={attempt} path={path} hasTranscript={hasTranscript}
        onRetry={() => setAttempt(value => value + 1)} />}
    </div>
  );
}

function Playback({ path, hasTranscript, onRetry }: {
  path: string; hasTranscript: boolean; onRetry: () => void;
}) {
  const [source, setSource] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    const timeout = window.setTimeout(() => {
      current = false;
      setFailed(true);
    }, 15000);
    // Only request a private URL after the user opens the player. Remount on
    // retry so an expired link or a late response can't replace a newer one.
    getVideoUrl(path).then(url => {
      if (!current) return;
      if (url) setSource(url);
      else setFailed(true);
    }).catch(() => {
      if (current) setFailed(true);
    }).finally(() => window.clearTimeout(timeout));

    return () => {
      current = false;
      window.clearTimeout(timeout);
    };
  }, [path]);

  if (failed) return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 text-sm">
      <p role="status" className="text-white/80">
        We couldn’t load this recording.{hasTranscript && ' You can still read the transcript below.'}
      </p>
      <button type="button" onClick={onRetry} className="rounded-xl border border-white/20 bg-white/10 px-4 py-3 font-medium text-white hover:bg-white/15">
        Retry playback
      </button>
    </div>
  );
  if (!source) return <p role="status" className="px-5 pb-4 text-sm text-white/75">Loading recording…</p>;
  return (
    <div className="overflow-hidden rounded-b-2xl">
      {isAudioPath(path)
        ? <audio aria-label="Recorded answer" controls src={source} onError={() => setFailed(true)} className="w-full" />
        : <video aria-label="Recorded answer" controls playsInline src={source} onError={() => setFailed(true)} className="max-h-[360px] w-full bg-black" />}
    </div>
  );
}
