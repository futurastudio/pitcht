// Against a local production build compiled with NEXT_PUBLIC_SUPABASE_URL=https://fixture.supabase.co
// and dummy keys only. Run node tests/browser/practice.mjs 3284 [--full | --audio] [--metrics].
// The test blocks off-device requests and supplies its own canvas and tone.
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const port = Number(process.argv[2] || 3284);
assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
const origin = 'http://127.0.0.1:' + port;
const id = () => crypto.randomUUID();
const owner = id();
let sessionId;
const lostResponse = process.argv.includes('--lost-response');
const lostUpload = process.argv.includes('--lost-upload');
const reloadPending = process.argv.includes('--reload-pending');
let setupCalls = 0, commitCalls = 0, duplicateUploads = 0;
const voice = process.argv.includes('--audio');
const captures = [];
const question = {
  id: id(),
  text: 'Tell me about a team project.',
  type: 'behavioral',
  difficulty: 3,
};
const user = {
  id: owner,
  email: 'fixture@example.invalid',
  created_at: '2026-02-03',
  app_metadata: { provider: 'email' },
  user_metadata: {},
  aud: 'authenticated',
};
const auth = {
  user,
  token_type: 'bearer',
  access_token: 'test-only',
  refresh_token: 'fixture',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
};
const events = [];
const uploads = new Map();
let playback = 'missing', signingRequests = 0;
const db = { sessions: [], questions: [], recordings: [], analyses: [] };
let count = 0,
  completions = 0,
  hiddenCompletions = 0,
  observed = [],
  errors = [];
const populated = () =>
  db.sessions.map((s) => ({
    ...s,
    questions: db.questions,
    recordings: db.recordings.map((r) => ({
      ...r,
      analyses: db.analyses.filter((a) => a.recording_id === r.id),
    })),
  }));
async function mock(route) {
  const req = route.request(),
    m = req.method(),
    url = new URL(req.url()),
    p = url.pathname;
  const json = (obj, status = 200, headers = {}) =>
    route.fulfill({
      status,
      json: obj,
      headers: { 'Access-Control-Allow-Origin': '*', ...headers },
    });
  if (m === 'OPTIONS') return json({}, 200, {'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS'});
  if (url.hostname === 'fixture.i.posthog.com') {
    if (m === 'POST' && /\/(e|batch)\/?$/.test(p)) {
      const raw = req.postDataBuffer();
      try {
        const data = JSON.parse((raw[0] === 31 ? gunzipSync(raw) : raw).toString());
        events.push(...[data].flat());
      } catch { errors.push('Unknown fixture analytics format'); }
    }
    return json({});
  }
  if (url.origin === origin && p.startsWith('/_vercel'))
    return route.fulfill({ contentType: 'application/javascript', body: '' });
  if (url.origin === origin && !p.startsWith('/api/')) return route.continue();
  if (url.origin !== origin && url.hostname !== 'fixture.supabase.co')
    return route.abort();
  if (p.includes('/storage/')) {
    if (m === 'POST' && p.includes('/sign/')) {
      signingRequests++;
      if (playback === 'missing') return json({ message: 'Unavailable', error: 'Object not found' }, 400);
      const name = p.split('/recordings/')[1];
      assert.ok(uploads.has(name));
      return json({ signedURL: '/object/sign/recordings/' + name + '?attempt=' + signingRequests });
    }
    if (m === 'GET' && p.includes('/sign/')) {
      if (playback === 'expired') return json({}, 403);
      const file = uploads.get(p.split('/recordings/')[1]);
      const headers = { 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' };
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers().range ?? '');
      if (range) {
        const size = file.bytes.length, start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (start > end) return route.fulfill({ status: 416, headers: { 'content-range': 'bytes */' + size } });
        headers['content-range'] = 'bytes ' + start + '-' + end + '/' + size;
        return route.fulfill({ status: 206, headers, body: file.bytes.subarray(start, end + 1), contentType: file.type });
      }
      return route.fulfill({ headers, body: file.bytes, contentType: file.type });
    }
    if (m === 'POST') {
      const data = await new Response(req.postDataBuffer(), {
        headers: { 'content-type': req.headers()['content-type'] },
      }).formData();
      const file = data.get('');
      const name = p.split('/recordings/')[1];
      if (uploads.has(name)) {
        duplicateUploads++;
        return json({ statusCode: '409', error: 'Duplicate', message: 'The resource already exists' }, 400);
      }
      uploads.set(name, { bytes: Buffer.from(await file.arrayBuffer()), type: file.type });
      if (lostUpload && uploads.size === 1) return json({message:'Upload response lost'}, 503);
    }
    return json({ Key: 'fixture' });
  }
  if (p.includes('/auth/')) return json(user);
  if (p.startsWith('/api/')) {
    if (p.endsWith('generate-questions')) {
      const body = req.postDataJSON();
      observed.push(body);
      return json({
        questions:
          body.mode === 'single'
            ? [question]
            : [
                question,
                { ...question, id: id(), text: 'Why here?' },
                { ...question, id: id(), text: 'What next?' },
              ],
      });
    }
    if (p.endsWith('transcribe'))
      return json({
        transcript:
          'I planned a student event. I made the checklist and asked three students to help.' +
          (++count === 2 ? ' We filled every spot.' : ''),
        duration: count === 1 ? undefined : 8,
      });
    if (p.endsWith('generate-feedback')) {
      const body = req.postDataJSON();
      observed.push(body);
      return json({
        overallScore: 75,
        summary: 'Your example was specific.',
        strengths: [{ area: 'Clarity', detail: 'Clear example' }],
        nextSteps: ['Try again'],
        improvements: [
          {
            area: 'Ownership',
            priority: 'high',
            suggestion: 'Name your personal contribution.',
            detail: 'Group work',
            evidence: 'I made the checklist',
            followUp: 'How did you choose the tasks for your checklist?',
          },
        ],
      });
    }
    if (p.endsWith('complete-session')) hiddenCompletions++;
    return json({});
  }
  if (p.includes('/rest/v1/')) {
    const table = p.split('/').pop(),
      params = url.searchParams,
      object = (req.headers()['accept'] || '').includes('object');
    const one = (data) => json(object ? (data[0] ?? null) : data);
    if (m === 'HEAD')
      return route.fulfill({
        status: 200,
        headers: {
          'content-range': '*/0',
          'access-control-expose-headers': 'content-range',
          'access-control-allow-origin': '*',
        },
      });
    if (m === 'GET') {
      if (table === 'subscriptions') return one([]);
      if (table === 'sessions') {
        const rows = populated();
        if (params.has('id')) return one(rows);
        return one(
          rows.map((r) => ({
            ...r,
            questions: [{ count: r.questions.length }],
          })),
        );
      }
      if (table === 'analyses')
        return one(
          db.analyses.filter(
            (a) =>
              !params.has('recording_id') ||
              params.get('recording_id') === 'eq.' + a.recording_id,
          ),
        );
      return one(db[table] || []);
    }
    const body = req.postDataJSON();
    if (m === 'POST' && table === 'start_pitcht_session') {
      setupCalls++;
      if (!sessionId) {
        sessionId = body.p_id;
        db.sessions.push({ id: sessionId, user_id: body.p_owner, status: 'in_progress',
          context: body.p_context, session_type: body.p_type, created_at: new Date().toISOString() });
        db.questions.push(...body.p_questions.map((q, position) => ({ id: q.id, session_id: sessionId,
          question_text: q.text, question_type: q.type, difficulty: q.difficulty, position })));
      }
      assert.equal(body.p_id, sessionId);
      if (lostResponse && setupCalls === 1) return json({message:'Lost session response'},503);
      return json(sessionId);
    }
    if (m === 'POST' && table === 'save_pitcht_take') {
      commitCalls++;
      const name = [owner,sessionId,body.p_id+'.'+body.p_extension].join('/');
      assert.equal(uploads.get(name)?.bytes.length, body.p_bytes);
      assert.equal(body.p_session,sessionId);
      assert.ok(db.questions.some(q=>q.id===body.p_question));
      if (reloadPending && commitCalls === 1) return json({message:'Unavailable'},503);
      if (!db.recordings.some(r=>r.id===body.p_id)) db.recordings.push({id:body.p_id,
        session_id:sessionId,question_id:body.p_question,duration:body.p_duration,video_url:name,
        ...body.p_metrics,created_at:new Date().toISOString()});
      if (lostResponse && commitCalls === 1) return json({message:'Lost recording response'},503);
      return json(body.p_id);
    }
    if (m === 'POST' && db[table]) {
      const rows = [body]
        .flat()
        .map((item) => ({
          id: table === 'sessions' ? sessionId : id(),
          created_at: new Date().toISOString(),
          ...item,
        }));
      db[table].push(...rows);
      console.log(table, db[table].length);
      return one(rows);
    }
    if (m === 'PATCH') {
      const row = db[table].find((r) => 'eq.' + r.id === params.get('id'));
      if (!row) throw Error('unknown row');
      Object.assign(row, body);
      if (table === 'sessions' && body.status === 'completed') completions++;
      return one([row]);
    }
  }
  return json({});
}
(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--disable-background-networking',
    ],
  });
  let page;
  try {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      serviceWorkers: 'block',
    });
    await ctx.route('**/*', mock);
    page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => {
      console.log('pageerror', e.message.slice(0, 150));
      errors.push(e.message);
    });
    const btn = (name) => page.getByRole('button', { name }).last();
    const click = async (name) => btn(name).click();
    const expect = async (re) => page.getByText(re).first().waitFor();
    const checkWidth = async () =>
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      );
    await page.exposeFunction('captureIntent', (audio, video) => captures.push({audio, video}));
    await page.goto(origin);
    await page.waitForTimeout(600);
    await checkWidth();
    for (const [role, topic] of [['Job','analyst'], ['Talk','presentation'], ['Internship','Marketing']]) {
      await click(new RegExp('^'+role+'$'));
      await click(/^Show coaching tip/);
      await click(/^See the second take/);
      await expect(/^What changed/);
      await checkWidth();
      await click(/^Try this topic/);
      assert.ok((await page.locator('#posting').inputValue()).includes(topic));
      await click(/^Cancel$/);
    }
    assert.equal(observed.length + captures.length + db.sessions.length,0);
    console.log('Three guest examples passed without device access or account usage');
    await click(/^Practice one question/);
    await click(/^Use a sample/);
    await checkWidth();
    await click(/^Continue/);
    await expect(/3 free sessions included/);
    console.log('guest setup passed');
    await page.addInitScript((auth) => {
      localStorage.setItem('sb-fixture-auth-token', JSON.stringify(auth));
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        value: async constraints => {
          await window.captureIntent(Boolean(constraints.audio),Boolean(constraints.video));
          const sound = new AudioContext(),
            node = sound.createMediaStreamDestination(),
            wave = sound.createOscillator();
          wave.connect(node);
          wave.start();
          if (constraints.video === false) return node.stream;
          const canvas = document.createElement('canvas');
          canvas.width = 640;
          canvas.height = 360;
          const draw = canvas.getContext('2d');
          const data = draw.createImageData(640, 360);
          const stream = canvas.captureStream(24);
          const timer = setInterval(() => {
            if (!stream.active) {
              clearInterval(timer);
              return;
            }
            for (let i = 0; i < data.data.length; i += 4) {
              data.data[i] = Math.random() * 255;
              data.data[i + 3] = 255;
            }
            draw.putImageData(data, 0, 0);
          }, 40);
          stream.addTrack(node.stream.getAudioTracks()[0]);
          return stream;
        },
      });
    }, auth);
    await page.setViewportSize({ width: 1380, height: 920 });
    await page.reload();
    await expect(/Your next interview/);
    const date = new Date();
    date.setDate(date.getDate() + 3);
    await page.locator('#next-date').fill(date.toLocaleDateString('sv-SE'));
    await page.waitForTimeout(350);
    await page.reload();
    await expect(/days until your interview/);
    await expect(/Sharpen one example/);
    await page.locator('#plan-topic').fill('Analyst internship');
    await click(/^Review today/);
    assert.equal(await page.locator('#posting').inputValue(),'Analyst internship');
    assert.match(await page.locator('#experience').inputValue(),/class or club/);
    await click(/^Cancel$/);
    assert.equal(captures.length, 0);

    const record = async () => {
      await click(/^Start recording$/);
      await btn(/^Stop recording$/).waitFor();
      await page.waitForTimeout(2100);
      await click(/^Stop recording$/);
    };
    if (process.argv.includes('--full')) {
      await click(/^Internship Interview/);
      await click(/^Use a sample/);
      await click(/^Start practice/);
      await expect(/Preview camera and mic/);
      assert.equal(await page.locator('video').count(), 0);
      await click(/^Browse without recording/);
      assert.equal(await page.locator('video').count(), 0);
      await click(/^Set up camera and mic/);

      await click(/Preview camera and mic/);
      await record();
      await expect(/Why here/);
      assert.equal(observed[0].mode, 'mock');
      assert.equal(db.questions.length, 3);
      await btn(/^Start recording/).click();
      await btn(/^Stop recording/).waitFor();
      await page.waitForTimeout(2200);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', {
          value: true,
          configurable: true,
        });
        document.dispatchEvent(new Event('visibilitychange'));
        delete document.hidden;
      });
      await expect(/Preview camera and mic/);
      await click(/Preview camera and mic/);
      await expect(/Finish \(2\)/);
      assert.equal(hiddenCompletions + completions, 0);
      assert.equal(db.recordings.length, 2);
      await expect(/Why here/);
      await click(/^Next question/);
      await expect(/What next/);
      await click(/^Next question/);
      await page.waitForURL(/analysis/);
      await expect(/Your example was specific/);
      assert.equal(completions, 1);
      assert.equal(errors.length, 0);
      console.log(
        'PASS full mock, background capture interrupted, saved two answers, skipped last, one completion',
      );
    } else {
      await click(/^Practice one question/);
      await click(/^Use a sample/);
      await page.locator('#experience').fill('a club project');
      await page.locator('#focus').selectOption({ label: 'Explain my own contribution' });
      await click(/^Start practice/);
      if (lostResponse) await click(/^Try again$/);
      await expect(/Preview camera and mic/);
      assert.equal(await page.locator('video').count(), 0);

      await click(/Browse without recording/);
      await expect(/Browsing only\. Your camera and microphone are off/);
      assert.equal(captures.length, 0);
      await click(/Set up camera and mic/);
      await click(voice ? /Use microphone only/ : /Preview camera and mic/);
      await expect(voice ? /Camera off\. Pitcht saves your audio and transcript/ : /Pitcht saves your video, audio and transcript/);
      assert.equal(await page.getByText(voice ? /Pitcht saves your video/ : /Pitcht saves your audio/).count(), 0);
      if (voice) {
        await expect(/Microphone only · Camera off/);
        assert.equal(await page.locator('video').count(), 0);
      }
      await record();
      if (reloadPending) {
        await btn(/^Retry saving this take$/).waitFor();
        assert.equal(db.recordings.length,0);
        assert.equal(uploads.size,1);
        await page.reload();
        await page.waitForFunction(() => !Object.keys(sessionStorage).some(k => k.startsWith('pitcht_pending_take:')));
        assert.equal(db.recordings.length,1);
        assert.equal(uploads.size,1);
        assert.equal(commitCalls,2);
        assert.equal(completions,0);
        assert.equal(count,0);
        console.log('PASS reload reconciled one uploaded take with no second upload, AI call or completion');
        return;
      }
      if (lostResponse || lostUpload) {
        await click(/^Retry saving this take$/);
        await expect(/Name your personal contribution/);
        assert.equal(uploads.size,1);
        assert.equal(duplicateUploads,1);
        assert.equal(setupCalls,lostResponse ? 2 : 1);
        assert.equal(commitCalls,lostResponse ? 2 : 1);
        assert.equal(db.recordings.length,1);
        assert.equal(db.sessions.length,1);
        assert.equal(observed.length,2);
        assert.equal(count,1);
        console.log('PASS lost response, one upload, one recording, single generation and processing');
      }
      await expect(/Name your personal contribution/);
      if (process.argv.includes('--metrics')) {
        for (let i=0; i<35 && !events.some(e => e.event === 'coaching_viewed'); i++) await page.waitForTimeout(200);
        console.log('Observed metrics', events.map(e=>e.event));
        const tips=events.filter(e=>e.event==='coaching_viewed');
        assert.equal(tips.length,1);
        assert.equal(events.filter(e=>e.event==='practice_requested').length,1);
        assert.ok(tips[0].properties.seconds_to_tip > 0);
        assert.ok(Number.isFinite(tips[0].properties.seconds));
        assert.ok(tips[0].properties.distinct_id);
        assert.doesNotMatch(JSON.stringify(events), /a club project|fixture@example|checklist|Explain my own contribution|\$current_url|\$pathname|\$referrer|\/interview|\$initial_|access_token/);
      }
      assert.equal(db.sessions.length, 1);
      assert.equal(observed[0].mode, 'single');
      assert.ok(observed[0].context.includes('a club project'));
      assert.ok(observed[0].context.includes('Explain my own contribution'));
      assert.equal(observed[1].context, observed[0].context);
      assert.equal(observed[1].retry, undefined);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', {
          value: true,
          configurable: true,
        });
        document.dispatchEvent(new Event('visibilitychange'));
        delete document.hidden;
      });
      await page.waitForTimeout(200);
      assert.equal(hiddenCompletions + completions, 0);

      await page.getByRole('link', { name: 'Save for later' }).click();
      await page.getByRole('link', { name: 'Resume practice' }).click();
      await expect(/Name your personal contribution/);
      await page.setViewportSize({ width: 390, height: 844 });
      await click(/Retry same question/);
      await record();
      await expect(/Compare first/);
      await expect(/^What changed/);
      await expect(/^Added$/);
      await click(/Compare first/);
      await expect(/filled every spot/);
      await expect(/Name your personal contribution/);
      assert.equal(observed[2].retry.wording, 'added');
      assert.equal(observed[2].retry.transcript, undefined);
      assert.equal(observed[2].retry.goal, 'Name your personal contribution.');
      assert.ok(observed[2].duration > 0);
      assert.equal(observed[2].dominantEmotion, undefined);
      assert.equal(observed[2].presenceScore, undefined);
      assert.equal(completions, 0);
      await checkWidth();
      await click(/Answer follow-up/);
      await expect(/How did you choose/);
      await record();
      await expect(/Name your personal contribution/);
      assert.equal(observed[3].retry, undefined);
      assert.match(observed[3].context, /I made the checklist/);
      assert.doesNotMatch(observed[3].context, /asked three students/);
      assert.equal(db.recordings.length, 3);
      assert.equal(db.questions.length, 2);
      assert.equal(db.recordings[0].question_id, db.recordings[1].question_id);
      assert.notEqual(
        db.recordings[1].question_id,
        db.recordings[2].question_id,
      );
      await click(/Finish & review/);
      await page.waitForURL(/analysis/);
      await expect(/Your example was specific/);
      assert.equal(db.sessions.length, 1);
      assert.equal(completions, 1);
      assert.equal(db.analyses.length, 3);
      assert.equal(captures.length, 3);
      assert.ok(captures.every(c=>c.audio && c.video === !voice));
      for (const row of db.recordings) {
        assert.equal(/\.(audio\.webm|m4a)$/.test(row.video_url), voice);
        if (voice) assert.equal(row.eye_contact_percentage ?? null, null);
      }
      console.log(voice ? 'PASS three microphone-only recordings without a camera request' : 'PASS camera and microphone selected explicitly');
      assert.equal(errors.length, 0);
      console.log(
        'PASS synthetic single, resume, retry, compare, adaptive follow-up, finish and review',
      );
    }
    // The review and saved session must keep coaching available even when the
    // file is gone. A retry fetches fresh media without consuming a session.
    assert.equal(signingRequests, 0);
    for (const history of [false, true]) {
      if (history) await page.goto(origin + '/session/' + sessionId);
      await expect(/Your example was specific/);
      await expect(/What the recording shows/);
      assert.equal(await page.getByText(/Overall Presence|projected authority|settle nerves/).count(), 0);
      const before = signingRequests;
      playback = 'missing';
      await click(/^Review Recording$/);
      await expect(/You can still read the transcript below/);
      await expect(/Your example was specific/);
      await checkWidth();
      playback = 'expired';
      await click(/^Retry playback$/);
      await expect(/We couldn’t load this recording/);
      assert.equal(signingRequests, before + 2);
      playback = 'available';
      await click(/^Retry playback$/);
      const player = page.locator(voice ? 'audio[controls]' : 'video[controls]');
      await player.waitFor();
      await player.scrollIntoViewIfNeeded();
      await player.evaluate(el => { el.muted = true; void el.play().catch(() => {}); });
      await page.waitForFunction(() => document.querySelector('[aria-label="Recorded answer"]')?.currentTime > 0.15);
      assert.equal(signingRequests, before + 3);
      if (history) {
        await page.getByRole('button', { name: /Q1 · Take 1/ }).first().click();
        await page.getByRole('button', { name: voice ? /Q1 · Take 2/ : /Q2 · Take 1/ }).first().click();
        await btn(/^Review Recording$/).waitFor();
      } else {
        await click(/^Hide Recording$/);
      }
      assert.equal(await player.count(), 0);
    }
    assert.equal(errors.length, 0);
    assert.equal(completions, 1);
    console.log('PASS missing and expired media, successful retry and player cleanup on both review pages');
  } catch (e) {
    console.log(e.message.slice(0, 550));
    process.exitCode = 1;
  } finally {
    await page?.context().close();
    await browser.close();
  }
})();
