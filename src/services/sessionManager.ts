import { recordingFormat } from '@/utils/recording';
/**
 * Session Manager Service
 * Handles all database operations for sessions, questions, recordings, and analyses
 */

import { supabase, uploadVideo, getVideoUrl as getVideoUrlFromStorage } from './supabase';
import type { SessionType, Question } from '@/types/interview';
import type { Diagnosis } from '@/utils/diagnosisTaxonomy';

// Re-export getVideoUrl for convenience
export { getVideoUrl } from './supabase';

/**
 * Analysis/Feedback data structure
 * Matches the structure from generate-feedback API
 */
export interface FeedbackData {
  overallScore: number;
  contentScore?: number;          // NEW: Content quality score
  communicationScore?: number;    // NEW: Communication effectiveness score
  deliveryScore?: number;         // NEW: Delivery score
  summary: string;
  communicationPatterns?: {       // NEW: Communication pattern analysis
    usedStructure?: string;
    clarityLevel?: string;
    concisenessLevel?: string;
    exampleQuality?: string;
  };
  strengths: Array<{ area: string; detail: string }>;
  improvements: Array<{
    area: string;
    detail: string;
    suggestion: string;
    example?: string;             // NEW: Framework examples
    priority: 'high' | 'medium' | 'low';
  }>;
  nextSteps: string[];
  diagnosis?: Diagnosis;             // NEW: single-pattern callout (see src/utils/diagnosisTaxonomy.ts)
}

/**
 * Recording metrics structure
 */
export interface RecordingMetrics {
  // Speech metrics
  wordsPerMinute?: number;
  fillerWordCount?: number;
  clarityScore?: number;
  pacingScore?: number;
  // Video metrics (Sprint 4/5A)
  eyeContactPercentage?: number;
  gazeStability?: number;
  dominantEmotion?: string;
  emotionConfidence?: number;
  presenceScore?: number;
}

/**
 * Create new practice session
 * @param userId - User ID from Supabase Auth
 * @param sessionType - Type of session (job-interview, presentation, sales-pitch)
 * @param context - Context/description for the session
 * @param questions - Generated questions for this session
 * @returns Session ID
 */
export async function createSession(
  userId: string,
  sessionType: SessionType,
  context: string,
  questions: Question[],
  requestId: string
): Promise<string> {
  const { data, error } = await supabase.rpc('start_pitcht_session', {
    p_id: requestId, p_owner: userId, p_type: sessionType, p_context: context,
    p_questions: questions.map(({ id, text, type, difficulty }) => ({ id, text, type, difficulty: difficulty ?? 3 })),
  });
  if (error || data !== requestId) throw new Error('Could not confirm practice setup.');
  return requestId;
}

type Take = {
  p_id: string; p_session: string; p_question: string; p_extension: string;
  p_bytes: number; p_duration: number;
};
const takeIds = new WeakMap<Blob, string>();
const pendingKey = (user: string, session: string) => 'pitcht_pending_take:' + user + ':' + session;

function clearPending(key: string, id: string) {
  try {
    if (JSON.parse(sessionStorage.getItem(key) || 'null')?.p_id === id) sessionStorage.removeItem(key);
  } catch { /* Restricted browser storage does not block an online save. */ }
}

async function confirmTake(take: Take, metrics: RecordingMetrics = {}) {
  const rounded = (value?: number) => value == null ? null : Math.round(value);
  const { data, error } = await supabase.rpc('save_pitcht_take', {
    p_id: take.p_id, p_session: take.p_session, p_question: take.p_question,
    p_extension: take.p_extension, p_duration: take.p_duration, p_bytes: take.p_bytes,
    p_metrics: {
      eye_contact_percentage: rounded(metrics.eyeContactPercentage),
      gaze_stability: rounded(metrics.gazeStability),
      dominant_emotion: metrics.dominantEmotion,
      emotion_confidence: rounded(metrics.emotionConfidence),
      presence_score: rounded(metrics.presenceScore),
    },
  });
  if (error || data !== take.p_id) throw new Error('Could not confirm the uploaded answer.');
}

// This tab stores only the identifiers, format, size and duration of the pending
// upload. The database checks the signed-in owner, question, file and byte count.
export async function resumePendingTake(user: string, session: string): Promise<boolean> {
  const key = pendingKey(user, session);
  try {
    const take: Take | null = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!take || take.p_session !== session || typeof take.p_id !== 'string') return false;
    await confirmTake(take);
    clearPending(key, take.p_id);
    return true;
  } catch { return false; } // Keep the pointer for another online attempt.
}

export async function saveRecording(
  userId: string, sessionId: string, questionId: string, videoBlob: Blob,
  duration: number, metrics: RecordingMetrics
): Promise<{ id: string; videoUrl: string }> {
  const retry = takeIds.has(videoBlob);
  const id = takeIds.get(videoBlob) ?? crypto.randomUUID();
  takeIds.set(videoBlob, id);
  const take: Take = {
    p_id: id, p_session: sessionId, p_question: questionId, p_bytes: videoBlob.size,
    p_duration: Math.round(duration), p_extension: recordingFormat(videoBlob.type).extension,
  };
  const key = pendingKey(userId, sessionId);
  try { sessionStorage.setItem(key, JSON.stringify(take)); } catch { /* In-memory retry still works. */ }
  const videoUrl = await uploadVideo(userId, sessionId, videoBlob, id, retry);
  await confirmTake(take, metrics);
  clearPending(key, id);
  return { id, videoUrl };
}

/**
 * Save AI analysis/feedback for a recording
 * @param recordingId - Recording ID
 * @param feedback - Feedback data from Claude
 */
export async function saveAnalysis(
  recordingId: string,
  feedback: FeedbackData
): Promise<void> {
  console.log(`📊 Saving analysis for recording: ${recordingId}`);

  // Idempotency guard (audit finding N3). Two writers can race to insert an
  // analysis for the same recording: the interview page generates feedback in
  // the background while the analysis page independently generates+saves if it
  // sees no row yet. Without a unique constraint this produced duplicate rows
  // and double Claude spend. Short-circuit if a row already exists.
  const { data: existing } = await supabase
    .from('analyses')
    .select('id')
    .eq('recording_id', recordingId)
    .limit(1);

  if (existing && existing.length > 0) {
    console.log(`↩︎ Analysis already exists for ${recordingId} — skipping duplicate save`);
    return;
  }

  const { error } = await supabase
    .from('analyses')
    .insert({
      recording_id: recordingId,
      overall_score: feedback.overallScore,
      content_score: feedback.contentScore || null,           // NEW
      communication_score: feedback.communicationScore || null, // NEW
      delivery_score: feedback.deliveryScore || null,          // NEW
      summary: feedback.summary,
      communication_patterns: feedback.communicationPatterns || null, // NEW
      strengths: feedback.strengths,
      improvements: feedback.improvements,
      next_steps: feedback.nextSteps,
      diagnosis: feedback.diagnosis ?? null,
    });

  // Once the unique index on analyses(recording_id) is applied in prod
  // (scripts/audit-fix-analyses-dedup.sql), a concurrent writer that wins the
  // race makes this insert fail with a unique violation (23505). That's the
  // desired outcome — the row exists — so treat it as success, not an error.
  if (error && error.code !== '23505') {
    console.error('Analysis save error:', error);
    throw new Error(`Failed to save analysis: ${error.message}`);
  }

  console.log(`✅ Analysis saved with communication coaching fields`);
}

/**
 * Mark session as completed
 * @param sessionId - Session ID
 */
export async function completeSession(sessionId: string): Promise<void> {
  // Only complete sessions with a real recording.
  const { data: recorded, error: lookupError } = await supabase
    .from('recordings')
    .select('id')
    .eq('session_id', sessionId)
    .limit(1);

  if (lookupError || !recorded?.length) {
    throw new Error('Could not verify a saved recording for this session.');
  }

  const { data, error } = await supabase
    .from('sessions')
    .update({ status: 'completed', completed_at: new Date().toISOString() })
    .eq('id', sessionId)
    .eq('status', 'in_progress')
    .select('id')
    .maybeSingle();
  if (error) throw new Error('Could not save session completion.');
  if (!data) {
    // A retry after a dropped response can already be complete.
    const { data: existing, error: readError } = await supabase.from('sessions')
      .select('status').eq('id', sessionId).single();
    if (readError || existing?.status !== 'completed') throw new Error('Cannot confirm completion.');
  }
}

/**
 * Get user's session history
 * @param userId - User ID
 * @param limit - Number of sessions to fetch (default: 50)
 * @returns Array of sessions with counts
 */
export async function getUserSessions(userId: string, limit: number = 50) {
  console.log(`📚 Fetching sessions for user: ${userId}`);

  const { data, error } = await supabase
    .from('sessions')
    .select(`
      id,
      session_type,
      context,
      status,
      created_at,
      completed_at,
      questions:questions(count),
      recordings:recordings(duration)
    `)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    console.error('Sessions fetch error:', error);
    throw new Error(`Failed to fetch sessions: ${error.message}`);
  }

  console.log(`✅ Found ${data.length} sessions`);
  return data;
}

/**
 * Get full session details with all recordings and analyses
 * @param sessionId - Session ID
 * @returns Session with questions, recordings, and analyses
 */
export async function getSessionDetails(sessionId: string) {
  console.log(`📖 Fetching session details: ${sessionId}`);

  const { data, error } = await supabase
    .from('sessions')
    .select(`
      *,
      questions (*),
      recordings (
        *,
        analyses (*)
      )
    `)
    .eq('id', sessionId)
    .single();

  if (error) {
    console.error('Session details fetch error:', error);
    throw new Error(`Failed to fetch session: ${error.message}`);
  }

  console.log(`✅ Session details loaded`);
  return data;
}

/**
 * Get a single recording with its analysis
 * @param recordingId - Recording ID
 * @returns Recording with analysis
 */
export async function getRecording(recordingId: string) {
  const { data, error } = await supabase
    .from('recordings')
    .select(`
      *,
      question:questions(*),
      analysis:analyses(*)
    `)
    .eq('id', recordingId)
    .single();

  if (error) {
    console.error('Recording fetch error:', error);
    throw new Error(`Failed to fetch recording: ${error.message}`);
  }

  // Get signed URL for video playback
  if (data.video_url) {
    const signedUrl = await getVideoUrlFromStorage(data.video_url);
    return {
      ...data,
      video_signed_url: signedUrl,
    };
  }

  return data;
}

/**
 * Delete a session and all associated data
 * (cascades to questions, recordings, analyses due to foreign keys)
 * @param sessionId - Session ID
 */
export async function deleteSession(sessionId: string): Promise<void> {
  console.log(`🗑️  Deleting session: ${sessionId}`);

  // Get all recordings to delete videos from storage
  const { data: recordings } = await supabase
    .from('recordings')
    .select('video_url')
    .eq('session_id', sessionId);

  // Delete session (cascades to all related records)
  const { error } = await supabase
    .from('sessions')
    .delete()
    .eq('id', sessionId);

  if (error) {
    console.error('Session deletion error:', error);
    throw new Error(`Failed to delete session: ${error.message}`);
  }

  // Delete videos from storage
  if (recordings && recordings.length > 0) {
    const videoPaths = recordings
      .filter(r => r.video_url)
      .map(r => r.video_url as string);

    if (videoPaths.length > 0) {
      const { error: storageError } = await supabase.storage
        .from('recordings')
        .remove(videoPaths);

      if (storageError) {
        console.error('Video deletion error:', storageError);
        // Don't throw - session is already deleted from database
      }
    }
  }

  console.log(`✅ Session deleted`);
}

/**
 * Get session statistics for a user
 * @param userId - User ID
 * @returns Statistics object
 */
export async function getUserStats(userId: string) {
  console.log(`📈 Fetching stats for user: ${userId}`);

  // Get total sessions
  const { count: totalSessions } = await supabase
    .from('sessions')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId);

  // Get completed sessions
  const { count: completedSessions } = await supabase
    .from('sessions')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('status', 'completed');

  // Get total recordings
  const { count: totalRecordings } = await supabase
    .from('recordings')
    .select('*, sessions!inner(*)', { count: 'exact', head: true })
    .eq('sessions.user_id', userId);

  // Get average scores (from analyses)
  const { data: analyses } = await supabase
    .from('analyses')
    .select('overall_score, recordings!inner(session_id), sessions!inner(user_id)')
    .eq('sessions.user_id', userId);

  const avgScore = analyses && analyses.length > 0
    ? Math.round(analyses.reduce((sum, a) => sum + (a.overall_score || 0), 0) / analyses.length)
    : 0;

  return {
    totalSessions: totalSessions || 0,
    completedSessions: completedSessions || 0,
    totalRecordings: totalRecordings || 0,
    averageScore: avgScore,
  };
}

/**
 * Get user progress data (all recordings with metrics for charts)
 * @param userId - User ID
 * @returns Array of recordings with metrics
 */
export async function getUserProgressData(userId: string) {
  console.log(`📊 Fetching progress data for user: ${userId}`);

  const { data, error } = await supabase
    .from('recordings')
    .select(`
      created_at,
      clarity_score,
      pacing_score,
      eye_contact_percentage,
      presence_score,
      filler_word_count,
      words_per_minute,
      sessions!inner(user_id)
    `)
    .eq('sessions.user_id', userId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('Progress data fetch error:', error);
    throw new Error(`Failed to fetch progress data: ${error.message}`);
  }

  console.log(`✅ Found ${data.length} recordings for progress tracking`);
  return data;
}
