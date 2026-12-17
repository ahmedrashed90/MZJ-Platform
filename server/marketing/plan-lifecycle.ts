/**
 * Full lifecycle log of agendas and campaigns, from the first draft to approval
 * and deletion. One reader merges three sources so nothing is copied:
 *  - marketing.plan_lifecycle_events: draft created, ideas added, reopened as
 *    a draft, draft archived, plan deleted (no foreign keys: it survives the
 *    hard delete of a trial plan and its draft);
 *  - marketing.work_plan_reviews: submitted / revision / approved, as before;
 *  - the rows themselves for history that pre-dates this log (draft creation,
 *    plan creation, soft delete).
 * Logging never blocks a workflow: until the table exists it does nothing.
 */
import type { SessionUser } from '../_auth.js';
import type { getSql } from '../_db.js';

type Sql = ReturnType<typeof getSql>;
type Row = Record<string, any>;

export type LifecycleEvent = 'draft_created' | 'ideas_added' | 'draft_reopened' | 'draft_archived' | 'plan_deleted';

let lifecycleReady = false;
/** Read-only catalog probe, cached once true. Never runs DDL. */
export async function planLifecycleReady(db: Sql | any): Promise<boolean> {
  if (lifecycleReady) return true;
  const [row] = await db`select to_regclass('marketing.plan_lifecycle_events') is not null as ready`;
  lifecycleReady = Boolean(row?.ready);
  return lifecycleReady;
}

export async function logPlanLifecycle(db: Sql | any, user: SessionUser, entry: {
  event: LifecycleEvent; kind: string; planName: string; planNo?: string | null;
  draftId?: string | null; planId?: string | null; note?: string; data?: Row;
}) {
  if (!(await planLifecycleReady(db))) return;
  await db`insert into marketing.plan_lifecycle_events(draft_id,plan_id,kind,plan_name,plan_no,event,note,actor_id,actor_name,data)
    values(${entry.draftId || null}::uuid,${entry.planId || null}::uuid,${entry.kind},${String(entry.planName || '').slice(0, 250)},
      ${entry.planNo || null},${entry.event},${String(entry.note || '').slice(0, 4000)},${user.id}::uuid,${user.fullName || ''},
      ${db.json(entry.data || {})})`;
}

export type TimelineEntry = { event: string; note: string; actor_name: string; created_at: string; category_name: string; data: Row };

/** Newest first. Give the plan id, the draft id, or both (a plan made from a draft has both). */
export async function planLifecycleTimeline(sql: Sql, ids: { planId?: string | null; draftId?: string | null }): Promise<TimelineEntry[]> {
  const planId = ids.planId || null;
  let draftId = ids.draftId || null;
  const entries: TimelineEntry[] = [];
  const hasDraftTable = (await sql<any[]>`select to_regclass('marketing.strategy_plan_drafts') is not null as ready`)[0]?.ready;
  let draft: Row | undefined;
  if (hasDraftTable) {
    [draft] = draftId
      ? await sql<any[]>`select d.id::text,d.created_at,coalesce(u.full_name,'') as creator_name from marketing.strategy_plan_drafts d
          left join core.users u on u.id=d.created_by where d.id=${draftId}::uuid`
      : planId ? await sql<any[]>`select d.id::text,d.created_at,coalesce(u.full_name,'') as creator_name from marketing.strategy_plan_drafts d
          left join core.users u on u.id=d.created_by where d.work_plan_id=${planId}::uuid limit 1` : [];
    draftId = draft?.id || draftId;
  }
  let logged: Row[] = [];
  if (await planLifecycleReady(sql) && (planId || draftId)) {
    logged = await sql<any[]>`select event,note,actor_name,created_at,data from marketing.plan_lifecycle_events
      where (${planId}::uuid is not null and plan_id=${planId}::uuid) or (${draftId}::uuid is not null and draft_id=${draftId}::uuid)`;
    for (const row of logged) entries.push({ event: row.event, note: row.note || '', actor_name: row.actor_name || '', created_at: row.created_at, category_name: '', data: row.data || {} });
  }
  // History before this log existed: derive it from the rows, once.
  if (draft && !logged.some(row => row.event === 'draft_created'))
    entries.push({ event: 'draft_created', note: '', actor_name: draft.creator_name, created_at: draft.created_at, category_name: '', data: { derived: true } });
  if (planId) {
    const reviews = await sql<any[]>`select r.action,r.note,r.actor_name,r.created_at,coalesce(c.name,'') as category_name
      from marketing.work_plan_reviews r left join marketing.work_review_categories c on c.id=r.category_id where r.plan_id=${planId}::uuid`;
    for (const row of reviews) {
      // Free-text note categories keep their type on the first note line.
      const custom = /^نوع الملاحظة: ([^\n]+)\n/.exec(String(row.note || ''));
      entries.push({ event: row.action === 'approved' ? 'approved' : row.action === 'revision' ? 'revision_requested' : 'submitted',
        note: custom ? String(row.note).slice(custom[0].length) : String(row.note || ''), actor_name: row.actor_name || '',
        created_at: row.created_at, category_name: row.category_name || (custom ? custom[1] : ''), data: {} });
    }
    const [plan] = await sql<any[]>`select p.created_at,p.is_deleted,p.deleted_at,coalesce(cu.full_name,'') as creator_name,coalesce(du.full_name,'') as deleter_name
      from marketing.work_plans p left join core.users cu on cu.id=p.created_by left join core.users du on du.id=p.deleted_by where p.id=${planId}::uuid`;
    if (plan && !draft && !logged.some(row => row.event === 'draft_created'))
      entries.push({ event: 'plan_created', note: '', actor_name: plan.creator_name, created_at: plan.created_at, category_name: '', data: { derived: true } });
    if (plan?.is_deleted && plan.deleted_at && !logged.some(row => row.event === 'plan_deleted'))
      entries.push({ event: 'plan_deleted', note: '', actor_name: plan.deleter_name, created_at: plan.deleted_at, category_name: '', data: { derived: true } });
  }
  return entries.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}
