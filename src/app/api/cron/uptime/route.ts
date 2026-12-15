import { authorizedCron } from '@/services/smsPolicy';
import { checkUptime } from '../../../../../scripts/audit-health';

export const maxDuration = 100;
export const dynamic = 'force-dynamic';

// A second clock independent of GitHub Actions. No customer data, metered
// interview, messaging or credentials are passed to the public probes.
export async function GET(request: Request) {
  if (!authorizedCron(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const failures = await checkUptime('public');
  const receipt = { at: new Date().toISOString(), ok: !failures.length, failures };
  const log = receipt.ok ? console.info : console.error;
  log('pitcht-uptime-v1', JSON.stringify(receipt));
  return Response.json(receipt, { status: receipt.ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
