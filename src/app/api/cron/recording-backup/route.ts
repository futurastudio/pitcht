import { authorizedCron } from '@/services/smsPolicy';
import { runRecovery } from '@/services/mediaRecovery';
import { recoveryStore } from '@/services/mediaStorage';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (process.env.VERCEL_ENV !== 'production' || !authorizedCron(request)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  let result;
  try {
    result = await runRecovery(recoveryStore());
  } catch {
    result = { ok: false, error: 'Check backup permissions, inventory and lease' };
  }
  const receipt = { at: new Date().toISOString(), ...result };
  const log = result.ok ? console.info : console.error;
  log('pitcht-backup-v1', JSON.stringify(receipt));
  return Response.json(receipt, { status: result.ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
