/**
 * Supabase Client Service
 * Provides Supabase client and helper functions for video storage
 */

import { captureIssue, recordingFormat } from '@/utils/recording';
import { matchesReturn, returnIntent } from '@/utils/authReturn';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables');
}

/**
 * Supabase client (uses anon key + RLS for security)
 * Safe to use on client-side - RLS policies protect data
 *
 * detectSessionInUrl: true — required so Supabase can parse the #access_token=
 * hash that Google OAuth redirects back with. Stripe return URLs use query params
 * (?session_id=, /success, /settings) which do NOT contain access_token, so
 * Supabase will not misfire on them.
 *
 * persistSession: true — keeps the session in localStorage so returning from
 * an external domain (Stripe checkout) does not log the user out.
 *
 * autoRefreshToken: true — silently refreshes the JWT before it expires so
 * users are never kicked out mid-session.
 */
const intent = typeof window === 'undefined' ? undefined : returnIntent(window.location);

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

// Subscribe during client creation so React hydration cannot miss the initial
// redirect event. An existing browser session alone never completes a return.
export const authReturn = new Promise<{ intent: 'google' | 'recovery'; owner: string } | null>(resolve => {
  if (!intent) return resolve(null);
  const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
    if (!session || !matchesReturn(intent, event, session.user.app_metadata?.provider)) return;
    clearTimeout(timeout);
    subscription.unsubscribe();
    resolve({ intent, owner: session.user.id });
  });
  const timeout = setTimeout(() => {
    subscription.unsubscribe();
    resolve(null);
  }, 15_000);
});

/**
 * Upload video to Supabase Storage
 * @param userId - User ID (for organizing files)
 * @param sessionId - Session ID (for organizing files)
 * @param videoBlob - Video blob to upload
 * @returns Storage path of uploaded video
 */
export async function uploadVideo(
  userId: string,
  sessionId: string,
  videoBlob: Blob,
  recordingId: string,
  retry: boolean
): Promise<string> {
  const format = recordingFormat(videoBlob.type);
  const issue = captureIssue(videoBlob.size, format.audioOnly);
  if (issue) throw new Error(issue);
  const fileSizeMB = (videoBlob.size / (1024 * 1024)).toFixed(2);
  const fileName = [userId, sessionId, recordingId + '.' + format.extension].join('/');

  const { data, error } = await supabase.storage
    .from('recordings')
    .upload(fileName, videoBlob, {
      contentType: format.type,
      upsert: false,
    });

  if (error) {
    // The previous upload may have committed even if its response was lost.
    // Never overwrite it. The database must also verify its exact path and size.
    if (retry && ('statusCode' in error && String(error.statusCode) === '409' ||
      'error' in error && error.error === 'Duplicate' || /already exists/i.test(error.message))) return fileName;

    // Provide helpful error messages
    if (error.message.includes('exceeded the maximum allowed size')) {
      throw new Error(`Recording is too large (${fileSizeMB}MB). Please keep recordings under 3 minutes.`);
    }

    throw new Error(`Failed to upload recording: ${error.message}`);
  }

  if (data.path !== fileName) throw new Error('Unexpected recording location.');
  return data.path;
}

/**
 * Get signed URL for private video
 * Signed URLs expire after 1 hour for security
 * @param path - Storage path from uploadVideo()
 * @returns Signed URL for video playback
 */
export async function getVideoUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from('recordings')
    .createSignedUrl(path, 3600); // 1 hour expiry

  if (error) {
    throw new Error(`Failed to get video URL: ${error.message}`);
  }

  return data.signedUrl;
}

/**
 * Delete video from storage
 * @param path - Storage path to delete
 */
export async function deleteVideo(path: string): Promise<void> {
  const { error } = await supabase.storage
    .from('recordings')
    .remove([path]);

  if (error) {
    throw new Error(`Failed to delete video: ${error.message}`);
  }

  console.log(`🗑️  Video deleted: ${path}`);
}

/**
 * Get current user from Supabase Auth
 * Returns null if not authenticated
 */
export async function getCurrentUser() {
  const { data: { user }, error } = await supabase.auth.getUser();

  if (error) {
    console.error('Error getting current user:', error);
    return null;
  }

  return user;
}

/**
 * Check if user is authenticated
 */
export async function isAuthenticated(): Promise<boolean> {
  const user = await getCurrentUser();
  return user !== null;
}
