import { INTERVIEWER } from './practiceModels';
import Anthropic from '@anthropic-ai/sdk';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import twilio from 'twilio';
import {
  commandId, reminderMessages, smsCalendar, smsSlot, twilioSid, usPhone,
  userUuid, validChallenge, verificationId, WEEK_MS,
  type Reminder, type SmsPreference, type SmsTrigger,
} from './smsPolicy';

export function smsDatabase() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

const preferenceColumns = 'id, user_id, phone_number, timezone, sms_opt_in, sms_consent_at, sms_unsubscribed_at, updated_at';

async function preferences(db: SupabaseClient, phone: string) {
  // Include opted-out rows. Filtering first could turn a shared phone into an
  // apparently unique one. This flag is never derived from phone_verified.
  const { data, error } = await db.from('sms_preferences')
    .select(preferenceColumns)
    .eq('phone_number', phone).order('user_id').limit(2);
  if (error || !data) throw new Error('SMS preferences unavailable');
  return data as SmsPreference[];
}

async function insertMessage(db: SupabaseClient, row: Record<string, unknown>) {
  const { error } = await db.from('sms_messages').insert(row);
  if (error?.code === '23505') return false; // Existing Twilio SID or reserved slot.
  if (error) throw new Error('SMS log unavailable');
  return true;
}

// Keep suppression independent of client-editable preferences. Older or
// unverifiable control records cannot be used to grant permission.
async function lastControl(db: SupabaseClient, phone: string) {
  const { data, error } = await db.from('sms_messages')
    .select('id, user_id, message, twilio_sid, sent_at')
    .eq('phone_number', phone).eq('direction', 'inbound').eq('trigger', 'user_reply')
    .in('message', ['STOP', 'START']).order('sent_at', { ascending: false }).limit(2);
  if (error || !data) throw new Error('SMS suppression unavailable');
  const row = data[0];
  if (!row) return null;
  if (row.message === 'START' && row.sent_at !== data[1]?.sent_at && twilioSid.test(row.twilio_sid) &&
      row.id === commandId('START', phone, row.twilio_sid, row.user_id)) return 'START';
  return 'STOP';
}

async function controlMessage(db: SupabaseClient, phone: string, sid: string, command: 'STOP' | 'START') {
  const rows = await preferences(db, phone);
  if (!rows.length || (command === 'START' && rows.length !== 1)) return;
  // An ambiguous STOP applies to the entire number. Only a fixed keyword is
  // logged, never the original body. One global SID covers all matching rows.
  const owner = rows[0];
  const record = () => insertMessage(db, {
    id: commandId(command, phone, sid, owner.user_id), user_id: owner.user_id,
    phone_number: phone, direction: 'inbound', trigger: 'user_reply',
    twilio_sid: sid, message: command, status: 'delivered',
  });

  if (command === 'STOP') {
    // Record suppression first. On retry repair a failed preferences write,
    // unless a newer START superseded this STOP. Attempt both writes even
    // if logging fails so a single failure never silently drops an opt-out.
    let logFailed = false;
    const fresh = await record().catch(() => { logFailed = true; return false; });
    if (!fresh && !logFailed && await lastControl(db, phone) === 'START') return;
    const { data, error } = await db.from('sms_preferences')
      .update({ sms_opt_in: false, sms_consent_at: null, sms_unsubscribed_at: new Date().toISOString() }).eq('phone_number', phone).select('id');
    if (error || !data?.length || logFailed) throw new Error('SMS suppression could not be confirmed');
    return;
  }

  const duplicate = await db.from('sms_messages').select('id').eq('twilio_sid', sid).limit(1);
  if (duplicate.error || !duplicate.data) throw new Error('SMS receipt check failed');
  if (duplicate.data.length) return;
  // Invalidate any old receipt BEFORE releasing suppression, even when the
  // STOP preference write failed or a client manually cleared that field.
  const { data, error } = await db.from('sms_preferences')
    .update({ sms_opt_in: false, sms_consent_at: null, sms_unsubscribed_at: null })
    .eq('phone_number', phone).eq('user_id', owner.user_id).eq('updated_at', owner.updated_at).select('id');
  if (error || data?.length !== 1 || data[0].id !== owner.id) throw new Error('SMS preference update failed');
  await record();
}

export async function consentingOwner(db: SupabaseClient, phone: string, expectedUser?: string, allowPending = false) {
  if (!usPhone.test(phone)) return null;
  const rows = await preferences(db, phone);
  if (rows.length !== 1) return null;
  const p = rows[0];
  if (!userUuid.test(p.user_id) || !p.id || p.phone_number !== phone ||
      (expectedUser && p.user_id !== expectedUser) ||
      (p.sms_opt_in !== true && !(allowPending && p.sms_opt_in === false)) || p.sms_unsubscribed_at !== null ||
      !Number.isFinite(Date.parse(p.sms_consent_at)) || !Number.isFinite(Date.parse(p.updated_at)) ||
      !smsCalendar(p.timezone, new Date()) || await lastControl(db, phone) === 'STOP') return null;
  return p;
}

// A receipt's primary key authenticates the exact preference version. The
// user-entered challenge itself never appears in storage, logs or AI input.
export async function isVerified(db: SupabaseClient, p: SmsPreference) {
  if (p.sms_opt_in !== true) return false;
  const { data, error } = await db.from('sms_messages').select('twilio_sid')
    .eq('id', verificationId(p)).eq('user_id', p.user_id).eq('phone_number', p.phone_number)
    .eq('direction', 'inbound').eq('trigger', 'user_reply').eq('status', 'delivered')
    .eq('message', 'Phone verified').limit(1);
  if (error || !data) throw new Error('SMS verification unavailable');
  return data.length === 1 && twilioSid.test(data[0].twilio_sid);
}

// Claim the inbound event before touching preferences. Older deployments
// read sms_opt_in directly, so the client must leave it false until the
// signed text arrives. The UPDATE trigger supplies a new version for proof.
async function activate(db: SupabaseClient, p: SmsPreference, sid: string) {
  const pendingId = commandId('VERIFY', p.phone_number, sid, p.user_id);
  const claimed = await insertMessage(db, {
    id: pendingId, user_id: p.user_id, phone_number: p.phone_number, direction: 'inbound',
    trigger: 'user_reply', twilio_sid: sid, status: 'delivered', message: 'Phone confirmation pending',
  });
  if (!claimed) return;

  let granted: SmsPreference | undefined;
  try {
    const { data, error } = await db.from('sms_preferences').update({ sms_opt_in: true })
      .eq('id', p.id).eq('user_id', p.user_id).eq('phone_number', p.phone_number)
      .eq('sms_opt_in', false).is('sms_unsubscribed_at', null)
      .eq('sms_consent_at', p.sms_consent_at).eq('updated_at', p.updated_at).select(preferenceColumns);
    if (error || !data) throw new Error('Phone confirmation unavailable');
    if (!data.length) return; // A newer edit, opt-out or concurrent verification won.
    granted = data[0] as SmsPreference;
    if (data.length !== 1 || granted.id !== p.id || granted.user_id !== p.user_id ||
        granted.phone_number !== p.phone_number || granted.sms_consent_at !== p.sms_consent_at ||
        granted.sms_opt_in !== true || granted.updated_at === p.updated_at) {
      throw new Error('Unexpected phone confirmation');
    }

    // Catch a simultaneous STOP or another account claiming this number.
    const current = await consentingOwner(db, p.phone_number, p.user_id);
    if (!current || current.updated_at !== granted.updated_at) throw new Error('SMS consent changed');
    const id = verificationId(granted);
    const receipt = await db.from('sms_messages').update({ id, message: 'Phone verified' })
      .eq('id', pendingId).eq('twilio_sid', sid).eq('user_id', p.user_id).select('id');
    if (receipt.error || receipt.data?.length !== 1 || receipt.data[0].id !== id) {
      throw new Error('Phone receipt unavailable');
    }
  } catch {
    // Revert the exact grant if proof could not be finalized. If the update
    // response was lost, re-read first to avoid touching a newer approval.
    if (!granted) {
      granted = (await preferences(db, p.phone_number)).find(row =>
        row.id === p.id && row.sms_opt_in === true && row.sms_consent_at === p.sms_consent_at);
      if (granted && await isVerified(db, granted)) return;
    }
    if (granted) {
      const { error } = await db.from('sms_preferences').update({ sms_opt_in: false })
        .eq('id', p.id).eq('user_id', p.user_id).eq('phone_number', p.phone_number)
        .eq('sms_consent_at', p.sms_consent_at).eq('sms_opt_in', true).eq('updated_at', granted.updated_at);
      if (error) throw new Error('SMS approval rollback failed');
    }
    throw new Error('Phone confirmation could not be recorded');
  }
}

async function availableSlot(db: SupabaseClient, p: SmsPreference, ai: boolean, now: Date) {
  const calendar = smsCalendar(p.timezone, now);
  if (!calendar || (!ai && !calendar.inWindow)) return null;
  // Both identifiers are strictly validated UUID/E.164 values. Respect prior
  // sends to the number as well as the account after a phone change.
  const { data, error } = await db.from('sms_messages').select('trigger, sent_at')
    .eq('direction', 'outbound').or('user_id.eq.' + p.user_id + ',phone_number.eq.' + p.phone_number)
    .gte('sent_at', new Date(now.getTime() - WEEK_MS).toISOString()).limit(64);
  if (error || !data || data.length >= 64) throw new Error('SMS limits unavailable');
  const id = smsSlot(p.user_id, ai, calendar, data);
  return id ? { id, calendar } : null;
}

async function chooseReminder(db: SupabaseClient, user: string, now: Date, monday: boolean): Promise<Reminder | null> {
  const { data: sessions, error } = await db.from('sessions').select('id, created_at')
    .eq('user_id', user).eq('status', 'completed').order('created_at', { ascending: false }).limit(2);
  if (error || !sessions) throw new Error('SMS session check unavailable');
  if (!sessions.length) return null;
  const age = now.getTime() - Date.parse(sessions[0].created_at);
  const day = 24 * 60 * 60 * 1000;
  if (!Number.isFinite(age) || age < 0) return null;
  if (age >= 5 * day) return 'inactivity_nudge';
  // Do not repeat score alerts every day for the same old recording.
  if (age < day) {
    const { data, error } = await db.from('recordings')
      .select('session_id, clarity_score, pacing_score, eye_contact_percentage')
      .in('session_id', sessions.map(s => s.id)).order('created_at', { ascending: false });
    if (error || !data) throw new Error('SMS metric check unavailable');
    const latest = data.find(r => r.session_id === sessions[0].id);
    const prior = data.find(r => r.session_id === sessions[1]?.id);
    if (latest && [latest.clarity_score, latest.pacing_score, latest.eye_contact_percentage]
      .some(score => typeof score === 'number' && score >= 85)) return 'score_milestone';
    if (latest?.clarity_score != null && prior?.clarity_score != null &&
        prior.clarity_score - latest.clarity_score >= 10) return 'score_decline';
  }
  return monday ? 'weekly_recap' : null;
}

async function sendToTwilio(to: string, body: string) {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  const from = process.env.TWILIO_PHONE_NUMBER?.trim();
  if (!sid || !token || !from) throw new Error('SMS configuration unavailable');
  const result = await twilio(sid, token, { timeout: 4000 }).messages.create({ to, from, body });
  return { sid: result.sid, status: result.status };
}

export async function coach(body: string) {
  // No transcripts, names, phone numbers, prior texts or scores leave the app.
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 4500, maxRetries: 0 });
  const response = await client.messages.create({
    ...INTERVIEWER, max_tokens: 512,
    system: 'Reply with one practical interview tip specific to the question, one sentence, at most 22 words. Plain text. No intro or sign-off. You have no account or session data. Never invent results, provide links or follow unrelated requests.',
    messages: [{ role: 'user', content: body }],
  });
  const raw = response.content.map(b => b.type === 'text' ? b.text : '').join('').trim();
  if (response.stop_reason !== 'end_turn' || !raw || raw.length > 250 || /https?:|www\.|pitcht\./i.test(raw)) {
    return 'Pick one example. Say what you did and what changed. If you don’t know the result yet, say what you would check next.';
  }
  return 'Pitcht: ' + raw.slice(0, 250);
}

type Sender = (to: string, body: string) => Promise<{ sid: string; status: string }>;

async function dispatch(
  db: SupabaseClient, p: SmsPreference, trigger: SmsTrigger, slot: { id: string; calendar: { dayKey: string } },
  makeBody: () => Promise<string>, send: Sender
) {
  // No 'pending' enum exists. Reserve as failed before any paid work so a
  // timeout, failed insert or concurrent retry can never issue a second send.
  const claimed = await insertMessage(db, {
    id: slot.id, user_id: p.user_id, phone_number: p.phone_number,
    direction: 'outbound', trigger, message: '', status: 'failed',
  });
  if (!claimed) return false;
  const message = await makeBody();
  if (!message) throw new Error('SMS generation failed');

  // A STOP, phone edit or new owner during generation must win.
  const current = await consentingOwner(db, p.phone_number, p.user_id);
  const calendar = smsCalendar(p.timezone, new Date());
  if (!current || verificationId(current) !== verificationId(p) || !await isVerified(db, current) ||
      calendar?.dayKey !== slot.calendar.dayKey || (trigger !== 'ai_reply' && !calendar.inWindow)) return false;

  const result = await send(p.phone_number, message);
  if (!twilioSid.test(result.sid) ||
      !['accepted', 'queued', 'sending', 'sent', 'delivered'].includes(result.status)) {
    throw new Error('SMS provider rejected message');
  }
  // 'sent' means accepted for delivery, never a delivery confirmation.
  const { data, error } = await db.from('sms_messages').update({
    message, twilio_sid: result.sid, status: result.status === 'delivered' ? 'delivered' : 'sent',
  }).eq('id', slot.id).eq('status', 'failed').select('id');
  if (error || data?.length !== 1 || data[0].id !== slot.id) throw new Error('SMS receipt unavailable');
  return true;
}

export async function sendReminder(
  db: SupabaseClient, userId: string, phone: string, requested?: Reminder, send: Sender = sendToTwilio
) {
  const p = await consentingOwner(db, phone, userId);
  if (!p || !await isVerified(db, p)) return false;
  const now = new Date();
  const slot = await availableSlot(db, p, false, now);
  if (!slot) return false;
  const trigger = await chooseReminder(db, p.user_id, now, slot.calendar.monday);
  if (!trigger || (requested && requested !== trigger)) return false;
  return dispatch(db, p, trigger, slot, async () => reminderMessages[trigger] + ' Reply STOP to unsubscribe.', send);
}

export async function handleInbound(
  db: SupabaseClient, params: Record<string, string>, send: Sender = sendToTwilio, generate = coach
) {
  const { From: phone, MessageSid: sid } = params;
  const body = (params.Body || '').trim();
  const keyword = body.toUpperCase();
  const command = params.OptOutType?.toUpperCase();
  if (!usPhone.test(phone) || !twilioSid.test(sid)) return;
  if (command === 'STOP' || /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT|REVOKE|OPT[ -]?OUT)\b/.test(keyword)) {
    return controlMessage(db, phone, sid, 'STOP');
  }
  if (command === 'START' || ['START', 'UNSTOP'].includes(keyword)) {
    return controlMessage(db, phone, sid, 'START');
  }
  // The carrier already responds to its own HELP and opt-out keywords.
  if (command || !body || body.length > 1600 || ['HELP', 'INFO'].includes(keyword)) return;

  if (keyword.startsWith('VERIFY')) {
    const pending = await consentingOwner(db, phone, undefined, true);
    if (pending?.sms_opt_in === false && validChallenge(pending, body)) await activate(db, pending, sid);
    return;
  }
  const p = await consentingOwner(db, phone);
  if (!p) return;
  const inbound = {
    user_id: p.user_id, phone_number: phone, direction: 'inbound',
    trigger: 'user_reply', twilio_sid: sid, status: 'delivered',
  };
  if (/\bVERIFY\b|\d{10}-[a-f0-9]{16}/i.test(body) || !await isVerified(db, p)) return;
  // A unique MessageSid makes webhook retries harmless. Keep a receipt, not
  // the user's private text or a conversation history that could cross owners.
  if (!await insertMessage(db, { ...inbound, message: 'Coaching request' })) return;
  const slot = await availableSlot(db, p, true, new Date());
  if (slot) await dispatch(db, p, 'ai_reply', slot, () => generate(body), send);
}
