import { MAX_CONTEXT_CHARS } from './practiceLimits';
import type { FeedbackImprovement } from '@/types/interview';

export function practiceContext(role: string, experience: string) {
  const note = experience.trim();
  return [role.trim(), note && 'Candidate experience or goal (optional) — ' + note].filter(Boolean).join('\n\n');
}

export function coachingContext(role: string, extra: string, previous?: string, tip?: string) {
  const prior = previous?.trim().slice(0, 2000);
  const extraContext = [extra.trim(), prior && 'Earlier take (for comparison only) — ' + prior,
    prior && tip && 'Previous coaching goal — ' + tip.slice(0, 300)].filter(Boolean).join('\n\n').slice(0, 4000);
  if (!extraContext) return role.slice(0, MAX_CONTEXT_CHARS);
  return [role.slice(0, MAX_CONTEXT_CHARS - extraContext.length - 2), extraContext].filter(Boolean).join('\n\n');
}

// Only quote text actually present in this answer. A missing or malformed
// probe is optional and cannot invalidate the student's saved recording.
export function groundedTip(item: FeedbackImprovement, transcript: string): FeedbackImprovement {
  const { evidence, followUp, ...tip } = item;
  const quote = typeof evidence === 'string' ? evidence.trim() : '';
  const question = typeof followUp === 'string' ? followUp.trim() : '';
  if (quote.length < 4 || quote.length > 180 || !transcript.includes(quote)) return tip;
  const valid = question.length >= 8 && question.length <= 220 && /^[^?\r\n]+\?$/.test(question) &&
    !/https?:|www\.|\S+@\S+|\[|\]/i.test(question);
  return valid ? { ...tip, evidence: quote, followUp: question } : { ...tip, evidence: quote };
}

export function checkCoaching(value: unknown, transcript: string) {
  const f = value as Record<string, unknown> | null;
  const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  const score = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
  if (!f || !text(f.summary) || !score(f.overallScore) ||
      [f.contentScore, f.communicationScore, f.deliveryScore].some(n => n != null && !score(n)) ||
      !Array.isArray(f.improvements) || !f.improvements.length ||
      !f.improvements.every(i => text(i?.area) && text(i.detail) && text(i.suggestion) && ['high', 'medium','low'].includes(i.priority) && (i.example == null || text(i.example))) ||
      !Array.isArray(f.strengths) || !f.strengths.every(s => text(s?.area) && text(s.detail)) ||
      !Array.isArray(f.nextSteps) || !f.nextSteps.every(text)) {
    throw new Error('Incomplete coaching response');
  }
  return f.improvements.map(item => groundedTip(item, transcript));
}
