import { MAX_AUDIO_BYTES } from './practiceLimits';
import { MAX_VIDEO_BYTES } from './recording';

// PCM mono in a 44-byte WAV container. Keep 16 kHz for short answers, or
// combine pairs at 8 kHz to fit a longer voice recording without truncation.
export function speechWav(channels: Float32Array[]): Blob {
  const frames = channels[0]?.length;
  if (!frames || channels.some(samples => samples.length !== frames)) {
    throw new Error('This recording has no usable audio.');
  }
  const step = 44 + frames * 2 > MAX_AUDIO_BYTES ? 2 : 1;
  const sampleRate = 16_000 / step;
  const size = Math.ceil(frames / step) * 2;
  if (size + 44 > MAX_AUDIO_BYTES) throw new Error('The extracted audio exceeds the 4 MB transcription limit. Your saved video is still available.');
  const buffer = new ArrayBuffer(44 + size);
  const view = new DataView(buffer);
  const write = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  write(0, 'RIFF');
  view.setUint32(4, 36 + size, true);
  write(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, size, true);
  for (let i = 0; i < frames; i += step) {
    let sum = 0;
    const end = Math.min(i + step, frames);
    for (const channel of channels) {
      for (let j = i; j < end; j++) sum += channel[j];
    }
    const sample = Math.max(-1, Math.min(1, sum / (channels.length * (end - i))));
    view.setInt16(44 + i / step * 2, Math.round(sample * 32767), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export async function extractSpeech(video: Blob): Promise<Blob> {
  if (video.size > MAX_VIDEO_BYTES) throw new Error('This file exceeds the 50 MB retry limit. You can still replay it.');
  let decoded: AudioBuffer;
  try {
    const context = new OfflineAudioContext(1, 1, 16_000);
    decoded = await context.decodeAudioData(await video.arrayBuffer());
  } catch {
    throw new Error('This browser could not extract the audio. Try opening the recording in Chrome.');
  }
  return speechWav(Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i)));
}
