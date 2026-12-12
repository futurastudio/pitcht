import type { SupabaseClient } from '@supabase/supabase-js';

export interface AuditRun {
  startedAt: Date;
  checkpoints: Record<string, { verdict: 'PASS' | 'FAIL'; reason: string }>;
  failedReason?: string;
  accountUsed?: string;
}

export const requiredCheckpoints = ['login', 'questions', 'transcription_and_feedback', 'completion', 'history', 'playback', 'cleanup'];

export function passed(run: AuditRun): boolean {
  return !run.failedReason && requiredCheckpoints.every((name) => run.checkpoints[name]?.verdict === 'PASS') &&
    Object.values(run.checkpoints).every((entry) => entry.verdict === 'PASS');
}

export async function persistRun(sb: SupabaseClient, run: AuditRun) {
  const finishedAt = new Date();
  const success = passed(run);
  const runId = process.env.GITHUB_RUN_ID;
  const { error } = await sb.from('audit_runs').insert({
    started_at: run.startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    trigger: 'manual',
    commit_sha: process.env.GITHUB_SHA,
    env: 'production',
    verdict: success ? 'PASS' : 'FAIL',
    failed_stage: success ? null : 'e2e',
    failed_reason: success ? null : run.failedReason || 'Incomplete audit',
    checkpoints: run.checkpoints,
    duration_ms: finishedAt.getTime() - run.startedAt.getTime(),
    artifact_url: runId && /^\d+$/.test(runId)
      ? 'https://github.com/futurastudio/pitcht/actions/runs/' + runId : undefined,
    account_used: run.accountUsed,
  });
  if (error) throw new Error('Could not persist the audit result.');
}
