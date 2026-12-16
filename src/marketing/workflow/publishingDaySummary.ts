import type { WorkPlanLine } from '../../../shared/marketing-workflow';
import { publishTypeFullLabel } from '../../../shared/marketing-publish-kinds';


export type PublishingDaySummary = {
  date: string;
  publicationCount: number;
  productNames: string[];
  platformNames: string[];
  postTypeNames: string[];
  publishedCount: number;
  onTimeCount: number;
  lateCount: number;
  publishedLateCount: number;
  overdueCount: number;
  pendingCount: number;
  undatedCount: number;
};

const distinct = (items: Array<string | null | undefined>) =>
  [...new Set(items.map(item => String(item || '').trim()).filter(Boolean))];

/** Aggregate the dashboard once per calendar day, without altering the
 * per-platform/per-post-type source lines used by the full report. */
export function summarizePublishingDays(lines: WorkPlanLine[]): PublishingDaySummary[] {
  const days = new Map<string, WorkPlanLine[]>();
  for (const line of lines) {
    const date = String(line.scheduled_on || '').slice(0, 10);
    if (!days.has(date)) days.set(date, []);
    days.get(date)!.push(line);
  }
  return [...days.entries()].sort(([first], [second]) => first.localeCompare(second)).map(([date, dayLines]) => {
    const publishedCount = dayLines.filter(line => line.published_ready).length;
    // An approved late-link exception counts as on-time for compliance;
    // the original timing and exception reason remain on the source line.
    // A provisionally linked post (campaign linked, ad/creative still to complete) keeps the timing of its first link.
    // Only a complete creative link counts; a provisional link (creative pending) waits or is late like an unlinked post.
    const counted = (line: WorkPlanLine) => line.published_ready;
    const onTimeCount = dayLines.filter(line => counted(line) && (line.publication_timing === 'on_time' || line.publication_timing === 'excused')).length;
    const publishedLateCount = dayLines.filter(line => counted(line) && line.publication_timing === 'late').length;
    const overdueCount = dayLines.filter(line => !counted(line) && line.publication_timing === 'overdue').length;
    const lateCount = publishedLateCount + overdueCount;
    return {
      date,
      publicationCount: dayLines.length,
      productNames: distinct(dayLines.map(line => line.idea_name)),
      platformNames: distinct(dayLines.map(line => line.platform_name)),
      postTypeNames: distinct(dayLines.map(line => line.post_type_name ? publishTypeFullLabel(line.post_type_name, line.media_kind) : line.post_type_name)),
      publishedCount,
      onTimeCount,
      lateCount,
      publishedLateCount,
      overdueCount,
      pendingCount: dayLines.length - publishedCount - overdueCount,
      undatedCount: publishedCount - onTimeCount - publishedLateCount,
    };
  });
}
