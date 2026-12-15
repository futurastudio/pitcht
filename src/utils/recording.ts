/** Upper bound for a single object on the current Supabase plan. */
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
// Leave headroom for variable bitrate and multipart overhead on both uploads.
export const ANSWER_SECONDS = 210;

export function captureIssue(bytes: number): string | null {
  if (bytes === 0) return 'The camera returned an empty recording. Check your camera and try again.';
  if (bytes < 100 * 1024) return 'This recording is too short to save. Try a longer answer.';
  if (bytes > MAX_VIDEO_BYTES) return 'This recording exceeds the 50 MB upload limit. Try a shorter answer.';
  return null;
}

export function recordingDurationLabel(recordings: { duration: number | null }[]): string {
  if (recordings.length === 0) return '0 sec';
  let seconds = 0;
  for (const { duration } of recordings) {
    // A null or zero duration means measurement is still missing.
    if (!duration || !Number.isFinite(duration) || duration < 0) return 'Duration unavailable';
    seconds += duration;
  }
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (!mins) return `${secs} sec`;
  return secs ? `${mins} min ${secs} sec` : `${mins} min`;
}
