import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureIssue, MAX_VIDEO_BYTES, recordingDurationLabel } from '../src/utils/recording';
import { MAX_AUDIO_BYTES } from '../src/utils/practiceLimits';
import { speechWav } from '../src/utils/retryAudio';

test('history uses measured durations and flags incomplete measurements', () => {
  assert.equal(recordingDurationLabel([]), '0 sec');
  assert.equal(recordingDurationLabel([{ duration: 18 }]), '18 sec');
  assert.equal(recordingDurationLabel([{ duration: 18 }, { duration: 59 }]), '1 min 17 sec');
  assert.equal(recordingDurationLabel([{ duration: 60 }]), '1 min');
  for (const duration of [0, null, -1, NaN]) {
    assert.equal(recordingDurationLabel([{ duration: 31 }, { duration }]), 'Duration unavailable');
  }
});

test('the capture and upload controls share the same range', () => {
  assert.match(captureIssue(0) ?? '', /empty/);
  assert.match(captureIssue(102_399) ?? '', /short/);
  assert.equal(captureIssue(102_400), null);
  assert.equal(MAX_VIDEO_BYTES, 50 * 1024 * 1024);
  assert.equal(captureIssue(MAX_VIDEO_BYTES), null);
  assert.match(captureIssue(MAX_VIDEO_BYTES + 1) ?? '', /50 MB/);
});

test('retry creates a mono 16-bit WAV with a downmixed speech signal', async () => {
  const wav = speechWav([new Float32Array([1, -1, 1]), new Float32Array([1, 1, -0.5])]);
  const bytes = new DataView(await wav.arrayBuffer());
  assert.equal(wav.type, 'audio/wav');
  assert.equal(wav.size, 50);
  assert.equal(bytes.getUint16(22, true), 1);
  assert.equal(bytes.getUint32(24, true), 16_000);
  assert.equal(bytes.getUint16(34, true), 16);
  assert.equal(bytes.getUint32(40, true), 6);
  assert.deepEqual([44, 46, 48].map(i => bytes.getInt16(i, true)), [32767, 0, 8192]);
});

test('long audio is downsampled once or rejected without truncation', async () => {
  const wav = speechWav([new Float32Array(210 * 16_000)]);
  assert.ok(wav.size <= MAX_AUDIO_BYTES);
  const bytes = new DataView(await wav.arrayBuffer());
  assert.equal(bytes.getUint32(24, true), 8_000);
  assert.equal(bytes.getUint32(40, true), 210 * 8_000 * 2);
  assert.throws(() => speechWav([new Float32Array(270 * 16_000)]), /4 MB/);
  assert.throws(() => speechWav([]), /no usable audio/);
});
