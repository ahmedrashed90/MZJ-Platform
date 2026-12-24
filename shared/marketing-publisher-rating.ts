/** Shared grading rules for «نسبة جودة الحملة» (reports) and «تقييم منفذ النشر» (dashboard). */
export type GradeTone = 'bad' | 'weak' | 'mid' | 'good';
export type Grade = { label: string; score: 0 | 1 | 2 | 3; tone: GradeTone };

export const GRADES: readonly Grade[] = [
  { label: 'سيئ', score: 0, tone: 'bad' },
  { label: 'ضعيف', score: 1, tone: 'weak' },
  { label: 'متوسط', score: 2, tone: 'mid' },
  { label: 'جيد', score: 3, tone: 'good' },
];
export const gradeForScore = (score: number): Grade => GRADES[Math.min(3, Math.max(0, Math.round(score)))];

/** Campaign quality %: 0–4 سيئ (0) · 5–9 ضعيف (1) · 10–19 متوسط (2) · 20+ جيد (3). */
export function campaignQualityGrade(percent: number | null): Grade | null {
  if (percent === null || !Number.isFinite(percent)) return null;
  if (percent < 5) return GRADES[0];
  if (percent < 10) return GRADES[1];
  if (percent < 20) return GRADES[2];
  return GRADES[3];
}

export type PublisherCriterion = { key: PublisherCriterionKey; label: string };
export type PublisherCriterionKey = 'on_time' | 'no_delay' | 'edits' | 'link_quality' | 'campaign_quality';
const ALL_CRITERIA: readonly PublisherCriterion[] = [
  { key: 'on_time', label: 'النزول في الموعد' },
  { key: 'no_delay', label: 'لا يوجد تأخر في النشر' },
  { key: 'edits', label: 'تعديلات' },
  { key: 'link_quality', label: 'الجودة في الربط' },
  { key: 'campaign_quality', label: 'جودة الحملة' },
];
/** Campaign: 5 criteria (20% each). Agenda: only the first three (no link / campaign quality). */
export function publisherCriteria(kind: 'agenda' | 'campaign'): readonly PublisherCriterion[] {
  return kind === 'campaign' ? ALL_CRITERIA : ALL_CRITERIA.slice(0, 3);
}
export type PublisherScores = Partial<Record<PublisherCriterionKey, number | null>>;
export const isPublisherScore = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3;

/** Equal weights (20% each for a campaign): percentage = sum ÷ (criteria × 3). Null until every criterion is chosen. */
export function publisherRatingResult(kind: 'agenda' | 'campaign', scores: PublisherScores) {
  const criteria = publisherCriteria(kind);
  const chosen = criteria.filter(criterion => isPublisherScore(scores[criterion.key]));
  if (chosen.length !== criteria.length) return { complete: false as const, chosen: chosen.length, total: criteria.length, percentage: null, grade: null };
  const sum = criteria.reduce((acc, criterion) => acc + (scores[criterion.key] as number), 0);
  const percentage = Math.round(sum / (criteria.length * 3) * 10000) / 100;
  return { complete: true as const, chosen: chosen.length, total: criteria.length, percentage, grade: gradeForScore(sum / criteria.length) };
}
