import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { coachingTip, sameQuestionTakes } from '../src/utils/takes';

test('comparison keeps only saved takes of the same question, oldest first', () => {
  const rows = [
    { questionId: 'q', questionText: 'Question', timestamp: 2, recordingId: 'last' },
    { questionId: 'other', questionText: 'Follow-up', timestamp: 3, recordingId: 'other' },
    { questionId: 'q', questionText: 'Question', timestamp: 1, recordingId: 'first' },
    { questionId: 'q', questionText: 'Question', timestamp: 4 },
  ];
  assert.deepEqual(sameQuestionTakes(rows, 'q').map(r => r.recordingId), ['first','last']);
  assert.equal(rows[0].recordingId, 'last');
  assert.deepEqual(sameQuestionTakes(rows, 'missing'), []);
});

test('pick one useful tip without a made-up fallback', () => {
  const tip = { area: 'Clarity', detail: 'Detail', suggestion: 'Name the result', priority: 'high' as const };
  assert.equal(coachingTip(undefined), undefined);
  assert.equal(coachingTip([{ ...tip, suggestion: ' ' }]), undefined);
  assert.equal(coachingTip([{ ...tip, priority: 'low' }, tip]), tip);
});
