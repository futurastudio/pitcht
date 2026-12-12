// Dependency-free. Never include raw provider messages or response bodies in CI logs.
const components = ['database', 'storage', 'anthropic', 'openai'] as const;
const appUrl = 'https://app.pitcht.us/api/health';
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
  if (status !== 200) return 'Health endpoint returned HTTP ' + status;
  if (!isObject(body) || !isObject(body.checks)) return 'Malformed health payload';
  if (!fresh(body.timestamp, now, 5 * 60_000)) return 'Health timestamp is missing or stale';
  const checks = body.checks;
  const failed = components.filter((name) => {
    const check = checks[name];
    return !isObject(check) || check.status !== 'pass';
  });
  if (failed.length) return 'Check these services in Vercel and Supabase — ' + failed.join(', ');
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

async function probe(heartbeat: boolean): Promise<string | null> {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(heartbeat ? auditRuns : appUrl, {
    signal: AbortSignal.timeout(15_000),
    cache: 'no-store',
    redirect: 'error',
    headers: heartbeat && token ? { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' } : {},
  });
  const body: unknown = await response.json().catch(() => null);
  if (!heartbeat) return healthFailure(response.status, body);
  if (response.status !== 200) return 'GitHub audit lookup returned HTTP ' + response.status;
  return hasFreshInterview(body) ? null :
    'No successful interview within 26 hours. Check audit.yml activity, secrets and failed jobs.';
}

async function main() {
  const heartbeat = process.argv[2] === '--heartbeat';
  let failure: string | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, attempt * 10_000));
    failure = await probe(heartbeat).catch(() => 'Probe request failed. Check DNS, connectivity and timeouts.');
    if (!failure) {
      console.log(heartbeat ? 'Interview audit is current.' : 'All four health checks passed.');
      return;
    }
  }
  console.error('::error::' + failure);
  process.exitCode = 1;
}

if (process.argv[1]?.endsWith('/audit-health.ts')) void main();
