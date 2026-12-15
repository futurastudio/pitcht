import { sendReminder, smsDatabase } from '@/services/smsAgent';
import { authorizedCron, isReminder, userUuid } from '@/services/smsPolicy';

export async function POST(request: Request) {
  if (!authorizedCron(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const input = await request.json().catch(() => null);
  if (typeof input?.userId !== 'string' || !userUuid.test(input.userId) || !isReminder(input.trigger)) {
    return Response.json({ error: 'Invalid reminder request' }, { status: 400 });
  }
  try {
    const db = smsDatabase();
    const { data, error } = await db.from('sms_preferences').select('phone_number')
      .eq('user_id', input.userId).maybeSingle();
    if (error) throw new Error('SMS preferences unavailable');
    const sent = !!data?.phone_number && await sendReminder(db, input.userId, data.phone_number, input.trigger);
    return Response.json({ sent, skipped: !sent });
  } catch {
    return Response.json({ error: 'Could not confirm SMS dispatch' }, { status: 503 });
  }
}
