import { sendReminder, smsDatabase } from '@/services/smsAgent';
import { authorizedCron } from '@/services/smsPolicy';

export async function GET(request: Request) {
  if (!authorizedCron(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const results = { sent: 0, skipped: 0, errors: 0, total: 0 };
  try {
    const db = smsDatabase();
    const { data, error } = await db.from('sms_preferences').select('user_id, phone_number')
      .eq('sms_opt_in', true).is('sms_unsubscribed_at', null).not('phone_number', 'is', null);
    if (error || !data) throw new Error('SMS preferences unavailable');
    results.total = data.length;
    for (const row of data) {
      try {
        if (await sendReminder(db, row.user_id, row.phone_number)) results.sent++;
        else results.skipped++;
      } catch {
        results.errors++;
      }
    }
  } catch {
    results.errors++;
  }
  return Response.json(results, { status: results.errors ? 503 : 200 });
}
