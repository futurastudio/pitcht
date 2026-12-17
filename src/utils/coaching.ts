import { compareTakes } from './compareTakes';
import { MAX_CONTEXT_CHARS } from './practiceLimits';
import { DIAGNOSIS_PATTERNS, type Diagnosis } from './diagnosisTaxonomy';
import type { FeedbackImprovement, FeedbackResponse } from '@/types/interview';

export function practiceContext(role: string, experience: string, focus?: string) {
  const note = experience.trim();
  return [focus && 'Practice goal — ' + focus, note && 'Candidate experience or goal (optional) — ' + note, role.trim()].filter(Boolean).join('\n\n');
}

export function coachingContext(role: string, extra: string, source?: string) {
  const note = [source && 'The follow-up refers to this earlier excerpt only — ' + source,
    extra.trim()].filter(Boolean).join('\n\n').slice(0, 4000);
  if (!note) return role.slice(0, MAX_CONTEXT_CHARS);
  return [role.slice(0, MAX_CONTEXT_CHARS - note.length - 2), note].filter(Boolean).join('\n\n');
}

// Only quote text actually present in this answer. A missing or malformed
// probe is optional and cannot invalidate the student's saved recording.
export function groundedTip(item: FeedbackImprovement, transcript: string): FeedbackImprovement {
  const { evidence, followUp, ...tip } = item;
  const quote = typeof evidence === 'string' ? evidence.trim() : '';
  const question = typeof followUp === 'string' ? followUp.trim() : '';
  if (quote.length < 4 || quote.length > 180 || !transcript.includes(quote)) return tip;
  const valid = transcript.trim().split(/\s+/).length >= 4 &&
    !/\b(and|or) (how|when|why|where|what|who|which|would|did|could)\b/i.test(question) &&
    question.length >= 8 && question.length <= 220 && /^[^?\r\n]+\?$/.test(question) &&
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

export const WORDING_CHANGES = ['same', 'changed', 'added', 'removed'] as const;
export type RetryEvidence = { wording: typeof WORDING_CHANGES[number]; goal?: string };

// The two verbatim excerpts stay in TakeChanges. A model given both transcripts
// can reverse their order and attribute a deleted detail to the new answer.
export function retryEvidence(previous?: string, current?: string, goal?: string): RetryEvidence | undefined {
  const change = compareTakes(previous, current);
  if (!change) return;
  return { wording: change.kind, goal: goal?.trim().slice(0, 360) || undefined };
}

// Sentence frames must not add events or accomplishments to the story.
export const STARTERS = {
  action: 'My part was [what you personally did].',
  outcome: 'I knew it helped when [what you saw or heard].',
  decision: 'I chose [action] because [reason].',
  tradeoff: 'I chose [option] over [alternative] because [constraint].',
  situation: 'The problem we had to solve was [specific problem].',
  transferable: 'I’d use that same skill here when [situation in this role].',
  askEmployer: 'Could you give me a recent example of [what you want to understand]?',
  opening: 'I’m asking you to [decision] because [why it matters to this audience].',
  learning: 'Next time I’d [change] because [what you learned].',
} as const;

const patterns = ['buried_lede', 'no_specific_example', 'hedge_cascade', 'wrong_frame', 'closing_collapse'] as const;

// Construct a drill only from an already verified quote and the same goal the
// speaker saw. Never render a model-supplied timestamp or a second diagnosis.
export function normalizeCoaching(value: unknown, transcript: string, wpm?: number): FeedbackResponse & { diagnosis?: Diagnosis } {
  const [tip] = checkCoaching(value, transcript);
  const f = value as FeedbackResponse & { pattern?: string };
  const { area, detail, suggestion, priority, evidence, followUp } = tip;
  const { starter } = tip as FeedbackImprovement & { starter?: keyof typeof STARTERS };
  const example = starter && Object.hasOwn(STARTERS, starter) ? STARTERS[starter] : undefined;
  const [strength] = f.strengths;
  const drill = f.nextSteps[0] || suggestion;
  const labels = Object.entries(f.communicationPatterns ?? {}).filter(([key, label]) =>
    ['usedStructure', 'clarityLevel', 'concisenessLevel', 'exampleQuality'].includes(key) &&
    typeof label === 'string' && label.trim() && label.length <= 90);
  const pattern = patterns.find(p => p === f.pattern);
  const diagnosis = pattern && evidence ? {
    pattern, patternLabel: DIAGNOSIS_PATTERNS[pattern].label, oneLineFix: suggestion,
    evidenceQuote: evidence,
    drill: { title: DIAGNOSIS_PATTERNS[pattern].defaultDrillTitle, durationMinutes: 1, instructions: drill },
  } : undefined;

  return {
    overallScore: Math.round(f.overallScore), summary: f.summary.trim(),
    contentScore: f.contentScore == null ? undefined : Math.round(f.contentScore),
    communicationScore: f.communicationScore == null ? undefined : Math.round(f.communicationScore),
    deliveryScore: wpm && f.deliveryScore != null ? Math.round(f.deliveryScore) : undefined,
    strengths: strength ? [{ area: strength.area, detail: strength.detail }] : [],
    improvements: [{ area, detail, suggestion, priority, evidence, followUp, example }],
    communicationPatterns: labels.length ? Object.fromEntries(labels) : undefined,
    nextSteps: [drill], diagnosis,
  };
}
