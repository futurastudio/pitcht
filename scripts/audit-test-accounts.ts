/** One randomly tagged synthetic identity per interview. No password pool,
 * email search, customer reset command, subscription updates, or global wipes.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { Fixture } from './audit-fixtures';

export interface AuditAccount {
  runId: string;
  email: string;
  password: string;
  userId: string;
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function auditAdmin(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (process.env.PITCHT_AUDIT_ENABLED !== 'true' || !key || !url || !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url)) {
    throw new Error('Interview audit requires explicit opt-in and Supabase configuration.');
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function verifyIdentity(
  user: Pick<User, 'email' | 'id' | 'app_metadata' | 'user_metadata'> | null,
  account: AuditAccount
) {
  if (!user || !uuid.test(account.runId) || !uuid.test(account.userId) ||
      account.email !== 'audit-e2e-' + account.runId + '@pitcht.test' ||
      user.id !== account.userId || user.email !== account.email ||
      user.app_metadata?.pitcht_audit_run !== account.runId ||
      user.user_metadata?.is_audit_account !== true) {
    throw new Error('Refused unverified audit identity.');
  }
}

export async function createAccount(sb: SupabaseClient): Promise<AuditAccount> {
  const runId = randomUUID();
  const email = 'audit-e2e-' + runId + '@pitcht.test';
  const password = randomBytes(28).toString('hex') + 'aQ7!';
  const { data, error } = await sb.auth.admin.createUser({
    email, password, email_confirm: true,
    app_metadata: { pitcht_audit_run: runId },
    user_metadata: { is_audit_account: true },
  });
  if (error || !data.user) throw new Error('Synthetic account creation failed.');
  const account = { runId, email, password, userId: data.user.id };
  verifyIdentity(data.user, account);
  return account;
}

export function requireData<T>(result: { data: T | null; error: unknown }): T {
  if (result.error || result.data === null) throw new Error('Audit data operation failed.');
  return result.data;
}

export async function fixtureSession(sb: SupabaseClient, account: AuditAccount, fixture: Fixture) {
  const sessions = requireData(await sb.from('sessions')
    .select('id, user_id, context, session_type, status, questions(count)')
    .eq('user_id', account.userId).limit(2));
  const session = sessions[0];
  if (sessions.length > 1 || (session && (
    !uuid.test(session.id) || session.user_id !== account.userId ||
    session.context !== fixture.jd.trim() || session.session_type !== fixture.sessionType
  ))) throw new Error('Unexpected session on the audit identity.');
  return session;
}

export function ownsClip(path: string, userId: string, sessionId: string): boolean {
  return uuid.test(userId) && uuid.test(sessionId) &&
    path.startsWith(userId + '/' + sessionId + '/') && /^(?:\d{13}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.(?:webm|mp4|audio\.webm|m4a)$/.test(path.split('/').slice(2).join('/'));
}

export async function removeFixture(sb: SupabaseClient, account: AuditAccount, fixture: Fixture) {
  // Server-issued tag and exact UUID are required. User-editable metadata alone is insufficient.
  const current = await sb.auth.admin.getUserById(account.userId);
  if (current.error) throw new Error('Could not verify synthetic account.');
  verifyIdentity(current.data.user, account);
  const subscribed = requireData(await sb.from('subscriptions').select('id').eq('user_id', account.userId).limit(1));
  if (subscribed.length) throw new Error('Refused to clean up a subscribed account.');

  const session = await fixtureSession(sb, account, fixture);
  const bucket = sb.storage.from('recordings');
  const list = async (prefix: string) => requireData(await bucket.list(prefix, { limit: 2 }));
  const folders = await list(account.userId);
  if (folders.length > 1 || folders.some((entry) => entry.name !== session?.id)) {
    throw new Error('Unexpected storage prefix on test account.');
  }
  if (session) {
    const prefix = account.userId + '/' + session.id;
    const media = (await list(prefix)).map((file) => prefix + '/' + file.name);
    const rows = requireData(await sb.from('recordings').select('video_url').eq('session_id', session.id).limit(2));
    // A failed insert can leave just the blob. Never derive a deletion target from a database URL.
    if (media.length > 1 || rows.length > 1 ||
        media.some((path) => !ownsClip(path, account.userId, session.id)) ||
        rows.some((row) => !media.includes(row.video_url))) {
      throw new Error('Unexpected media on test account.');
    }
    if (media.length) requireData(await bucket.remove(media));
    if ((await list(prefix)).length) throw new Error('Test media cleanup failed.');
    const deleted = requireData(await sb.from('sessions').delete()
      .eq('id', session.id).eq('user_id', account.userId).select('id'));
    if (deleted.length !== 1 || deleted[0].id !== session.id) throw new Error('Test session cleanup failed.');
    for (const table of ['questions', 'recordings']) {
      const remaining = requireData(await sb.from(table).select('id').eq('session_id', session.id).limit(1));
      if (remaining.length) throw new Error('Related audit rows remain.');
    }
  }
  if ((await list(account.userId)).length || await fixtureSession(sb, account, fixture)) {
    throw new Error('Synthetic account still contains data.');
  }
  const removed = await sb.auth.admin.deleteUser(account.userId);
  if (removed.error) throw new Error('Audit identity deletion failed.');
  // Auth may return an empty success payload. Confirm absence by the same
  // guarded ID. A stale user, permissions failure or outage must fail the run.
  const check = await sb.auth.admin.getUserById(account.userId);
  if (check.data.user || check.error?.status !== 404 || check.error.code !== 'user_not_found') {
    throw new Error('Audit identity deletion unconfirmed.');
  }
}
