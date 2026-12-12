import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';

test('the waitlist email links to browser signup and explains the free session limit', async t => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://waitlist.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-only';
  process.env.RESEND_API_KEY = 'fixture-only';
  process.env.NEXT_PUBLIC_URL = 'https://preview.invalid/" data-test="untrusted';
  const recipient = 'student+practice@example.invalid';
  const messages: { to: string; subject: string; html: string }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(init.method, 'POST');
    const body = JSON.parse(String(init.body));
    if (url.origin === 'https://waitlist.invalid') {
      assert.equal(url.pathname, '/rest/v1/waitlist');
      assert.equal(body.email, recipient);
      return Response.json({ id: 'synthetic' }, { status: 201 });
    }
    assert.equal(url.href, 'https://api.resend.com/emails');
    messages.push(body);
    return Response.json({ id: 'synthetic-email' });
  });

  // The route constructs its database client at import time.
  const { POST } = await import('../src/app/api/waitlist/route');
  const response = await POST(new NextRequest('https://waitlist.invalid/api/waitlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: recipient, name: '<b>untrusted</b>' }),
  }));
  assert.equal(response.status, 200);
  assert.equal(messages.length, 1);
  const { to, subject, html } = messages[0];
  assert.equal(to, recipient);
  assert.match(subject, /browser/i);
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map(match => match[1]), [
    'https://app.pitcht.us/?signup=true', 'https://app.pitcht.us/',
  ]);
  assert.match(html, /3 free practice sessions in total/i);
  assert.match(html, /no credit card required/i);
  assert.match(html, /saves the audio and video/i);
  assert.doesNotMatch(subject + html, /download|desktop|macOS|windows|trial|per month|untrusted|\.invalid/i);
});
