// Dependency-free. Never include raw provider messages or response bodies in CI logs.
const components = ['database', 'storage', 'anthropic', 'openai'] as const;
const appOrigin = 'https://app.pitcht.us';
const scheduledRuns = 'https://api.github.com/repos/futurastudio/pitcht/actions/workflows/health.yml/runs?branch=main&event=schedule&status=success&per_page=10';
const auditRuns = 'https://api.github.com/repos/futurastudio/pitcht/actions/workflows/audit.yml/runs?branch=main&status=success&per_page=10';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fresh(timestamp: unknown, now: number, maxAge: number): boolean {
  if (typeof timestamp !== 'string') return false;
  const age = now - Date.parse(timestamp);
  return age >= -60_000 && age <= maxAge;
}

export function healthFailure(status: number, body: unknown, now = Date.now()): string | null {
  const http = status === 200 ? null : 'Health endpoint returned HTTP ' + status;
  if (!isObject(body) || !isObject(body.checks)) return http ?? 'Malformed health payload';
  if (!fresh(body.timestamp, now, 5 * 60_000)) return http ?? 'Health timestamp is missing or stale';
  const checks = body.checks;
  const failed = components.filter((name) => {
    const check = checks[name];
    return !isObject(check) || check.status !== 'pass';
  });
  if (failed.length) return [http, 'Check these services — ' + failed.join(', ')].filter(Boolean).join('. ');
  if (http) return http;
  return body.status === 'healthy' ? null : 'Unexpected overall health status';
}

export function hasFreshInterview(payload: unknown, now = Date.now()): boolean {
  if (!isObject(payload) || !Array.isArray(payload.workflow_runs)) return false;
  return payload.workflow_runs.some((run: unknown) =>
    isObject(run) && run.display_title === 'Pitcht verified interview' &&
    run.head_branch === 'main' && run.status === 'completed' && run.conclusion === 'success' &&
    fresh(run.created_at, now, 26 * 60 * 60_000)
  );
}

// This mode belongs on a separate runner. A disabled GitHub workflow cannot
// report its own absence. A manual run must never disguise a stopped schedule.
export function hasFreshSchedule(payload: unknown, now = Date.now()): boolean {
  if (!isObject(payload) || !Array.isArray(payload.workflow_runs)) return false;
  return payload.workflow_runs.some((run: unknown) =>
    isObject(run) && run.event === 'schedule' && run.head_branch === 'main' &&
    run.status === 'completed' && run.conclusion === 'success' &&
    fresh(run.created_at, now, 48 * 60 * 60_000)
  );
}

type Page = '/' | '/pricing' | 'landing';
const markers: Record<Page, RegExp[]> = {
  landing: [/\binterview/i, /\bpractice/i],
  '/': [/\bJob Interview\b/i, /\bInternship Interview\b/i, /\b(?:Start Session|Start practice|Practice one question)\b/i],
  '/pricing': [/\bPricing\b/i, /\bFree\b/i, /\bPro\b/i, /\bMonthly\b/i, /\bAnnual\b/i],
};

export function pageFailure(path: Page, html: string): string | null {
  // Ignore bootstrap scripts and styles. An empty shell, Vercel challenge or
  // custom 404 can return HTTP 200 without any visible practice or plan UI.
  const markup = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, ' ');
  const text = markup.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  if ((path === 'landing' ? !/href=["']https:\/\/app\.pitcht\.us(?:["'/?])/i.test(markup) : !/<main\b/i.test(markup)) || !/<h1\b/i.test(markup) || !/\bPitcht\b/i.test(text) ||
      !markers[path].every((term) => term.test(text))) {
    return path + ' is missing expected Pitcht content';
  }
  return null;
}

const publicPaths = ['/api/health', '/', '/pricing', 'landing'] as const;
type Target = (typeof publicPaths)[number] | '--heartbeat' | '--schedule-heartbeat';

async function probe(target: Target, get: typeof fetch): Promise<string | null> {
  const url = target === '--heartbeat' ? auditRuns :
    target === '--schedule-heartbeat' ? scheduledRuns : target === 'landing' ? 'https://pitcht.us/' : appOrigin + target;
  try {
    const response = await get(url, {
      method: 'GET', signal: AbortSignal.timeout(15_000),
      cache: 'no-store', redirect: 'error', credentials: 'omit',
    });
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (target === '/' || target === '/pricing' || target === 'landing') {
      if (response.status !== 200) return target + ' returned HTTP ' + response.status;
      if (type !== 'text/html') return target + ' did not return HTML';
      return pageFailure(target, await response.text());
    }
    const body: unknown = type === 'application/json' ? await response.json().catch(() => null) : null;
    if (target === '/api/health') return healthFailure(response.status, body);
    if (response.status !== 200 || !isObject(body) || !Array.isArray(body.workflow_runs)) {
      return 'Could not verify GitHub run history. HTTP ' + response.status;
    }
    if (target === '--schedule-heartbeat') return hasFreshSchedule(body) ? null :
      'No successful scheduled health check in 48 hours. Check health.yml for failures or inactivity suspension.';
    return hasFreshInterview(body) ? null :
      'No successful interview in 26 hours. Check the manual interview audit.';
  } catch {
    return target + ' request failed. Check DNS, redirects, connectivity and timeouts.';
  }
}

export async function checkUptime(
  mode: 'public' | '--heartbeat' | '--schedule-heartbeat' = 'public',
  get: typeof fetch = fetch,
  pause: (milliseconds: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
): Promise<string[]> {
  const targets: readonly Target[] = mode === 'public' ? publicPaths : [mode];
  let failures: string[] = [];
  // Require a single healthy round. Bound a run to three parallel rounds,
  // 15s per request and 10s + 20s of backoff, including slow response bodies.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await pause(attempt * 10_000);
    const results = await Promise.all(targets.map((target) => probe(target, get)));
    failures = results.filter((result): result is string => result !== null);
    if (!failures.length) break;
  }
  return failures;
}

async function main() {
  const mode = process.argv[2] ?? 'public';
  if (mode !== 'public' && mode !== '--heartbeat' && mode !== '--schedule-heartbeat') {
    throw new Error('Expected no flag, --heartbeat or --schedule-heartbeat.');
  }
  const failures = await checkUptime(mode);
  if (failures.length) {
    for (const issue of failures) console.error('::error::' + issue);
    process.exitCode = 1;
    return;
  }
  if (mode === 'public') console.log('Landing, interview and pricing pages passed. Database, storage, Anthropic and OpenAI health signals passed.');
  else console.log(mode === '--heartbeat' ? 'Interview audit is current.' : 'The scheduled health check is current.');
}

if (process.argv[1]?.endsWith('/audit-health.ts')) void main();
