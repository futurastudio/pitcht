import type { SessionType } from '@/types/interview';

export interface PracticeDraft {
  type: SessionType;
  single: boolean;
  context: string;
  experience: string;
  focus?: string;
}
const key = 'pitcht_setup_return';
const maxAge = 10 * 60_000;

// Same tab only. No job descriptions, transcripts or personal notes in URLs.
export function rememberDraft(draft?: PracticeDraft) {
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify({ draft, at: Date.now() }));
    else sessionStorage.removeItem(key);
  } catch { /* A blocked storage API must not prevent login. */ }
}

export function bindDraftToLogin(owner: string) {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (value && !value.owner && Date.now() - value.at < maxAge) {
      sessionStorage.setItem(key, JSON.stringify({ ...value, owner }));
    } else rememberDraft();
  } catch { rememberDraft(); }
}

export function takeDraft(owner: string): PracticeDraft | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (value?.owner !== owner || !(Date.now() - value.at < maxAge)) return;
    const draft = value.draft;
    if ((draft?.focus == null || (typeof draft.focus === 'string' && draft.focus.length <= 100)) &&
        typeof draft?.context === 'string' && typeof draft?.experience === 'string' &&
        typeof draft?.single === 'boolean' && ['job-interview','internship-interview','presentation'].includes(draft.type)) return draft;
  } catch { /* Continue to dashboard. */ }
  finally { rememberDraft(); }
}
