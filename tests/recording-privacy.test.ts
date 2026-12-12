import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('hosted recording code cannot silently save a second copy in older desktop clients', () => {
  const interview = readFileSync('src/app/interview/page.tsx', 'utf8');
  const replay = readFileSync('src/app/analysis/page.tsx', 'utf8');
  assert.doesNotMatch(interview + replay, /\.(saveVideo|readVideo)\b|localVideoPath/);
  assert.match(interview, /await addRecording\(/);
  assert.match(interview, /pitcht-answer-/);
  assert.match(replay, /createSignedUrl\(/);
});
