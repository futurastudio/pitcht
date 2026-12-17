import { MAX_AUDIO_BYTES } from './practiceLimits';

export function recordingFormat(mime: string) {
  const type = mime.toLowerCase().split(';')[0].trim();
  const extensions: Record<string, string> = {
    'audio/webm': 'audio.webm', 'audio/mp4': 'm4a',
    'video/webm': 'webm', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv',
  };
  if (!Object.hasOwn(extensions, type)) throw new Error('Unsupported recording format.');
  return { type, extension: extensions[type], audioOnly: type.startsWith('audio/') };
}

export function isAudioPath(path?: string | null) {
  return /\.(audio\.webm|m4a)$/i.test(path ?? '');
}

export function isAccountRecording(userId?: string, path?: string | null): path is string {
  if (!userId || !path?.startsWith(userId + '/')) return false;
  return path.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\%?#]/.test(part));
}

export function recorderType(audio: boolean, supported: (type: string) => boolean) {
  const formats = audio ? ['audio/webm', 'audio/mp4'] : ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
  const match = formats.find(type => supported(type));
  if (!match) throw new Error('This browser cannot create a supported recording.');
  return match;
}

/** Upper bound for a single object on the current Supabase plan. */
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
// Leave headroom for variable bitrate and multipart overhead on both uploads.
export const ANSWER_SECONDS = 210;

export function captureIssue(bytes: number, audioOnly = false): string | null {
  if (audioOnly) {
    if (!bytes) return 'The microphone returned an empty recording. Check access and try again.';
    if (bytes < 1024) return 'This recording is too short to save. Try a longer answer.';
    if (bytes > MAX_AUDIO_BYTES) return 'This answer exceeds the 4 MB audio limit. Try a shorter answer.';
    return null;
  }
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

// A missing duration must never suppress coaching or create a fictitious pace.
// Allow older, longer takes recovered from History.
export function recordingSeconds(...sources: unknown[]) {
  return sources.find((n): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 3600);
}
