import { coachingTip } from './takes';
import type { FeedbackImprovement } from '@/types/interview';

export interface PracticeSummary { tip?: string; resume?: string; review?: string }
type Analysis = { improvements: unknown };
interface Recent {
  id: string;
  status: string;
  questions: { count: number }[];
  recordings: { created_at: string; analyses: Analysis | Analysis[] | null }[];
}

export function nextPractice(rows: Recent[]): PracticeSummary {
  const active = rows.filter(r => r.status === 'in_progress' && r.questions[0]?.count > 0);
  const last = rows.flatMap(r => r.recordings.map(take => ({ id: r.id, take })))
    .sort((a, b) => Date.parse(b.take.created_at) - Date.parse(a.take.created_at))[0];
  const analysis = last?.take.analyses;
  const items = (Array.isArray(analysis) ? analysis[0] : analysis)?.improvements;
  return {
    resume: (active.find(r => r.recordings.length) ?? active[0])?.id,
    review: last?.id,
    tip: coachingTip(items as FeedbackImprovement[] | undefined)?.suggestion,
  };
}

export function localDay(date = new Date()) {
  return [String(date.getFullYear()), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
}

export function daysToGo(today: string, date: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10) !== date || date < today) return null;
  return (Date.parse(date) - Date.parse(today)) / 86400000;
}
