import type { Recording } from '@/context/InterviewContext';
import type { FeedbackImprovement } from '@/types/interview';

export function sameQuestionTakes(rows: Recording[], questionId: string) {
  return rows.filter(row => row.questionId === questionId && Boolean(row.recordingId))
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function coachingTip(items: FeedbackImprovement[] | undefined) {
  if (!Array.isArray(items)) return;
  const usable = items.filter(item => item && typeof item.suggestion === 'string' && item.suggestion.trim());
  return usable.find(item => item.priority === 'high') ?? usable[0];
}

// A follow-up is a new question, not another attempt at the parent. Carry
// just the exact quote that prompted it, scoped to this session's first question.
export function followUpSource(rows: Recording[], parentId: string, question: string) {
  const parent = sameQuestionTakes(rows, parentId).reverse().find(row =>
    coachingTip(row.coach?.improvements)?.followUp === question);
  const quote = coachingTip(parent?.coach?.improvements)?.evidence;
  return typeof quote === 'string' && quote.length <= 180 && parent?.transcript?.includes(quote)
    ? quote : undefined;
}
