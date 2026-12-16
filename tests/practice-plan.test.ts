import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { practicePlan } from '../src/utils/dashboard';
import { compareTakes } from '../src/utils/compareTakes';

test('guidance varies by role and time left, including presentation day', () => {
  assert.match(practicePlan('presentation', 0).task, /audience/);
  assert.match(practicePlan('internship-interview', 1).task, /club/);
  assert.match(practicePlan('job-interview', 3).task, /skill/);
  assert.equal(new Set([0,1,3,7].map(d => practicePlan('presentation', d).title)).size,4);
});

test('show literal change excerpts even when the transcript grows or shrinks', () => {
  assert.deepEqual(compareTakes('We met weekly.', 'We met twice weekly.'), {kind:'added', from:'', to:'twice'});
  assert.deepEqual(compareTakes('I really like it.', 'I like it.'), {kind:'removed', from:'really', to:''});
  assert.deepEqual(compareTakes('We ran a club', 'I ran a club'), {kind:'changed', from:'We', to:'I'});
  assert.equal(compareTakes('We met weekly.', 'we  met weekly')?.kind,'same');
  assert.equal(compareTakes(null, 'x'), undefined);
  assert.equal(compareTakes(' ', 'x'), undefined);
  assert.ok((compareTakes('old', 'new '.repeat(400))?.to?.length ?? Infinity) <= 210);
});
