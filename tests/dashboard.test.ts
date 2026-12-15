import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { daysToGo, nextPractice } from '../src/utils/dashboard';

test('count calendar days across DST and reject stale and invalid dates', () => {
  assert.equal(daysToGo('2026-03-07','2026-03-09'), 2);
  assert.equal(daysToGo('2026-11-01','2026-11-01'), 0);
  assert.equal(daysToGo('2026-11-01','2026-10-30'), null);
  assert.equal(daysToGo('2026-02-01','2026-02-30'), null);
});
test('resume prioritizes saved work, recent advice follows the latest answer', () => {
  const row = { id: 'blank', status: 'in_progress', questions: [{ count: 1 }], recordings: [] };
  const take = { created_at: '2026-09-03', analyses: [{ improvements: [{ suggestion: 'Explain your role.' }] }] };
  const practice = { ...row, id: 'practice', recordings: [take] };
  assert.deepEqual(nextPractice([row, practice]), { resume: 'practice', review: 'practice', tip: 'Explain your role.' });
  assert.equal(nextPractice([{ ...row, questions: [] }]).resume, undefined);
  assert.equal(nextPractice([{ ...practice, status: 'completed' }]).resume, undefined);
  assert.equal(nextPractice([{ ...practice, recordings: [{ ...take, analyses: null }] }]).tip, undefined);
});
