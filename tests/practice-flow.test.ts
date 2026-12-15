import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { POST } from '../src/app/api/complete-session/route';
import { rememberDraft, bindDraftToLogin, takeDraft } from '../src/utils/practiceDraft';

test('obsolete clients cannot finalize practice on page hide', async () => {
  assert.equal((await POST()).status, 204);
  const page = readFileSync('src/app/interview/page.tsx','utf8');
  assert.doesNotMatch(page, /sendBeacon|api\/complete-session/);
  assert.match(page, /stopAndSave\(true\)/);
  assert.match(page, /if \(document.hidden\)/);
});

test('Google setup is single-use, expires, and requires a matching login', () => {
  const store = new Map<string,string>();
  const draft = { context: 'sample', experience: 'club', type: 'internship-interview' as const, single: true };
  const old = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key), setItem: (k: string,v: string) => store.set(k,v), removeItem: (k: string) => store.delete(k),
  } });
  try {
    rememberDraft(draft);
    assert.equal(takeDraft('a'), undefined);
    rememberDraft(draft);
    bindDraftToLogin('a');
    assert.equal(takeDraft('b'), undefined);
    rememberDraft(draft);
    bindDraftToLogin('a');
    assert.deepEqual(takeDraft('a'), draft);
    assert.equal(takeDraft('a'), undefined);
    rememberDraft(draft);
    for (const [key, value] of store) store.set(key, JSON.stringify({ ...JSON.parse(value), at: 1 }));
    bindDraftToLogin('a');
    assert.equal(takeDraft('a'), undefined);
  } finally {
    if (old) Object.defineProperty(globalThis,'sessionStorage',old);
    else Reflect.deleteProperty(globalThis,'sessionStorage');
  }
});
