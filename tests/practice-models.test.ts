import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { checkCoaching, normalizeCoaching, practiceContext, retryEvidence } from '../src/utils/coaching';
import { analyzeSpeech, hesitationParts } from '../src/services/speechAnalyzer';
import { recordingSeconds } from '../src/utils/recording';

const transcript = 'We had a problem. I wrote a checklist.';
const tip = { area: 'Action', detail: 'A checklist', evidence: 'I wrote a checklist',
  suggestion: 'Describe one task.', priority: 'high', starter: 'action',
  followUp: 'How did you choose the tasks?' };
const result = { overallScore: 67, summary: 'You named your action.', improvements: [tip],
  strengths: [], nextSteps: ['Name one task.'], pattern: 'no_specific_example', deliveryScore: 70 };

test('job switch goal survives setup and prior evidence has a bounded size', () => {
  assert.match(practiceContext('Support', 'Waiter', 'Switch careers'), /Switch careers[\s\S]*Waiter[\s\S]*Support/);
  assert.equal(retryEvidence('', transcript, 'Stale goal'), undefined);
  const retry = retryEvidence('Maya made a checklist.', 'I made a checklist.', 'y'.repeat(400))!;
  assert.equal(retry.wording, 'changed');
  assert.ok(!JSON.stringify(retry).includes('Maya'));
  assert.equal(retryEvidence('I helped.', 'I helped!')?.wording, 'same');
  assert.equal(retry.goal?.length, 360);
});

test('speech and highlights agree without treating ordinary language as filler', () => {
  const answer = 'Um, I just like working with the right people. So, uh… it went well.';
  const speech = analyzeSpeech(answer);
  assert.equal(speech.fillerWordCount, 2);
  assert.deepEqual(hesitationParts(answer).filter((_, i) => i % 2), ['Um', 'uh']);
  assert.equal(speech.wordsPerMinute, undefined);
  assert.equal(speech.pacingScore, undefined);
  assert.equal(analyzeSpeech('one two three four', 2).wordsPerMinute, 120);
  assert.equal(recordingSeconds(8.099, 9), 8.099);
  assert.equal(recordingSeconds(NaN, -5, Infinity, 0, '7', 4), 4);
  assert.equal(recordingSeconds(7200), undefined);
});

test('quotes are bound to this answer, and untrusted timestamps and scripts are discarded', () => {
  const coach = normalizeCoaching({ ...result, diagnosis: { evidenceTimestamp: 17 },
    improvements: [{ ...tip, example: 'I doubled sales' }] }, transcript);
  assert.equal(coach.diagnosis?.evidenceQuote, tip.evidence);
  assert.equal(coach.diagnosis?.evidenceTimestamp, undefined);
  assert.match(coach.improvements[0].example!, /personally did/);
  assert.equal(coach.deliveryScore, undefined);
  assert.equal(normalizeCoaching(result, transcript, 125).deliveryScore, 70);
  const stale = normalizeCoaching(result, 'My earlier answer is different.');
  assert.equal(stale.diagnosis, undefined);
  assert.equal(stale.improvements[0].followUp, undefined);
  assert.equal(stale.improvements[0].evidence, undefined);
  assert.equal(checkCoaching({ ...result, improvements: [{ ...tip, followUp: 'What happened and how did it go?' }] }, transcript)[0].followUp, undefined);
  assert.throws(() => normalizeCoaching({ ...result, overallScore: -1 }, transcript));
});

const endpoint = 'https://fixture.invalid/api/test';
const headers = { authorization: 'Bearer fixture' };
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture';
process.env.OPENAI_API_KEY = 'fixture';
process.env.ANTHROPIC_API_KEY = 'fixture';

test('metered request contracts use only test transport, with no customer data or texts', async t => {
  const messages: Array<{model: string; system: string; messages: {content:string}[];
    output_config: { effort: string; format?: { type: string } }; thinking?: unknown }> = [];
  let output: unknown = result;
  let stop = 'end_turn';
  let seconds: number | undefined = 9;
  let audioCalls = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'fixture.invalid' && url.pathname === '/auth/v1/user') {
      return Response.json({ id: 'practice-test', email: 'fixture@example.invalid', email_confirmed_at: '2026-01-01' });
    }
    if (url.hostname === 'api.openai.com') {
      audioCalls++;
      assert.equal(url.pathname, '/v1/audio/transcriptions');
      const form = init.body as FormData;
      assert.equal(form.get('model'), 'gpt-transcribe');
      assert.equal(form.get('response_format'), 'json');
      assert.match(String(form.get('prompt')), /verbatim/);
      return Response.json({ text: transcript, usage: seconds == null ? { type: 'tokens' } : { type: 'duration', seconds } });
    }
    assert.equal(url.hostname, 'api.anthropic.com');
    assert.equal(url.pathname, '/v1/messages');
    messages.push(JSON.parse(String(init.body)));
    return Response.json({ stop_reason: stop, content: [
      { type: 'thinking', thinking: '' },
      { type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) },
    ]});
  });
  const speech = await import('../src/app/api/transcribe/route');
  const feedback = await import('../src/app/api/generate-feedback/route');
  const { generateQuestions } = await import('../src/services/claude');
  const { coach } = await import('../src/services/smsAgent');
  for (const [measured, reported, expected] of [[8.1, 9, 8.1], [undefined, 9, 9], [undefined, undefined, undefined]]) {
    seconds = reported;
    const body = new FormData();
    body.set('audio', new File(['fixture'], 'speech.webm', { type: 'audio/webm' }));
    if (measured) body.set('duration', String(measured));
    const response = await speech.POST(new NextRequest(endpoint, { method: 'POST', headers, body }));
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.duration, expected);
    assert.equal(data.transcript, transcript);
    if (!expected) assert.equal(data.speechMetrics.wordsPerMinute, undefined);
  }
  assert.equal(audioCalls, 3);
  const request = (retry: unknown) => feedback.POST(new NextRequest(endpoint, { method: 'POST', headers,
    body: JSON.stringify({ sessionType: 'job-interview', questionText: 'Tell me about teamwork.', transcript,
      context: 'Changing careers', dominantEmotion: 'nervous', presenceScore: 40, eyeContactPercentage: 32, retry }),
  }));
  assert.equal((await request({ transcript: 'x'.repeat(6200) })).status, 400);
  const prior = { wording: 'changed', goal: 'Describe your part.' };
  const response = await request(prior);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.deliveryScore, undefined);
  assert.equal(data.improvements[0].evidence, tip.evidence);
  assert.equal(messages.length, 1);
  const req = messages[0];
  assert.equal(req.model, 'claude-sonnet-5-5');
  assert.equal(req.thinking, undefined);
  assert.equal(req.output_config.effort, 'medium');
  assert.equal(req.output_config.format?.type, 'json_schema');
  assert.deepEqual(JSON.parse(req.messages[0].content).retry, prior);
  assert.doesNotMatch(req.messages[0].content, /nervous|eyeContact|presenceScore|wordsPerMinute/);
  const unchanged = await request({ wording: 'same', transcript: 'never forward old text', goal: 'Describe your part.' });
  assert.match((await unchanged.json()).summary, /wording stayed the same/);
  assert.doesNotMatch(messages[1].messages[0].content, /never forward old text/);
  output = [{ text: 'Which skill would you bring?', type: 'behavioral', difficulty: 2 }];
  const single = { mode: 'single' as const, context: 'Moving from retail to tech', sessionType: 'job-interview' as const };
  assert.equal((await generateQuestions(single)).length, 1);
  assert.equal(messages[2].model, 'claude-haiku-5-5');
  assert.doesNotMatch(messages[2].system, /You coach students/);
  await assert.rejects(generateQuestions({ ...single, mode: 'mock' }), /count/);
  stop = 'max_tokens';
  await assert.rejects(generateQuestions(single), /Incomplete/);
  output = 'Explain one decision you made.';
  assert.doesNotMatch(await coach('Advice?'), /Explain one/);
  stop = 'end_turn';
  assert.match(await coach('Advice?'), /Explain one/);
  assert.equal(messages.at(-1)?.model, 'claude-haiku-5-5');
});
