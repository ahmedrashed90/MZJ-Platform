/** Dashboard-only ordering by the SAME readiness percentages rendered on the cards.
 * No persisted task, agenda, campaign or draft data is modified.
 */
import type { WorkPlanLine, WorkTask } from '../../../shared/marketing-workflow';
import type { StrategyDraft } from './StrategyProductsTable';

export type PublishingDashboardEntry =
  | { source: 'draft'; id: string; draft: StrategyDraft; readiness: number; createdAt: string }
  | { source: 'plan'; id: string; group: WorkPlanLine[]; readiness: number; createdAt: string };

/** Match the Readiness component's numeric normalization (including decimals). */
function normalizedReadiness(value: unknown): number {
  return Math.max(0, Math.min(100, Number(value) || 0));
}

/** Numeric ascending readiness, then newest creation timestamp first. */
function byReadinessAndCreation(
  a: { id: string; readiness: number; createdAt: string },
  b: { id: string; readiness: number; createdAt: string },
): number {
  return a.readiness - b.readiness ||
    b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
}

/** The execution cards display task.readiness directly, including fractions. */
export function executionDashboardTasks(tasks: ReadonlyArray<WorkTask>): WorkTask[] {
  return [...tasks].sort((a, b) => byReadinessAndCreation(
    { id: a.id, readiness: normalizedReadiness(a.readiness), createdAt: String(a.created_at || '') },
    { id: b.id, readiness: normalizedReadiness(b.readiness), createdAt: String(b.created_at || '') },
  ));
}

/** The plan card displays Math.round(publishedReady / allLines * 100). */
function planEntry(id: string, group: WorkPlanLine[]): PublishingDashboardEntry {
  const readiness = group.length
    ? Math.round(group.filter(line => Boolean(line.published_ready)).length * 100 / group.length)
    : 0;
  return {
    source: 'plan', id, group,
    readiness: normalizedReadiness(readiness),
    createdAt: String(group[0]?.plan_created_at || ''),
  };
}

/** StrategyDraftCard shows readyCount / productCount, not configuredCount. */
function draftEntry(draft: StrategyDraft): PublishingDashboardEntry {
  const readiness = draft.productCount
    ? Math.round(draft.readyCount * 100 / draft.productCount)
    : 0;
  return {
    source: 'draft', id: draft.id, draft,
    readiness: normalizedReadiness(readiness),
    createdAt: String(draft.createdAt || ''),
  };
}

/** Drafts, agendas and campaigns share one ascending readiness order. */
export function publishingDashboardEntries(
  groups: ReadonlyMap<string, WorkPlanLine[]>, drafts: ReadonlyArray<StrategyDraft>,
): PublishingDashboardEntry[] {
  // A plan reopened as a draft («مطلوب تعديل» → إرجاع كمسودة) is shown once, as its draft.
  const reopenedPlanIds = new Set(drafts.map(draft => draft.workPlanId).filter((planId): planId is string => Boolean(planId)));
  return [
    ...drafts.map(draftEntry),
    ...[...groups.entries()].filter(([id, group]) => group.length > 0 && !reopenedPlanIds.has(id)).map(([id, group]) => planEntry(id, group)),
  ].sort(byReadinessAndCreation);
}

/** A task is complete once its readiness reaches 100%. */
export function isExecutionTaskComplete(task: WorkTask): boolean {
  return normalizedReadiness(task.readiness) >= 100;
}

/** A plan is complete once it is in publishing/published and every post is published. Drafts never are. */
export function isPublishingEntryComplete(entry: PublishingDashboardEntry): boolean {
  if (entry.source !== 'plan') return false;
  const status = String(entry.group[0]?.review_status || '');
  return (status === 'publishing' || status === 'published') && entry.group.length > 0 && entry.group.every(line => Boolean(line.published_ready));
}
