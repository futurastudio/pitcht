import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { returnIntent, matchesReturn } from '../src/utils/authReturn';

test('only a matching provider return completes Google login', () => {
  const url = new URL('https://fixture.test/auth/callback#access_token=example');
  assert.equal(returnIntent(url),'google');
  assert.equal(matchesReturn('google','INITIAL_SESSION','google'),false);
  assert.equal(matchesReturn('google','SIGNED_IN','email'),false);
  assert.equal(matchesReturn('google','SIGNED_IN','google'),true);
  url.search = '?error=cancelled';
  assert.equal(returnIntent(url),undefined);
});

test('a bare route, signed-in account or expired email never opens password recovery', () => {
  const url = new URL('https://fixture.test/auth/reset-password');
  assert.equal(returnIntent(url),undefined);
  url.hash = '#type=recovery&error_code=otp_expired';
  assert.equal(returnIntent(url),undefined);
  url.hash = '#type=recovery';
  assert.equal(returnIntent(url),'recovery');
  for (const event of ['SIGNED_IN','INITIAL_SESSION','TOKEN_REFRESHED']) {
    assert.equal(matchesReturn('recovery',event,'email'),false);
  }
  assert.equal(matchesReturn('recovery','PASSWORD_RECOVERY','email'),true);
});
