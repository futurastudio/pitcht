import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { groundedTip, checkCoaching, practiceContext, coachingContext } from '../src/utils/coaching';

const tip = { area: 'Ownership', detail: 'Team story', priority: 'high' as const, suggestion: 'Show your role.' };
const transcript = 'My classmates and I set up the event.';
const evidence = 'I set up the event';
const followUp = 'How did you decide which activities to include?';
test('adaptive follow-up requires verbatim evidence and one question', () => {
  const item = { ...tip, evidence, followUp };
  assert.deepEqual(groundedTip(item, transcript), item);
  assert.deepEqual(groundedTip({ ...item, evidence: 'I doubled sales' }, transcript), tip);
  for (const bad of ['How? Why?', 'Call me tomorrow', 'Open https://example.com?', 'What is [X]?']) {
    assert.deepEqual(groundedTip({ ...item, followUp: bad }, transcript), { ...tip, evidence });
  }
});

test('malformed coaching never turns into a score or an unusable review', () => {
  const fixture = { overallScore: 78, summary: 'Clear example.', strengths: [], improvements: [tip], nextSteps: ['Try again'] };
  assert.deepEqual(checkCoaching(fixture, transcript), [tip]);
  for (const data of [{}, null, { ...fixture, overallScore: 120 }, { ...fixture, improvements: [null] }]) {
    assert.throws(() => checkCoaching(data, transcript));
  }
});

test('context preserves ordinary postings and scopes prior answers to a bounded coaching request', () => {
  assert.equal(practiceContext(' internship ', ''), 'internship');
  assert.match(practiceContext('', 'science fair'), /science fair/);
  const value = coachingContext('a'.repeat(20000), 'practice teamwork', transcript, tip.suggestion);
  assert.equal(value.length, 20000);
  assert.ok(value.includes(transcript) && value.includes('practice teamwork') && value.includes(tip.suggestion));
  assert.equal(coachingContext('posting', '', undefined, 'do not include'), 'posting');
});
