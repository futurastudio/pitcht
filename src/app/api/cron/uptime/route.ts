import { uptimeNotice } from '@/services/uptimeNotice';
import { authorizedCron } from '@/services/smsPolicy';
import { checkUptime } from '../../../../../scripts/audit-health';

export const maxDuration = 100;
export const dynamic = 'force-dynamic';

// A second clock independent of GitHub Actions. No customer data, metered
// interview or credentials are passed to the public probes. Delivery occurs
// separately and only after all retry rounds fail in production.
export async function GET(request: Request) {
  if (!authorizedCron(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const failures = await checkUptime('public');
  const notice = failures.length && process.env.VERCEL_ENV === 'production'
    ? await uptimeNotice(process.env.RESEND_API_KEY) : 'not-needed';
  const receipt = { at: new Date().toISOString(), ok: !failures.length, failures, notice };
  const log = receipt.ok ? console.info : console.error;
  log('pitcht-uptime-v1', JSON.stringify(receipt));
  return Response.json(receipt, { status: receipt.ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
