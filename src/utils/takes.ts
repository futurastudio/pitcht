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
