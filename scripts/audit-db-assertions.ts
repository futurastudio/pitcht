/** Poll one known synthetic session while the browser finishes its background saves. */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Fixture } from './audit-fixtures';
import { fixtureSession, ownsClip, requireData, type AuditAccount } from './audit-test-accounts';

export async function persistedAnswer(sb: SupabaseClient, account: AuditAccount, fixture: Fixture) {
  const session = await fixtureSession(sb, account, fixture);
  if (!session) return;
  const rows = requireData(await sb.from('recordings')
    .select('video_url, transcript, duration, words_per_minute, analyses(summary)')
    .eq('session_id', session.id).limit(2));
  const row = rows[0];
  if (rows.length > 1 || row?.analyses?.length > 1) throw new Error('Duplicate audit result.');
  const summary = row?.analyses?.[0]?.summary?.trim();
  if (!row || !row.video_url || !ownsClip(row.video_url, account.userId, session.id) ||
      !row.transcript?.trim() || !(row.duration > 0) || !(row.words_per_minute > 0) || !summary) return;
  return { summary: String(summary), sessionId: String(session.id), questionCount: session.questions[0]?.count };
}
