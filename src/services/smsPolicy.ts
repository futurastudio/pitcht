import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const reminderMessages = {
  inactivity_nudge: 'Pitcht reminder. Have ten minutes to practice an interview answer? https://app.pitcht.us',
  weekly_recap: 'Your Pitcht weekly check-in. Review your progress and choose one skill to practice at https://app.pitcht.us/history',
  score_milestone: 'Keep practicing with Pitcht. Sign in to review your latest feedback at https://app.pitcht.us/history',
  score_decline: 'Try one more practice answer with Pitcht. Review your coaching tips at https://app.pitcht.us/history',
};

export type Reminder = keyof typeof reminderMessages;
export type SmsTrigger = Reminder | 'ai_reply';

export function isReminder(value: unknown): value is Reminder {
  return typeof value === 'string' && Object.hasOwn(reminderMessages, value);
}

export function authorizedCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || secret === 'undefined' || secret === 'null') return false;
  const provided = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + secret);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// Compare actual instants on the recipient's calendar. Local midnight need
// not fall at 00:00 UTC and the DST transition day may have 23 or 25 hours.
export function smsCalendar(timezone: string, now: Date) {
  if (typeof timezone !== 'string' || !timezone.trim()) return null;
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      weekday: 'short', hour: '2-digit', hourCycle: 'h23',
    });
    function parts(date: Date) {
      return Object.fromEntries(formatter.formatToParts(date).map(p => [p.type, p.value]));
    }
    const { year, month, day, hour, weekday } = parts(now);
    return {
      dayKey: [year, month, day].join('-'),
      monday: weekday === 'Mon',
      inWindow: Number(hour) >= 9 && Number(hour) < 20,
      isToday(instant: string) {
        const d = parts(new Date(instant));
        return d.year === year && d.month === month && d.day === day;
      },
    };
  } catch {
    return null;
  }
}

type Calendar = NonNullable<ReturnType<typeof smsCalendar>>;

// Failure and unknown delivery both consume the slot. Losing a reminder is
// safer than sending twice after a timeout between Twilio and the database.
export function smsSlot(
  userId: string,
  ai: boolean,
  calendar: Calendar,
  lastWeek: { trigger: string | null; sent_at: string }[]
): string | null {
  const today = lastWeek.filter(m => calendar.isToday(m.sent_at));
  const replies = today.filter(m => m.trigger === 'ai_reply').length;
  if (ai) {
    if (replies >= 3) return null;
  } else {
    if (!calendar.inWindow || today.length || lastWeek.filter(m => m.trigger !== 'ai_reply').length >= 3) return null;
  }
  // Use the existing UUID primary key for atomic exclusion across concurrent
  // requests, including cron and the manual dispatch route sharing one slot.
  const id = createHash('sha256')
    .update([userId, calendar.dayKey, ai ? 'reply-' + replies : 'reminder'].join(':'))
    .digest('hex').slice(0, 32);
  return uuid(id);
}

export const usPhone = /^\+1[2-9]\d{9}$/;
export const twilioSid = /^SM[0-9a-f]{32}$/i;
export const userUuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// Do not issue a challenge when there is no configured receiver to verify it.
export function smsWebhook() {
  const base = process.env.NEXT_PUBLIC_APP_URL?.trim() || process.env.NEXT_PUBLIC_URL?.trim();
  const account = process.env.TWILIO_ACCOUNT_SID?.trim();
  const to = process.env.TWILIO_PHONE_NUMBER?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  if (!base || !account || !to || !usPhone.test(to) || !token) return null;
  try {
    const url = new URL('/api/sms/inbound', base);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return { account, token, to, url: url.href };
  } catch {
    return null;
  }
}

export type SmsPreference = {
  id: string;
  user_id: string;
  phone_number: string;
  timezone: string;
  sms_opt_in: boolean;
  sms_consent_at: string;
  sms_unsubscribed_at: string | null;
  updated_at: string;
};

function signature(purpose: string, ...values: string[]) {
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  if (!token) throw new Error('SMS verification unavailable');
  return createHmac('sha256', token).update(JSON.stringify(['pitcht:sms:v1', purpose, ...values])).digest('hex');
}

function uuid(hex: string) {
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}

// sms_preferences.updated_at is refreshed by the Postgres BEFORE UPDATE trigger.
// Include consent, owner and destination explicitly as well as the row version.
function consent(p: SmsPreference) {
  const receiver = smsWebhook();
  if (!receiver) throw new Error('SMS sender unavailable');
  return [p.id, p.user_id, p.phone_number, p.sms_consent_at, p.updated_at, p.timezone, receiver.to];
}

export function verificationId(p: SmsPreference) {
  return uuid(signature('verified', ...consent(p)));
}

export function commandId(command: string, phone: string, sid: string, user: string) {
  return uuid(signature('command', command, phone, sid, user));
}

const lifetime = 10 * 60;
function code(p: SmsPreference, expires: string) {
  return signature('challenge', ...consent(p), expires).slice(0, 16).toUpperCase();
}

export function makeChallenge(p: SmsPreference, now = Date.now()) {
  const expires = String(Math.floor(now / 1000) + lifetime);
  return {
    verified: false,
    to: process.env.TWILIO_PHONE_NUMBER?.trim(),
    text: 'VERIFY ' + expires + '-' + code(p, expires),
    expiresAt: new Date(Number(expires) * 1000).toISOString(),
  };
}

export function validChallenge(p: SmsPreference, body: string, now = Date.now()) {
  const match = /^VERIFY (\d{10})-([A-F0-9]{16})$/i.exec(body);
  if (!match) return false;
  const remaining = Number(match[1]) - Math.floor(now / 1000);
  return remaining > 0 && remaining <= lifetime &&
    timingSafeEqual(Buffer.from(match[2].toUpperCase()), Buffer.from(code(p, match[1])));
}
