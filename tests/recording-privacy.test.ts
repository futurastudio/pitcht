import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isAccountRecording } from '../src/utils/recording';

test('hosted recording code cannot silently save a second copy in older desktop clients', () => {
  const interview = readFileSync('src/app/interview/page.tsx', 'utf8');
  const replay = readFileSync('src/app/analysis/page.tsx', 'utf8');
  const review = readFileSync('src/components/RecordingReview.tsx', 'utf8');
  const history = readFileSync('src/app/session/[id]/page.tsx', 'utf8');
  assert.doesNotMatch(interview + replay + review + history, /\.(saveVideo|readVideo)\b|localVideoPath/);
  assert.match(interview, /await addRecording\(/);
  assert.match(interview, /pitcht-answer-/);
  for (const screen of [replay, history]) assert.match(screen, /<RecordingReview /);
  assert.match(review, /getVideoUrl\(path\)/);
  assert.match(replay, /createSignedUrl\(/);
});


test('playback accepts account recording paths, including audio and older formats', () => {
  for (const ext of ['webm', 'audio.webm', 'm4a', 'mp4', 'mov', 'mkv']) {
    assert.equal(isAccountRecording('account', 'account/session/123.' + ext), true);
  }
  for (const path of [null, undefined, '', 'account/', 'account//take.mp4', 'account2/take.mp4',
    'account/../take.mp4', 'account/%2e%2e/take.mp4', 'account/..\\take.mp4', 'https://example.invalid/clip.mp4']) {
    assert.equal(isAccountRecording('account', path), false);
  }
  assert.equal(isAccountRecording(undefined, 'account/take.mp4'), false);
});
