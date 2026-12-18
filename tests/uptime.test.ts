import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { checkUptime, hasFreshSchedule, pageFailure } from '../scripts/audit-health';

const html = {
  '/': '<main><h1>Pitcht</h1> Job Interview <h3>Internship Interview</h3> Start Session</main>',
  '/pricing': '<main><h1>Pitcht Pricing</h1>Free Pro Monthly Annual</main>',
};
const health = () => ({
  status: 'healthy', timestamp: new Date().toISOString(),
  checks: Object.fromEntries(['database', 'storage', 'anthropic', 'openai'].map((key) => [key, { status: 'pass' }])),
});
const success = (url: string) => {
  if (url === 'https://pitcht.us/') return new Response('<h1>Pitcht interview practice</h1><a href="https://app.pitcht.us">Start</a>', { headers: { 'Content-Type': 'text/html' } });
  const path = new URL(url).pathname;
  if (path === '/' || path === '/pricing') {
    return new Response(html[path], { headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
  }
  return Response.json(health());
};
const neverWait = async () => { throw new Error('unexpected retry'); };
const noDelay = async () => {};

test('the scheduled job has no secrets, write permissions, email or paid flow', () => {
  const workflow = readFileSync('.github/workflows/health.yml', 'utf8');
  assert.deepEqual(workflow.match(/- cron: .+/g), ["- cron: '11 14 * * *'"]);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /github\.event_name == 'workflow_dispatch' && inputs\.check_heartbeat/);
  assert.match(workflow, /run: node scripts\/audit-health\.ts\n/);
  assert.doesNotMatch(workflow, /secrets\.|token:|: write|npm ci|playwright|continue-on-error|audit-digest|audit-e2e|GITHUB_TOKEN/i);
});

test('one healthy round needs only public GETs without credentials or redirects', async () => {
  const seen: string[] = [];
  const request: typeof fetch = async (input, options) => {
    seen.push(String(input));
    assert.equal(options?.method, 'GET');
    assert.equal(options?.credentials, 'omit');
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.cache, 'no-store');
    assert.ok(options?.signal);
    assert.equal(options.headers, undefined);
    return success(String(input));
  };
  assert.deepEqual(await checkUptime('public', request, neverWait), []);
  assert.deepEqual(seen.sort(), [
    'https://app.pitcht.us/', 'https://app.pitcht.us/api/health', 'https://app.pitcht.us/pricing', 'https://pitcht.us/',
  ]);
});

test('a 200-only shell, swapped pages and script-only markers fail content checks', () => {
  assert.ok(pageFailure('/', html['/pricing']));
  assert.ok(pageFailure('/pricing', html['/']));
  for (const wrapper of ['script', 'style']) {
    assert.ok(pageFailure('/', '<main><h1>Pitcht</h1><' + wrapper + '>' + html['/'] + '</' + wrapper + '></main>'));
  }
  assert.ok(pageFailure('/pricing', '<main><h1>Pitcht</h1><!-- Pricing Pro Free Monthly Annual --></main>'));
});

test('a timeout and transient outage recover within three bounded rounds', async () => {
  let healthCalls = 0;
  const waits: number[] = [];
  const errors = await checkUptime('public', async (input) => {
    if (String(input).endsWith('/api/health')) {
      healthCalls++;
      if (healthCalls === 1) throw new DOMException('timeout', 'TimeoutError');
      if (healthCalls === 2) return Response.json({}, { status: 503 });
    }
    return success(String(input));
  }, async (ms) => { waits.push(ms); });
  assert.deepEqual(errors, []);
  assert.equal(healthCalls, 3);
  assert.deepEqual(waits, [10_000, 20_000]);
});

test('a persistent failure reports each affected page and failed component without leaking payloads', async () => {
  let calls = 0;
  const errors = await checkUptime('public', async (input) => {
    calls++;
    if (String(input).endsWith('/pricing')) return new Response('private data', { status: 502 });
    if (String(input).endsWith('/')) throw new Error('private details');
    const body = health();
    return Response.json({
      ...body, status: 'unhealthy',
      checks: { ...body.checks, database: { status: 'fail', message: 'private' }, storage: { status: 'warn' } },
    }, { status: 503 });
  }, noDelay);
  assert.equal(calls, 12);
  assert.equal(errors.length, 4);
  assert.match(errors.join(' '), /503.*database, storage/);
  assert.match(errors.join(' '), /pricing returned HTTP 502/);
  assert.doesNotMatch(errors.join(' '), /private/);
});

test('health and page checks reject wrong response types', async () => {
  const errors = await checkUptime('public', async (input) => {
    if (String(input).endsWith('/api/health')) return new Response(JSON.stringify(health()));
    return new Response(html['/pricing']);
  }, noDelay);
  assert.equal(errors.length, 4);
});

test('a manual run cannot obscure a suspended or stale GitHub schedule', async () => {
  const now = Date.now();
  const run = {
    event: 'schedule', head_branch: 'main', status: 'completed', conclusion: 'success',
    created_at: new Date(now).toISOString(),
  };
  assert.equal(hasFreshSchedule({ workflow_runs: [run] }, now), true);
  const deadline = now + 48 * 60 * 60_000;
  assert.equal(hasFreshSchedule({ workflow_runs: [run] }, deadline), true);
  assert.equal(hasFreshSchedule({ workflow_runs: [run] }, deadline + 1), false);
  for (const changed of [{ event: 'workflow_dispatch' }, { head_branch: 'other' },
    { conclusion: 'failure' }, { status: 'queued' }, { created_at: 'invalid' }]) {
    assert.equal(hasFreshSchedule({ workflow_runs: [{ ...run, ...changed }] }, now), false);
  }
  const missing = await checkUptime('--schedule-heartbeat', async (input) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'api.github.com');
    assert.match(url.pathname, /\/workflows\/health\.yml\/runs$/);
    assert.equal(url.searchParams.get('event'), 'schedule');
    return Response.json({ workflow_runs: [] });
  }, noDelay);
  assert.match(missing.join(' '), /48 hours.*inactivity/);
  const unavailable = await checkUptime('--schedule-heartbeat', async () => Response.json({}, { status: 403 }), noDelay);
  assert.match(unavailable.join(' '), /Could not verify GitHub/);
});

test('the independent clock is read-only, authenticated and records only a safe verdict', async t => {
  const { GET } = await import('../src/app/api/cron/uptime/route');
  const previous = process.env.CRON_SECRET;
  t.after(() => {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  });
  process.env.CRON_SECRET = 'fake-uptime-credential';
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.method, 'GET');
    assert.equal(init.headers, undefined);
    urls.push(url);
    return success(url);
  });
  const endpoint = 'https://local.invalid/api/cron/uptime';
  assert.equal((await GET(new Request(endpoint))).status, 401);
  assert.equal(urls.length, 0);
  const receipt = await GET(new Request(endpoint, { headers: { authorization: 'Bearer fake-uptime-credential' } }));
  assert.equal(receipt.status, 200);
  assert.equal((await receipt.json()).ok, true);
  assert.equal(urls.length, 4);
  const { crons } = JSON.parse(readFileSync('vercel.json', 'utf8'));
  assert.deepEqual(crons.filter((job: {path:string}) => job.path === '/api/cron/uptime'), [
    { path: '/api/cron/uptime', schedule: '34 * * * *' },
  ]);
});
