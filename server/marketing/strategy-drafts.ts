import { campaignLinkExceptionReason, recordCampaignLinkExceptions, campaignLinkExceptions } from './campaign-link-exception.js';
import { logPlanLifecycle, planLifecycleTimeline } from './plan-lifecycle.js';
/**
 * Strategy flow (second flow) for agendas and campaigns.
 *
 * The native Marketing flow is untouched. This module adds a pre-plan
 * "draft" that strategy assignments fill by name, idea by idea, before the
 * ideas are executed. When the creator presses «إرسال للمراجعة» the draft is
 * converted into a NORMAL agenda/campaign through the same createPlan() and
 * changePlanReview() used by Marketing, so permissions, allowed/denied
 * products, statuses, approvals and notifications stay exactly as they are.
 */
import type { SessionUser } from '../_auth.js';
import { hasPermission } from '../../shared/system-access.js';
import { getSystemAccess } from '../_access-control.js';
import { finalCoverage, isWorkDate, supportsWorkMediaOn, workItemReadiness, type WorkItem, type WorkFormat } from '../../shared/marketing-workflow.js';
import { W } from '../../shared/marketing-workflow-labels.js';
import { canonicalPostTypeId, type PublishKind } from '../../shared/marketing-publish-kinds.js';
import { classifyWorkPublicationTiming, saudiCalendarDay } from '../../shared/marketing-publication-timing.js';
import { marketingStrategyDraftsReady, marketingStrategyCampaignAdGroupLinksReady, marketingStrategyCampaignCreativeLinksReady, marketingStrategyCampaignSharedAdsReady, marketingStrategyCampaignPendingCreativeReady } from '../_marketing-workflow-schema.js';
import type { getSql } from '../_db.js';

type Sql = ReturnType<typeof getSql>;
type Row = Record<string, any>;

/** Native functions injected by workflow.ts (no circular import, no copy of rules). */
export type StrategyDraftDeps = {
  createPlan: (sql: Sql, body: Row, user: SessionUser, reserved?: { planNumber: string; planNo: string }) => Promise<any>;
  changePlanReview: (sql: Sql, user: SessionUser, body: Row) => Promise<any>;
  /** Re-applies a reopened draft to its EXISTING plan (same code, lines kept by product + publish type). */
  revisePlan: (sql: Sql, user: SessionUser, body: Row) => Promise<any>;
  loadItems: (db: any, taskId: string) => Promise<WorkItem[]>;
  canReviewPlan: (sql: Sql, user: SessionUser) => Promise<boolean>;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value: unknown, limit = 2000) => String(value ?? '').trim().slice(0, limit);
function id(value: unknown): string { const s = text(value, 64); if (!uuidPattern.test(s)) throw new Error(W.invalid); return s; }
const list = (value: unknown): any[] => Array.isArray(value) ? value : [];
const day = (value: unknown) => value ? String(value instanceof Date ? value.toISOString() : value).slice(0, 10) : null;
export const STRATEGY_DRAFT_MIGRATION_MESSAGE = 'حدّث قاعدة بيانات التسويق من الداش بورد أولًا لتفعيل مسودات الأجندة والحملة الخاصة بالاستراتيجية.';

/** Same name typed twice («أجندة ديسمبر» / «اجندة  ديسمبر») reaches one draft. */
export function strategyDraftNameKey(name: string) {
  return String(name || '').normalize('NFKC').replace(/[ً-ٰٟـ]/g, '')
    .replace(/[إأآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .trim().replace(/\s+/g, ' ').toLowerCase();
}
function isManager(user: SessionUser) {
  return (hasPermission(user, 'marketing.task.view_all') || hasPermission(user, 'marketing.task.review')) && getSystemAccess(user, 'marketing').dataScope === 'all';
}
function canUseKind(user: SessionUser, kind: string) {
  return hasPermission(user, kind === 'agenda' ? 'marketing.agenda.create' : 'marketing.campaign.create') && hasPermission(user, 'marketing.products.view');
}
function canSeeDrafts(user: SessionUser) {
  return canUseKind(user, 'agenda') || canUseKind(user, 'campaign') || isManager(user);
}
async function requireReady(sql: Sql) {
  if (!(await marketingStrategyDraftsReady(sql))) throw new Error(STRATEGY_DRAFT_MIGRATION_MESSAGE);
}
/** Draft codes come from the SAME sequence as native plans, so a code shown
 * on the draft card is the code the approved agenda/campaign will keep. */
async function reservePlanCode(tx: any, kind: 'agenda' | 'campaign') {
  for (;;) {
    const [seq] = await tx`select nextval('marketing.work_plan_number_seq')::text as value`;
    const planNo = `${kind === 'agenda' ? 'AGD' : 'CMP'}-${String(seq.value).padStart(6, '0')}`;
    const [collision] = await tx`select 1 from marketing.campaigns where campaign_code=${planNo}
      union all select 1 from marketing.work_plans where plan_no=${planNo}
      union all select 1 from marketing.strategy_plan_drafts where plan_no=${planNo} limit 1`;
    if (!collision) return { planNumber: String(seq.value), planNo };
  }
}

/* ------------------------------------------------------------------ */
/* Assignment placements (called from the strategy integration only)   */
/* ------------------------------------------------------------------ */
export type StrategyPlacement = { ideaCode: string; kind: 'agenda' | 'campaign'; draftId?: string; name?: string; date: string; category: string };

/** Fails BEFORE any task is created when a chosen draft is not usable. */
export async function validateStrategyPlacements(sql: Sql, placements: StrategyPlacement[]) {
  if (!placements.length) return;
  if (!(await marketingStrategyDraftsReady(sql))) throw new Error(`Invalid placement: ${STRATEGY_DRAFT_MIGRATION_MESSAGE}`);
  const today = saudiCalendarDay();
  for (const placement of placements) {
    if (placement.date < today) throw new Error(`Invalid placement: ${placement.kind === 'agenda' ? 'تاريخ النشر' : 'تاريخ التمويل'} قبل اليوم للفكرة ${placement.ideaCode}`);
    if (!placement.draftId) continue;
    const [draft] = await sql<any[]>`select kind,status from marketing.strategy_plan_drafts where id=${placement.draftId}::uuid`;
    if (!draft || draft.status !== 'draft') throw new Error('Invalid placement: المسودة المختارة لم تعد مسودة (تم إرسالها للمراجعة أو حذفها). حدّث القائمة واختر اسمًا آخر.');
    if (draft.kind !== placement.kind) throw new Error('Invalid placement: نوع المسودة المختارة لا يطابق الاختيار (أجندة / حملة).');
  }
}

/** Idempotent: a retried assignment reuses the same drafts and entries. */
export async function applyStrategyPlacements(sql: Sql, user: SessionUser, input: {
  taskId: string; requestKey: string; placements: StrategyPlacement[];
  items: Array<{ id: string; client_key: string; delivery_mode?: string }>;
  itemIdeaCodes: Map<string, string>;
}) {
  if (!input.placements.length) return [];
  await requireReady(sql);
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    await tx`select pg_advisory_xact_lock(hashtext('mzj:strategy-plan-drafts'))`;
    const touched = new Map<string, { id: string; kind: string; name: string; planNo: string }>();
    const createdDrafts = new Set<string>();
    const addedCodes = new Map<string, Set<string>>();
    for (const placement of input.placements) {
      const itemIds = input.items.filter(item => (item.delivery_mode || 'files') === 'files' &&
        input.itemIdeaCodes.get(String(item.client_key)) === placement.ideaCode).map(item => String(item.id));
      // Photography-only ideas have no publishable product.
      if (!itemIds.length) continue;
      let draft: any;
      if (placement.draftId) {
        [draft] = await tx<any[]>`select id::text,kind,name,plan_no,status from marketing.strategy_plan_drafts where id=${placement.draftId}::uuid for update`;
        if (!draft || draft.status !== 'draft' || draft.kind !== placement.kind) {
          // A retry after submission keeps entries that were already written.
          const [already] = await tx<any[]>`select 1 from marketing.strategy_plan_draft_entries
            where draft_id=${placement.draftId}::uuid and item_id=any(${itemIds}::uuid[]) limit 1`;
          if (already) continue;
          throw new Error('Invalid placement: المسودة المختارة لم تعد مسودة. حدّث القائمة واختر اسمًا آخر.');
        }
      } else {
        const name = text(placement.name, 250).replace(/\s+/g, ' ');
        const nameKey = strategyDraftNameKey(name);
        if (!nameKey) throw new Error('Invalid placement: اكتب اسم الأجندة أو الحملة');
        [draft] = await tx<any[]>`select id::text,kind,name,plan_no,status from marketing.strategy_plan_drafts
          where kind=${placement.kind} and name_key=${nameKey} and status='draft' for update`;
        if (!draft) {
          const [previous] = await tx<any[]>`select d.id::text from marketing.strategy_plan_draft_entries e
            join marketing.strategy_plan_drafts d on d.id=e.draft_id
            where e.item_id=any(${itemIds}::uuid[]) and d.kind=${placement.kind} and d.name_key=${nameKey} limit 1`;
          if (previous) continue;
          // No AGD/CMP code yet: the code is reserved on «إرسال للمراجعة».
          [draft] = await tx<any[]>`insert into marketing.strategy_plan_drafts(kind,name,name_key,created_by)
            values(${placement.kind},${name},${nameKey},${user.id}::uuid)
            returning id::text,kind,name,plan_no,status`;
          createdDrafts.add(draft.id);
        }
      }
      // An idea belongs to one open draft PER KIND: it may sit in one agenda and one
      // campaign at the same time, but never in two agendas or two campaigns.
      const [elsewhere] = await tx<any[]>`select d.name,d.plan_no from marketing.strategy_plan_draft_entries e
        join marketing.strategy_plan_drafts d on d.id=e.draft_id
        left join marketing.work_plans p on p.id=d.work_plan_id
        where e.item_id=any(${itemIds}::uuid[]) and e.draft_id<>${draft.id}::uuid
          and d.kind=${placement.kind}
          and (d.status='draft' or (d.status='submitted' and coalesce(p.is_deleted,false)=false)) limit 1`;
      if (elsewhere) throw new Error(`Invalid placement: الفكرة ${placement.ideaCode} مرتبطة بالفعل بـ ${placement.kind === 'agenda' ? 'أجندة' : 'حملة'} «${elsewhere.name}»${elsewhere.plan_no ? ` (${elsewhere.plan_no})` : ''}.`);
      for (const itemId of itemIds) {
        const inserted = await tx`insert into marketing.strategy_plan_draft_entries(draft_id,item_id,task_id,idea_code,marketing_category,target_on,scheduled_on,request_key,added_by)
          values(${draft.id}::uuid,${itemId}::uuid,${input.taskId}::uuid,${placement.ideaCode},${text(placement.category, 120)},
            ${placement.date}::date,${placement.kind === 'agenda' ? placement.date : null}::date,${input.requestKey}::uuid,${user.id}::uuid)
          on conflict(draft_id,item_id) do nothing returning item_id`;
        if (inserted.length) addedCodes.set(draft.id, (addedCodes.get(draft.id) || new Set()).add(placement.ideaCode));
      }
      await tx`update marketing.strategy_plan_drafts set updated_at=now() where id=${draft.id}::uuid`;
      touched.set(draft.id, { id: draft.id, kind: draft.kind, name: draft.name, planNo: draft.plan_no });
    }
    for (const draft of touched.values()) {
      if (createdDrafts.has(draft.id)) await logPlanLifecycle(tx, user, { event: 'draft_created', kind: draft.kind, planName: draft.name, planNo: draft.planNo, draftId: draft.id });
      const codes = [...(addedCodes.get(draft.id) || [])];
      if (codes.length) await logPlanLifecycle(tx, user, { event: 'ideas_added', kind: draft.kind, planName: draft.name, planNo: draft.planNo, draftId: draft.id,
        data: { ideaCodes: codes, count: codes.length } });
    }
    return [...touched.values()];
  });
}

/** Names for the strategy dropdown: open drafts only (status = مسودة). */
export async function listOpenStrategyDrafts(sql: Sql) {
  if (!(await marketingStrategyDraftsReady(sql))) return { ok: true, ready: false, drafts: [] as any[] };
  const drafts = await sql<any[]>`select d.id::text,d.kind,d.name,d.plan_no as "planNo",
      (select count(distinct e.idea_code)::int from marketing.strategy_plan_draft_entries e where e.draft_id=d.id) as "ideaCount"
    from marketing.strategy_plan_drafts d where d.status='draft' order by d.kind,d.created_at desc`;
  return { ok: true, ready: true, drafts };
}

/* ------------------------------------------------------------------ */
/* Reads for Marketing UI                                              */
/* ------------------------------------------------------------------ */
/** All active platforms and publish types (same source as the native composer). */
type CatalogType = { id: string; name: string; width: number | null; height: number | null; platformId: string; platformName: string; platformCode: string };
export async function postTypeCatalog(sql: Sql): Promise<CatalogType[]> {
  const rows = await sql<any[]>`select pt.id::text,pt.name,pt.width,pt.height,p.id::text as platform_id,p.name as platform_name,p.code as platform_code
    from marketing.platform_post_types pt join marketing.platforms p on p.id=pt.platform_id
    where pt.is_active=true and p.is_active=true order by p.name,pt.name,pt.id`;
  return rows.map(row => ({ id: row.id, name: row.name, width: row.width ?? null, height: row.height ?? null,
    platformId: row.platform_id, platformName: row.platform_name, platformCode: row.platform_code || '' }));
}
export function catalogPlatforms(catalog: CatalogType[]) {
  const map = new Map<string, { platformId: string; platformName: string; platformCode: string; postTypes: any[] }>();
  // One publish type per kind on each platform («فيديو» / «صورة»): the other stored types (story, reel...) are not offered for new selections.
  const typesByPlatform = new Map<string, CatalogType[]>();
  for (const type of catalog) typesByPlatform.set(type.platformId, [...(typesByPlatform.get(type.platformId) || []), type]);
  const winners = new Map<string, Set<PublishKind>>();
  for (const types of typesByPlatform.values()) {
    for (const kind of ['image', 'video'] as const) {
      const id = canonicalPostTypeId(types[0].platformCode, kind, types, (k, name) => supportsWorkMediaOn(k, name));
      if (id) winners.set(id, new Set([...(winners.get(id) || []), kind]));
    }
  }
  for (const type of catalog) {
    const row = map.get(type.platformId) || { platformId: type.platformId, platformName: type.platformName, platformCode: type.platformCode, postTypes: [] };
    row.postTypes.push({ id: type.id, name: type.name, width: type.width, height: type.height,
      mediaKinds: (['image', 'video'] as const).filter(kind => winners.get(type.id)?.has(kind)) });
    map.set(type.platformId, row);
  }
  return [...map.values()];
}
async function draftEntries(sql: Sql, draftIds: string[]) {
  if (!draftIds.length) return [] as Row[];
  return sql<any[]>`select e.id::text,e.draft_id::text,e.item_id::text,e.task_id::text,e.idea_code,e.marketing_category,
      e.target_on::text,e.scheduled_on::text,e.platforms,e.version,e.added_at,
      agenda_link.publish_on as agenda_publish_on,agenda_link.agenda_name,agenda_link.agenda_draft_id,
      i.idea_name,i.media_kind,i.status as item_status,i.due_on::text,i.approved_at,i.formats,i.delivery_mode,
      t.task_no,t.name as task_name,t.created_at as task_created_at,t.is_deleted as task_deleted,
      coalesce(u.full_name,'') as assignee_name,requirement.requirement_number,
      coalesce((select jsonb_agg(jsonb_build_object('id',f.id::text,'name',f.original_name,'mime_type',f.mime_type,
        'category',j.category,'format_id',j.format_id,'status',f.status))
        from marketing.work_item_files j join marketing.files f on f.id=j.file_id
        where j.item_id=i.id and j.category='final' and f.status='ready'),'[]'::jsonb) as files
    from marketing.strategy_plan_draft_entries e
    join marketing.work_items i on i.id=e.item_id join marketing.work_tasks t on t.id=e.task_id
    left join core.users u on u.id=i.assigned_to
    -- A campaign displays the publication date from the SAME work item's
    -- agenda entry; it must never infer it from the funding date. Reading the
    -- linked agenda at query time also reflects later agenda date edits.
    left join lateral (
      select a.scheduled_on::text as publish_on,ag.name as agenda_name,ag.id::text as agenda_draft_id
      from marketing.strategy_plan_draft_entries a
      join marketing.strategy_plan_drafts ag on ag.id=a.draft_id
      where a.item_id=e.item_id and ag.kind='agenda' and ag.status in ('draft','submitted')
        and a.scheduled_on is not null
      order by case when ag.status='draft' then 0 else 1 end,a.updated_at desc,a.id
      limit 1
    ) agenda_link on true
    left join lateral (select numbered.requirement_number from (
      select candidate.id,row_number() over(order by candidate.sort_order,candidate.created_at,candidate.id)::int as requirement_number
      from marketing.work_items candidate where candidate.task_id=i.task_id) numbered where numbered.id=i.id) requirement on true
    where e.draft_id=any(${draftIds}::uuid[])
    order by e.target_on,e.added_at,requirement.requirement_number`;
}
function entryState(kind: string, entry: Row, catalog: Map<string, CatalogType>) {
  const platforms = list(entry.platforms);
  const formats = list(entry.formats) as WorkFormat[];
  const entryDay = day(entry.scheduled_on) || day(entry.target_on);
  const allowed = (platformId: string, postTypeId: string) => {
    const type = catalog.get(postTypeId);
    return Boolean(type && type.platformId === platformId && supportsWorkMediaOn(entry.media_kind, type.name, entryDay, type.platformCode));
  };
  const configured = Boolean(kind === 'agenda' ? entry.scheduled_on : entry.target_on) && platforms.length > 0 && platforms.every(platform =>
    list(platform.postTypes).length > 0 && list(platform.postTypes).every((type: any) => allowed(String(platform.platformId), String(type.postTypeId)) &&
      (kind !== 'campaign' || (type.budget !== '' && type.budget != null && Number.isFinite(Number(type.budget)) && Number(type.budget) >= 0))));
  const executed = entry.item_status === 'approved' && !entry.task_deleted &&
    finalCoverage({ formats, files: list(entry.files), media_kind: entry.media_kind } as any);
  // Execution is NOT required to send for review; publishing preparation is
  // what waits for approved final files. It stays visible as information.
  const missing: string[] = [];
  const notes: string[] = [];
  if (entry.task_deleted) missing.push('التاسك محذوف');
  else if (!executed) notes.push(entry.item_status === 'approved' ? 'المقاسات النهائية غير مكتملة' : 'لم يتم تنفيذ واعتماد الفكرة بعد');
  if (kind === 'agenda' && !entry.scheduled_on) missing.push('حدد تاريخ النشر');
  if (kind === 'campaign' && !entry.target_on) missing.push('حدد تاريخ التمويل');
  if (!platforms.length) missing.push('اختر المنصة ونوع النشر');
  else if (!configured) missing.push(kind === 'campaign' ? 'أكمل نوع النشر والميزانية لكل منصة' : 'أكمل نوع النشر لكل منصة');
  return { configured, executed, ready: configured && !entry.task_deleted, missing, notes };
}
function presentEntry(kind: string, planNo: string, entry: Row, catalog: Map<string, CatalogType>) {
  const state = entryState(kind, entry, catalog);
  const reqNo = Number(entry.requirement_number || 0);
  return {
    id: entry.id, draftId: entry.draft_id, itemId: entry.item_id, taskId: entry.task_id, version: entry.version,
    ideaCode: entry.idea_code, category: entry.marketing_category, ideaName: entry.idea_name, mediaKind: entry.media_kind,
    itemStatus: entry.item_status, taskNo: entry.task_no, taskName: entry.task_name,
    assignmentNo: entry.task_no && reqNo ? `${entry.task_no}-${String(reqNo).padStart(2, '0')}` : entry.task_no,
    orderNo: planNo, requirementNumber: reqNo, assigneeName: entry.assignee_name,
    createdAt: entry.task_created_at || entry.added_at, dueOn: day(entry.due_on), approvedOn: entry.approved_at ? saudiCalendarDay(new Date(entry.approved_at)) : null,
    executionOn: entry.approved_at ? saudiCalendarDay(new Date(entry.approved_at)) : day(entry.due_on),
    // Publication belongs to the agenda, funding belongs to the campaign.
    // Older campaign rows might have scheduled_on=funding date: never render it
    // as a publication date, even before they are saved again.
    publishOn: kind === 'campaign' ? day(entry.agenda_publish_on) : (day(entry.scheduled_on) || day(entry.target_on)),
    fundingOn: kind === 'campaign' ? day(entry.target_on) : null,
    agendaName: kind === 'campaign' ? String(entry.agenda_name || '') : '',
    agendaDraftId: kind === 'campaign' ? String(entry.agenda_draft_id || '') : '',
    targetOn: day(entry.target_on),
    scheduledOn: kind === 'campaign' ? day(entry.agenda_publish_on) : (day(entry.scheduled_on) || day(entry.target_on)),
    platforms: list(entry.platforms),
    formats: (list(entry.formats) as WorkFormat[]).map(format => ({ id: String(format.id), platformId: String(format.platform_id),
      platformName: String(format.platform_name || ''), platformCode: String(format.platform_code || ''), name: String(format.name || '') })),
    ...state,
  };
}
async function draftRows(sql: Sql, user: SessionUser, where: 'open' | { id: string } | { planId: string }) {
  const rows = where === 'open'
    ? await sql<any[]>`select d.*,d.id::text,d.work_plan_id::text,coalesce(u.full_name,'') as creator_name from marketing.strategy_plan_drafts d
        left join core.users u on u.id=d.created_by where d.status='draft' order by d.created_at desc`
    : 'id' in where
      ? await sql<any[]>`select d.*,d.id::text,d.work_plan_id::text,coalesce(u.full_name,'') as creator_name from marketing.strategy_plan_drafts d
          left join core.users u on u.id=d.created_by where d.id=${where.id}::uuid`
      : await sql<any[]>`select d.*,d.id::text,d.work_plan_id::text,coalesce(u.full_name,'') as creator_name from marketing.strategy_plan_drafts d
          left join core.users u on u.id=d.created_by where d.work_plan_id=${where.planId}::uuid`;
  const [entries, catalog] = await Promise.all([draftEntries(sql, rows.map(row => String(row.id))), postTypeCatalog(sql)]);
  const catalogById = new Map(catalog.map(type => [type.id, type]));
  const platformNames = new Map(catalog.map(type => [type.platformId, type.platformName]));
  return rows.map(row => {
    const ideas = entries.filter(entry => entry.draft_id === row.id).map(entry => presentEntry(row.kind, row.plan_no, entry, catalogById));
    const platformIds = new Map<string, string>();
    for (const idea of ideas) for (const platform of idea.platforms) {
      platformIds.set(String(platform.platformId), platformNames.get(String(platform.platformId)) || '');
    }
    const dates = ideas.map(idea => row.kind === 'campaign' ? idea.fundingOn : idea.publishOn).filter(Boolean).sort() as string[];
    return {
      id: row.id, kind: row.kind, name: row.name, planNo: row.plan_no, status: row.status, workPlanId: row.work_plan_id,
      version: row.version, createdAt: row.created_at, createdBy: row.created_by ? String(row.created_by) : '', creatorName: row.creator_name,
      platformGoals: list(row.platform_goals), ideas,
      ideaCount: new Set(ideas.map(idea => idea.ideaCode || idea.itemId)).size, productCount: ideas.length,
      readyCount: ideas.filter(idea => idea.ready).length, executedCount: ideas.filter(idea => idea.executed).length,
      configuredCount: ideas.filter(idea => idea.configured).length,
      periodFrom: dates[0] || null,
      periodTo: row.kind === 'campaign' ? (day(row.campaign_end_on) || dates.at(-1) || null) : (dates.at(-1) || null),
      campaignEndOn: row.kind === 'campaign' ? day(row.campaign_end_on) : null,
      submissionNote: String(row.submission_note || ''),
      platforms: [...platformIds.entries()].map(([platformId, name]) => ({ platformId, name })),
      canEdit: row.status === 'draft' && canUseKind(user, row.kind),
    };
  });
}

export async function strategyDraftsForDashboard(sql: Sql, user: SessionUser) {
  if (!canSeeDrafts(user) || !(await marketingStrategyDraftsReady(sql))) return { ok: true, ready: await marketingStrategyDraftsReady(sql), drafts: [] as any[] };
  const drafts = (await draftRows(sql, user, 'open')).filter(draft => isManager(user) || canUseKind(user, draft.kind));
  return { ok: true, ready: true, drafts };
}
export async function strategyDraftDetail(sql: Sql, user: SessionUser, draftId: string) {
  await requireReady(sql);
  if (!canSeeDrafts(user)) throw new Error(W.denied);
  const [[draft], catalog] = await Promise.all([draftRows(sql, user, { id: draftId }), postTypeCatalog(sql)]);
  if (!draft || (!isManager(user) && !canUseKind(user, draft.kind))) throw new Error(W.notFound);
  // A draft reopened from «مطلوب تعديل» shows the reviewer's note on top of the editor.
  let revisionNote = '';
  if (draft.workPlanId && draft.status === 'draft') {
    const [plan] = await sql<any[]>`select review_status,review_note from marketing.work_plans where id=${draft.workPlanId}::uuid`;
    if (plan?.review_status === 'revision') revisionNote = String(plan.review_note || '');
  }
  const timeline = await planLifecycleTimeline(sql, { draftId, planId: draft.workPlanId || null });
  return { ok: true, draft: { ...draft, revisionNote, timeline }, platforms: catalogPlatforms(catalog) };
}
/** Report rows for the «التقرير» button: draft card or a plan made from a draft. */
export async function strategyPlanReport(sql: Sql, user: SessionUser, query: Row,
  loadItems?: (db: any, taskId: string) => Promise<WorkItem[]>) {
  if (!(await marketingStrategyDraftsReady(sql))) return { ok: true, ready: false, draft: null };
  if (!canSeeDrafts(user) && !hasPermission(user, 'marketing.dashboard.view') && !hasPermission(user, 'marketing.database.view')) throw new Error(W.denied);
  const [draft] = query.draftId ? await draftRows(sql, user, { id: id(query.draftId) }) : await draftRows(sql, user, { planId: id(query.planId) });
  if (!draft || !loadItems) return { ok: true, ready: true, draft: draft || null };
  // «الجاهزية» per idea = the requirement readiness of the execution section.
  const readiness = new Map<string, number>();
  for (const taskId of [...new Set(draft.ideas.map(idea => String(idea.taskId)))]) {
    for (const item of await loadItems(sql, taskId)) readiness.set(String(item.id), workItemReadiness(item));
  }
  return { ok: true, ready: true, draft: { ...draft, ideas: draft.ideas.map(idea => ({ ...idea,
    readiness: readiness.get(String(idea.itemId)) ?? (idea.itemStatus === 'approved' ? 100 : 0) })) } };
}

/** Products tab «منتجات الاستراتيجية»: every strategy file requirement,
 * executed or not, with its agenda/campaign draft tracking. */
export async function strategyProducts(sql: Sql, user: SessionUser, scope: { productManager: boolean; manager: boolean; departments: string[] },
  loadItems?: (db: any, taskId: string) => Promise<WorkItem[]>) {
  if (!hasPermission(user, 'marketing.products.view')) throw new Error(W.denied);
  const ready = await marketingStrategyDraftsReady(sql);
  const rows = await sql<any[]>`select i.id::text as item_id,i.task_id::text,i.idea_name,i.media_kind,i.status as item_status,
      i.due_on::text,i.approved_at,t.task_no,t.name as task_name,t.created_at as task_created_at,
      coalesce(u.full_name,'') as assignee_name,requirement.requirement_number,
      (select h.data from marketing.work_history h where h.task_id=t.id and h.action='strategy_assigned' order by h.id desc limit 1) as marker,
      i.client_key::text as client_key
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
    left join core.users u on u.id=i.assigned_to left join core.departments cd on cd.id=i.department_id
    left join lateral (select numbered.requirement_number from (
      select candidate.id,row_number() over(order by candidate.sort_order,candidate.created_at,candidate.id)::int as requirement_number
      from marketing.work_items candidate where candidate.task_id=i.task_id) numbered where numbered.id=i.id) requirement on true
    where t.is_deleted=false and i.status<>'rejected'
      and exists(select 1 from marketing.work_history h where h.task_id=t.id and h.action='strategy_assigned')
      and (${scope.productManager} or ${scope.manager} or i.assigned_to=${user.id}::uuid or t.created_by=${user.id}::uuid or cd.code=any(${scope.departments}::text[]))
    order by t.created_at desc,requirement.requirement_number`;
  const itemIds = rows.map(row => row.item_id);
  const placements = ready && itemIds.length ? await sql<any[]>`select e.item_id::text,e.marketing_category,e.target_on::text,e.scheduled_on::text,
      d.kind,d.name as draft_name,d.plan_no,d.status as draft_status,d.work_plan_id::text,coalesce(p.review_status,'') as plan_status,
      coalesce(p.is_deleted,false) as plan_deleted
    from marketing.strategy_plan_draft_entries e join marketing.strategy_plan_drafts d on d.id=e.draft_id
    left join marketing.work_plans p on p.id=d.work_plan_id
    where e.item_id=any(${itemIds}::uuid[]) order by e.added_at` : [];
  // A product can belong to an agenda AND a campaign: never let the last
  // placement erase the agenda order number or the independent funding date.
  // Also read submitted plan lines as a grounded fallback for older products.
  const linked = ready && itemIds.length ? await sql<any[]>`select l.product_id::text as item_id,
      p.kind,p.name as draft_name,p.plan_no,p.review_status as plan_status,
      case when p.kind='agenda' then l.scheduled_on::text else null end as agenda_publish_on,
      case when p.kind='campaign' then meta.funding_on::text else null end as campaign_funding_on
    from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
    left join marketing.strategy_plan_line_meta meta on meta.line_id=l.id
    where l.product_id=any(${itemIds}::uuid[]) and l.is_deleted=false and p.is_deleted=false
      and p.kind in ('agenda','campaign') order by p.created_at desc,l.id` : [];
  const placementsByItem = new Map<string, any[]>();
  for (const placement of placements) {
    if (placement.plan_deleted || placement.draft_status === 'archived') continue;
    const found = placementsByItem.get(placement.item_id) || [];
    found.push(placement);
    placementsByItem.set(placement.item_id, found);
  }
  const linkedByItem = new Map<string, any[]>();
  for (const line of linked) {
    const found = linkedByItem.get(line.item_id) || [];
    found.push(line);
    linkedByItem.set(line.item_id, found);
  }
  // «الجاهزية» per idea of the assignment, same formula as the task readiness.
  const readiness = new Map<string, number>();
  const ratings = new Map<string, number>();
  if (loadItems) for (const taskId of [...new Set(rows.map(row => String(row.task_id)))]) {
    for (const item of await loadItems(sql, taskId)) {
      readiness.set(String(item.id), workItemReadiness(item));
      const percentage = item.rating?.percentage;
      if (percentage != null && Number.isFinite(Number(percentage))) ratings.set(String(item.id), Number(percentage));
    }
  }
  return { ok: true, ready, rows: rows.map((row, index) => {
    const itemPlacements = placementsByItem.get(row.item_id) || [];
    const itemLinks = linkedByItem.get(row.item_id) || [];
    const marker = row.marker || {};
    const keys = list(marker.clientKeys), codes = list(marker.itemIdeaCodes);
    const position = keys.indexOf(row.client_key);
    const ideaCode = position >= 0 ? String(codes[position] || '') : '';
    const reqNo = Number(row.requirement_number || 0);
    const orderRefs = new Map<string, { number: string; name: string; kind: string; status: string }>();
    for (const record of [...itemPlacements, ...itemLinks]) {
      const number = String(record.plan_no || '').trim();
      if (!number) continue;
      const kind = String(record.kind || '');
      const key = `${kind}:${number}`;
      if (!orderRefs.has(key)) orderRefs.set(key, { number, kind,
        name: String(record.draft_name || ''),
        status: String(record.draft_status === 'draft' ? 'draft' : record.plan_status || '') });
    }
    const orders = [...orderRefs.values()].sort((a,b) => (a.kind === 'agenda' ? 0 : 1) - (b.kind === 'agenda' ? 0 : 1));
    // The approved plan line is authoritative for publication date, the
    // independent strategy campaign entry/line-meta for financing date.
    const publishDatesFromLines = itemLinks.filter(link => link.kind === 'agenda').map(link => day(link.agenda_publish_on)).filter(Boolean);
    const publishDates = [...new Set((publishDatesFromLines.length ? publishDatesFromLines :
      itemPlacements.filter(link => link.kind === 'agenda').map(link => day(link.scheduled_on) || day(link.target_on))).filter(Boolean))].sort();
    const fundingDates = [...new Set([
      ...itemPlacements.filter(link => link.kind === 'campaign').map(link => day(link.target_on)),
      ...itemLinks.filter(link => link.kind === 'campaign').map(link => day(link.campaign_funding_on)),
    ].filter(Boolean))].sort();
    const mainOrder = orders[0];
    const firstPlacement = itemPlacements.find(link => link.marketing_category) || null;
    return {
      serial: index + 1, itemId: row.item_id, taskId: row.task_id, ideaCode,
      createdAt: row.task_created_at, category: firstPlacement?.marketing_category || '',
      taskName: row.task_name, mediaKind: row.media_kind, itemStatus: row.item_status,
      assignmentNo: row.task_no && reqNo ? `${row.task_no}-${String(reqNo).padStart(2, '0')}` : row.task_no,
      taskNo: row.task_no, orderNo: mainOrder?.number || '', orderName: mainOrder?.name || '', orderKind: mainOrder?.kind || '',
      orderStatus: mainOrder?.status || '', orderRefs: orders,
      assigneeName: row.assignee_name, ideaName: row.idea_name, readiness: readiness.get(String(row.item_id)) ?? (row.item_status === 'approved' ? 100 : 0),
      ratingPercentage: ratings.get(String(row.item_id)) ?? null,
      dueOn: day(row.due_on), approvedOn: row.approved_at ? saudiCalendarDay(new Date(row.approved_at)) : null,
      publishOn: publishDates[0] || null, publishDates,
      fundingOn: fundingDates[0] || null, fundingDates,
    };
  }) };
}

/* ------------------------------------------------------------------ */
/* Draft mutations                                                    */
/* ------------------------------------------------------------------ */
async function lockedDraft(tx: any, user: SessionUser, draftId: string) {
  const [draft] = await tx`select id::text,kind,name,status,plan_number::text,plan_no,version,platform_goals,work_plan_id::text,created_by::text
    from marketing.strategy_plan_drafts where id=${draftId}::uuid for update`;
  if (!draft) throw new Error(W.notFound);
  if (!canUseKind(user, draft.kind)) throw new Error(W.denied);
  return draft;
}
export async function saveStrategyDraftEntry(sql: Sql, user: SessionUser, body: Row) {
  await requireReady(sql);
  const draftId = id(body.draftId), entryId = id(body.entryId);
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    const draft = await lockedDraft(tx, user, draftId);
    if (draft.status !== 'draft') throw new Error('تم إرسال المسودة للمراجعة؛ التعديل يتم من تفاصيل الأجندة أو الحملة.');
    const [entry] = await tx<any[]>`select e.*,e.id::text,i.formats,i.media_kind from marketing.strategy_plan_draft_entries e
      join marketing.work_items i on i.id=e.item_id where e.id=${entryId}::uuid and e.draft_id=${draftId}::uuid for update`;
    if (!entry) throw new Error(W.notFound);
    if (body.version !== undefined && Number(body.version) !== Number(entry.version)) throw new Error(W.conflict);
    const scheduledOn = draft.kind === 'agenda' ? text(body.scheduledOn, 10) : null;
    if (draft.kind === 'agenda' && !isWorkDate(scheduledOn || '')) throw new Error('حدد تاريخ النشر');
    const targetOn = draft.kind === 'campaign' ? text(body.fundingOn ?? day(entry.target_on), 10) : scheduledOn!;
    if (draft.kind === 'campaign' && !isWorkDate(targetOn)) throw new Error('حدد تاريخ التمويل');
    // Any active platform / publish type that supports the idea's media, exactly
    // like the native agenda/campaign composer (not limited to produced sizes).
    const byId = new Map((await postTypeCatalog(tx as unknown as Sql)).map(type => [type.id, type]));
    const requested = list(body.platforms);
    if (requested.length > 15) throw new Error(W.invalid);
    const seenPlatforms = new Set<string>();
    const platforms = requested.map((platform: any) => {
      const platformId = id(platform.platformId);
      if (seenPlatforms.has(platformId)) throw new Error('لا يمكن تكرار نفس المنصة للفكرة الواحدة.');
      seenPlatforms.add(platformId);
      const types = list(platform.postTypes);
      if (!types.length || types.length > 30) throw new Error('اختر نوع نشر واحدًا على الأقل لكل منصة');
      const seenTypes = new Set<string>();
      return { platformId, postTypes: types.map((type: any) => {
        const postTypeId = id(type.postTypeId);
        if (seenTypes.has(postTypeId)) throw new Error('نوع النشر مكرر');
        seenTypes.add(postTypeId);
        const known = byId.get(postTypeId);
        if (!known || known.platformId !== platformId) throw new Error('نوع النشر غير متاح لهذه المنصة. حدّث الصفحة.');
        if (!supportsWorkMediaOn(entry.media_kind, known.name, draft.kind === 'agenda' ? scheduledOn : targetOn, known.platformCode)) throw new Error(`نوع النشر «${known.name}» لا يناسب ${entry.media_kind === 'video' ? 'الفيديو' : 'الصورة'}`);
        if (draft.kind !== 'campaign') return { postTypeId, budget: 0 };
        if (type.budget === '' || type.budget == null) throw new Error('أدخل ميزانية مستقلة لكل نوع نشر داخل المنصة.');
        const budget = Number(type.budget);
        if (!Number.isFinite(budget) || budget < 0 || budget > 100000000 || Math.abs(budget * 100 - Math.round(budget * 100)) > 0.000001) throw new Error(W.invalid);
        return { postTypeId, budget };
      }) };
    });
    const [saved] = await tx<any[]>`update marketing.strategy_plan_draft_entries set scheduled_on=${scheduledOn}::date,target_on=${targetOn}::date,
      platforms=${tx.json(platforms)},version=version+1,updated_at=now() where id=${entryId}::uuid returning version`;
    await tx`update marketing.strategy_plan_drafts set updated_at=now(),version=version+1 where id=${draftId}::uuid`;
    return { ok: true, id: entryId, version: saved.version, message: W.saved };
  });
}
/** Persist each idea's publishing/funding dates independently of the platform and
 * budget editor. A partial campaign remains a draft until its publication types,
 * budgets and goals pass the existing submission validator. */
export async function saveStrategyDraftEntryDates(sql: Sql, user: SessionUser, body: Row) {
  await requireReady(sql);
  const draftId = id(body.draftId), entryId = id(body.entryId);
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    const draft = await lockedDraft(tx, user, draftId);
    if (draft.status !== 'draft') throw new Error('تم إرسال المسودة للمراجعة؛ لا يمكن تعديل التاريخ هنا.');
    const [entry] = await tx<any[]>`select id::text,version,target_on from marketing.strategy_plan_draft_entries
      where id=${entryId}::uuid and draft_id=${draftId}::uuid for update`;
    if (!entry) throw new Error(W.notFound);
    if (body.version !== undefined && Number(body.version) !== Number(entry.version)) throw new Error(W.conflict);
    // Agenda is the only source of publication dates. Campaign's target_on is
    // exclusively its funding date, never a second copy of publication.
    const date = text(draft.kind === 'agenda' ? body.scheduledOn : body.fundingOn, 10);
    if (!isWorkDate(date)) throw new Error(draft.kind === 'agenda' ? 'حدد تاريخ نشر صحيحًا للفكرة' : 'حدد تاريخ تمويل صحيحًا للفكرة');
    const [saved] = await tx<any[]>`update marketing.strategy_plan_draft_entries
      set scheduled_on=${draft.kind === 'agenda' ? date : null}::date,
        target_on=${date}::date,version=version+1,updated_at=now()
      where id=${entryId}::uuid returning version`;
    await tx`update marketing.strategy_plan_drafts set updated_at=now(),version=version+1 where id=${draftId}::uuid`;
    return {ok:true,id:entryId,version:saved.version,message:draft.kind === 'agenda' ? 'تم حفظ تاريخ النشر في الأجندة' : 'تم حفظ تاريخ التمويل مستقلًا عن الأجندة'};
  });
}

export async function saveStrategyDraftSettings(sql: Sql, user: SessionUser, body: Row) {
  await requireReady(sql);
  const draftId = id(body.draftId);
  return sql.begin(async tx => {
    const draft = await lockedDraft(tx, user, draftId);
    if (draft.status !== 'draft') throw new Error(W.immutable);
    const name = text(body.name ?? draft.name, 250).replace(/\s+/g, ' ');
    if (!name) throw new Error(W.requiredFields);
    const nameKey = strategyDraftNameKey(name);
    const [duplicate] = await tx<any[]>`select 1 from marketing.strategy_plan_drafts where kind=${draft.kind} and name_key=${nameKey}
      and status='draft' and id<>${draftId}::uuid limit 1`;
    if (duplicate) throw new Error('يوجد مسودة أخرى بنفس الاسم');
    let goals = list(draft.platform_goals);
    if (draft.kind === 'campaign' && body.platformGoals !== undefined) {
      goals = list(body.platformGoals).map((row: any) => ({ platformId: id(row.platformId),
        goalIds: [...new Set(list(row.goalIds).map(id))].slice(0, 30) }));
    }
    // End of campaign is stored once on its draft, independently of every
    // idea's funding date. Do not alter the date when saving platform goals.
    const [dateSchema] = await tx<any[]>`select exists(select 1 from information_schema.columns
      where table_schema='marketing' and table_name='strategy_plan_drafts' and column_name='campaign_end_on') as ready`;
    if (!dateSchema?.ready && body.campaignEndOn !== undefined)
      throw new Error('يلزم تحديث قاعدة بيانات التسويق من الداش بورد قبل حفظ تاريخ نهاية الحملة.');
    const [storedEnd] = dateSchema?.ready ? await tx<any[]>`select campaign_end_on::text from marketing.strategy_plan_drafts where id=${draftId}::uuid` : [];
    let campaignEndOn = day(storedEnd?.campaign_end_on);
    if (draft.kind === 'campaign' && body.campaignEndOn !== undefined) {
      campaignEndOn = body.campaignEndOn === '' || body.campaignEndOn === null ? null : text(body.campaignEndOn, 10);
      if (campaignEndOn && !isWorkDate(campaignEndOn)) throw new Error('تاريخ نهاية الحملة غير صحيح');
      const [limits] = await tx<any[]>`select max(target_on)::text as latest from marketing.strategy_plan_draft_entries where draft_id=${draftId}::uuid`;
      if (campaignEndOn && limits?.latest && campaignEndOn < day(limits.latest)!)
        throw new Error('تاريخ نهاية الحملة لا يمكن أن يسبق تواريخ التمويل المحددة للأفكار.');
    }
    // Notes are optional and never overwrite an existing note on a settings
    // save that only updates platforms or campaign end dates.
    if (body.submissionNote !== undefined) {
      const [noteSchema] = await tx<any[]>`select exists(select 1 from information_schema.columns
        where table_schema='marketing' and table_name='strategy_plan_drafts' and column_name='submission_note') as ready`;
      if (!noteSchema?.ready) throw new Error('يلزم تحديث قاعدة بيانات التسويق من الداش بورد قبل حفظ ملاحظة المراجعة.');
    }
    if (dateSchema?.ready) await tx`update marketing.strategy_plan_drafts set name=${name},name_key=${nameKey},platform_goals=${tx.json(goals)},
      campaign_end_on=${draft.kind === 'campaign' ? campaignEndOn : null}::date,
      version=version+1,updated_at=now() where id=${draftId}::uuid`;
    else await tx`update marketing.strategy_plan_drafts set name=${name},name_key=${nameKey},platform_goals=${tx.json(goals)},
      version=version+1,updated_at=now() where id=${draftId}::uuid`;
    if (body.submissionNote !== undefined) await tx`update marketing.strategy_plan_drafts
      set submission_note=${text(body.submissionNote, 10000)} where id=${draftId}::uuid`;
    return { ok: true, id: draftId, message: W.saved };
  });
}
export async function deleteStrategyDraft(sql: Sql, user: SessionUser, body: Row) {
  await requireReady(sql);
  const draftId = id(body.draftId);
  return sql.begin(async tx => {
    const draft = await lockedDraft(tx, user, draftId);
    if (draft.status !== 'draft') throw new Error(W.immutable);
    if (draft.work_plan_id) throw new Error('هذه المسودة أُعيدت من حملة أو أجندة طُلب تعديلها؛ لا تُحذف. أكمل التعديل وأعد إرسالها للمراجعة.');
    if (!isManager(user) && draft.created_by !== user.id && !hasPermission(user, 'platform.superadmin') &&
        !hasPermission(user, draft.kind === 'agenda' ? 'marketing.agenda.delete' : 'marketing.campaign.delete')) throw new Error(W.denied);
    // A deleted draft is archived, NOT physically deleted; any previously linked
    // items, audit history and planning dates remain available for tracing.
    await tx`update marketing.strategy_plan_drafts
      set status='archived',version=version+1,updated_at=now()
      where id=${draftId}::uuid and status='draft'`;
    await logPlanLifecycle(tx, user, { event: 'draft_archived', kind: draft.kind, planName: draft.name, planNo: draft.plan_no, draftId });
    return { ok: true, id: draftId, message: 'تم أرشفة المسودة؛ التكليفات والروابط السابقة محفوظة' };
  });
}

/** The submitted draft of a plan, if the plan came from the strategy flow. */
export async function strategyDraftForPlan(sql: Sql, planId: string): Promise<{ id: string; status: string } | null> {
  if (!(await marketingStrategyDraftsReady(sql))) return null;
  const [row] = await sql<any[]>`select id::text,status from marketing.strategy_plan_drafts where work_plan_id=${planId}::uuid limit 1`;
  return row ? { id: String(row.id), status: String(row.status) } : null;
}

/** «إرجاع كمسودة»: a plan the reviewer sent back («مطلوب تعديل») becomes an open draft
 * again, filled from the plan's CURRENT lines, so platforms, publish types, budgets,
 * goals and dates can be edited in the normal draft editor and re-sent for review.
 * The plan itself (code, history, review note) is untouched until the re-send. */
export async function reopenStrategyDraft(sql: Sql, user: SessionUser, body: Row) {
  await requireReady(sql);
  const planId = id(body.planId);
  const draftId = await sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    const [plan] = await tx<any[]>`select id::text,kind,review_status,activated_at,is_deleted from marketing.work_plans where id=${planId}::uuid for update`;
    if (!plan || plan.is_deleted) throw new Error(W.notFound);
    const [draft] = await tx<any[]>`select id::text,kind,name,name_key,status from marketing.strategy_plan_drafts where work_plan_id=${planId}::uuid for update`;
    if (!draft) throw new Error('هذه الحملة أو الأجندة لم تُنشأ من مسودة، وتعديلها يتم من «تعديل المنتجات والجدول».');
    if (!canUseKind(user, draft.kind)) throw new Error(W.denied);
    if (draft.status === 'draft') return String(draft.id);
    if (draft.status !== 'submitted' || plan.review_status !== 'revision' || plan.activated_at)
      throw new Error('الإرجاع كمسودة متاح فقط للحملة أو الأجندة المطلوب تعديلها قبل تفعيل النشر.');
    const [prepared] = await tx<any[]>`select 1 from marketing.work_publish_targets target
      join marketing.work_plan_items l on l.id=target.line_id where l.plan_id=${planId}::uuid limit 1`;
    if (prepared) throw new Error('تم تجهيز منشورات لهذا الجدول؛ لا يمكن إرجاعه لمسودة. تواصل مع مدير النظام لمراجعة الجدولة أولًا.');
    const [clash] = await tx<any[]>`select 1 from marketing.strategy_plan_drafts where kind=${draft.kind} and name_key=${draft.name_key} and status='draft' and id<>${draft.id}::uuid limit 1`;
    if (clash) throw new Error('توجد مسودة مفتوحة بنفس الاسم. أنهِها أو غيّر اسمها أولًا.');
    const lines = await tx<any[]>`select l.product_id::text as product_id,l.post_type_id::text as post_type_id,pt.platform_id::text as platform_id,
        l.scheduled_on::text as scheduled_on,l.budget_amount::float8 as budget
      from marketing.work_plan_items l join marketing.platform_post_types pt on pt.id=l.post_type_id
      where l.plan_id=${planId}::uuid and l.is_deleted=false order by l.scheduled_on,l.id`;
    const byProduct = new Map<string, { date: string; platforms: Map<string, Array<{ postTypeId: string; budget: number }>> }>();
    for (const line of lines) {
      const group = byProduct.get(line.product_id) || { date: String(line.scheduled_on).slice(0, 10), platforms: new Map() };
      const types = group.platforms.get(line.platform_id) || [];
      types.push({ postTypeId: line.post_type_id, budget: draft.kind === 'campaign' ? Number(line.budget || 0) : 0 });
      group.platforms.set(line.platform_id, types);
      byProduct.set(line.product_id, group);
    }
    const entries = await tx<any[]>`select id::text,item_id::text from marketing.strategy_plan_draft_entries where draft_id=${draft.id}::uuid for update`;
    for (const entry of entries) {
      const group = byProduct.get(entry.item_id);
      if (!group) continue;
      const platforms = [...group.platforms.entries()].map(([platformId, postTypes]) => ({ platformId, postTypes }));
      if (draft.kind === 'agenda') await tx`update marketing.strategy_plan_draft_entries set scheduled_on=${group.date}::date,target_on=${group.date}::date,
        platforms=${tx.json(platforms)},version=version+1,updated_at=now() where id=${entry.id}::uuid`;
      else await tx`update marketing.strategy_plan_draft_entries set target_on=${group.date}::date,
        platforms=${tx.json(platforms)},version=version+1,updated_at=now() where id=${entry.id}::uuid`;
    }
    if (draft.kind === 'campaign') {
      const [campaign] = await tx<any[]>`select payload from marketing.campaigns where id=${planId}::uuid`;
      const goals = list(campaign?.payload?.platformGoals).map((row: any) => ({ platformId: String(row.platformId), goalIds: list(row.goals).map((goal: any) => String(goal.id)) }));
      const fundingTo = text(campaign?.payload?.fundingTo, 10);
      await tx`update marketing.strategy_plan_drafts set platform_goals=${tx.json(goals)},
        campaign_end_on=coalesce(nullif(${fundingTo},'')::date,campaign_end_on) where id=${draft.id}::uuid`;
    }
    await tx`update marketing.strategy_plan_drafts set status='draft',version=version+1,updated_at=now() where id=${draft.id}::uuid`;
    const [planRow] = await tx<any[]>`select plan_no,review_note from marketing.work_plans where id=${planId}::uuid`;
    await logPlanLifecycle(tx, user, { event: 'draft_reopened', kind: draft.kind, planName: draft.name, planNo: planRow?.plan_no, draftId: String(draft.id), planId,
      note: String(planRow?.review_note || '') });
    return String(draft.id);
  });
  return { ok: true, id: draftId, message: 'رجعت المسودة بنفس اختياراتك. عدّل المنصات والأهداف والميزانيات ثم أعد إرسالها للمراجعة.' };
}

/** «إرسال للمراجعة»: only complete drafts; the native createPlan() validates
 * products/formats/budgets/goals exactly like the Marketing composer. */
export async function submitStrategyDraft(sql: Sql, user: SessionUser, body: Row, deps: StrategyDraftDeps) {
  await requireReady(sql);
  const draftId = id(body.draftId);
  const [current] = await draftRows(sql, user, { id: draftId });
  if (!current) throw new Error(W.notFound);
  if (!canUseKind(user, current.kind)) throw new Error(W.denied);
  if (current.status === 'submitted' && current.workPlanId) {
    const [plan] = await sql<any[]>`select id::text,plan_no,review_status from marketing.work_plans where id=${current.workPlanId}::uuid`;
    // If plan creation succeeded but the last submit-review call failed,
    // safely complete that step on retry. Never auto-resubmit a later revision.
    if (plan?.review_status === 'in_progress')
      await deps.changePlanReview(sql, user, { planId: current.workPlanId, decision: 'submitted', note: current.submissionNote || '' });
    return { ok: true, id: plan?.id || current.workPlanId, planNo: plan?.plan_no || current.planNo, existed: true, message: W.saved };
  }
  if (!current.ideas.length) throw new Error('المسودة لا تحتوي أفكارًا بعد');
  const incomplete = current.ideas.filter(idea => !idea.ready);
  if (incomplete.length) throw new Error(`لا يمكن الإرسال للمراجعة قبل اكتمال كل الأفكار: ${incomplete.slice(0, 5).map(idea => `${idea.ideaName} (${idea.missing.join('، ')})`).join(' • ')}`);
  const platformIds = [...new Set(current.ideas.flatMap(idea => idea.platforms.map((platform: any) => String(platform.platformId))))];
  const goals = list(current.platformGoals).filter((row: any) => platformIds.includes(String(row.platformId)));
  if (current.kind === 'campaign' && (goals.length !== platformIds.length || goals.some((row: any) => !list(row.goalIds).length)))
    throw new Error('اختر الهدف من الحملة لكل منصة قبل الإرسال للمراجعة');
  const publishDates = current.kind === 'agenda' ? current.ideas.map(idea => idea.scheduledOn!).sort() : [];
  const funding = current.kind === 'campaign' ? current.ideas.map(idea => idea.fundingOn!).filter(Boolean).sort() : [];
  const payload: Row = { requestKey: draftId, kind: current.kind, name: current.name,
    // The native campaign plan uses funding as its internal date. Its
    // read-only "publication date" in the draft UI comes from the agenda.
    entries: current.ideas.map(idea => ({ productId: idea.itemId,
      date: current.kind === 'campaign' ? idea.fundingOn : idea.scheduledOn, platforms: idea.platforms })) };
  if (current.kind === 'agenda') Object.assign(payload, { agendaFrom: publishDates[0], agendaTo: publishDates.at(-1) });
  else {
    if (current.campaignEndOn && funding.at(-1) && current.campaignEndOn < funding.at(-1)!)
      throw new Error('تاريخ نهاية الحملة يسبق تاريخ تمويل أحد الأفكار. حدّث نهاية الحملة قبل الإرسال للمراجعة.');
    Object.assign(payload, { fundingFrom: funding[0], fundingTo: current.campaignEndOn || funding.at(-1), platformGoals: goals });
  }
  if (current.workPlanId) {
    // A draft reopened from «مطلوب تعديل»: the SAME plan (code, history, files) is updated, never a new one.
    const [plan] = await sql<any[]>`select id::text,plan_no,review_status,activated_at from marketing.work_plans where id=${current.workPlanId}::uuid`;
    if (!plan) throw new Error(W.notFound);
    if (plan.review_status === 'revision' && !plan.activated_at) {
      const entries = current.ideas.flatMap(idea => idea.platforms.flatMap((platform: any) => list(platform.postTypes).map((type: any) => ({
        productId: idea.itemId, postTypeId: String(type.postTypeId),
        date: current.kind === 'campaign' ? idea.fundingOn : idea.scheduledOn,
        budget: current.kind === 'campaign' ? Number(type.budget) : 0 }))));
      await deps.revisePlan(sql, user, { planId: plan.id, entries, platformGoals: goals,
        ...(current.kind === 'agenda' ? { agendaFrom: publishDates[0], agendaTo: publishDates.at(-1) }
          : { fundingFrom: funding[0], fundingTo: current.campaignEndOn || funding.at(-1) }) });
    } else if (plan.review_status !== 'submitted') throw new Error('لا يمكن إعادة إرسال هذه المسودة بعد تغيّر حالة الحملة أو الأجندة.');
    // Already re-sent (a retry after a half-finished save) only needs the draft closed again.
    await sql.begin(async tx => {
      await tx`select id from marketing.strategy_plan_drafts where id=${draftId}::uuid for update`;
      if (current.kind === 'campaign') {
        const lines = await tx<any[]>`select id::text,product_id::text from marketing.work_plan_items where plan_id=${plan.id}::uuid and is_deleted=false`;
        for (const line of lines) {
          const idea = current.ideas.find(row => row.itemId === line.product_id);
          if (!idea) continue;
          await tx`insert into marketing.strategy_plan_line_meta(line_id,draft_id,entry_id,funding_on)
            values(${line.id}::uuid,${draftId}::uuid,${idea.id}::uuid,${idea.fundingOn}::date)
            on conflict(line_id) do update set funding_on=excluded.funding_on,entry_id=excluded.entry_id,draft_id=excluded.draft_id`;
        }
      }
      await tx`update marketing.strategy_plan_drafts set status='submitted',submitted_by=${user.id}::uuid,
        submitted_at=now(),version=version+1,updated_at=now() where id=${draftId}::uuid`;
    });
    return { ok: true, id: plan.id, planNo: plan.plan_no, existed: false, message: 'تم تحديث الحملة أو الأجندة وإرسالها للمراجعة' };
  }
  // The AGD/CMP code is reserved only now (idempotent on retry).
  const code = await sql.begin(async tx => {
    const [row] = await tx<any[]>`select plan_number::text,plan_no from marketing.strategy_plan_drafts where id=${draftId}::uuid for update`;
    if (row?.plan_no) return { planNumber: String(row.plan_number), planNo: String(row.plan_no) };
    const reserved = await reservePlanCode(tx, current.kind);
    await tx`update marketing.strategy_plan_drafts set plan_number=${reserved.planNumber},plan_no=${reserved.planNo},updated_at=now() where id=${draftId}::uuid`;
    return reserved;
  });
  const created = await deps.createPlan(sql, payload, user, code);
  const planId = String(created.id);
  await sql.begin(async tx => {
    await tx`select id from marketing.strategy_plan_drafts where id=${draftId}::uuid for update`;
    if (current.kind === 'campaign') {
      const lines = await tx<any[]>`select id::text,product_id::text from marketing.work_plan_items where plan_id=${planId}::uuid and is_deleted=false`;
      for (const line of lines) {
        const idea = current.ideas.find(row => row.itemId === line.product_id);
        if (!idea) continue;
        await tx`insert into marketing.strategy_plan_line_meta(line_id,draft_id,entry_id,funding_on)
          values(${line.id}::uuid,${draftId}::uuid,${idea.id}::uuid,${idea.fundingOn}::date) on conflict(line_id) do nothing`;
      }
    }
    // A draft-specific delivery override follows its own work item into the
    // created plan. Plan approval/publication remains governed by native flow.
    const [dueSchema] = await tx<any[]>`select to_regclass('marketing.work_plan_executor_dates') is not null as ready`;
    if (dueSchema?.ready) await tx`update marketing.work_plan_executor_dates
      set plan_id=${planId}::uuid,draft_id=null,updated_at=now()
      where draft_id=${draftId}::uuid`;
    await tx`update marketing.strategy_plan_drafts set status='submitted',work_plan_id=${planId}::uuid,submitted_by=${user.id}::uuid,
      submitted_at=coalesce(submitted_at,now()),updated_at=now() where id=${draftId}::uuid`;
  });
  const [plan] = await sql<any[]>`select review_status from marketing.work_plans where id=${planId}::uuid`;
  if (plan && ['in_progress', 'revision'].includes(plan.review_status))
    await deps.changePlanReview(sql, user, { planId, decision: 'submitted', note: current.submissionNote || '' });
  return { ok: true, id: planId, planNo: code.planNo, existed: false, message: 'تم إرسال المسودة للمراجعة' };
}

/* ------------------------------------------------------------------ */
/* Campaign publication: link to «تقارير الحملات» (funding date timing) */
/* ------------------------------------------------------------------ */
export async function linkStrategyCampaign(sql: Sql, user: SessionUser, body: Row, deps: StrategyDraftDeps) {
  await requireReady(sql);
  const exceptionReason=campaignLinkExceptionReason(user,body.timingExceptionReason);
  const planId = id(body.planId);
  const lineIds = [...new Set(list(body.lineIds).map(id))];
  const platform = text(body.platform, 40).toLowerCase(), accountId = text(body.accountId, 180), campaignId = text(body.campaignId, 180);
  const pendingCreative = body.pendingCreative === true;
  const pendingGroupFor = (lineId:string) => text(list(body.lineAssignments).find(row => id(row.lineId) === lineId)?.adGroupId,180);
  const rawAssignments = pendingCreative ? lineIds.map(lineId => ({ lineId, adGroupId:pendingGroupFor(lineId), adGroupName:'', adId:'' })) : list(body.lineAssignments).map(row => ({ lineId:id(row.lineId), adGroupId:text(row.adGroupId,180), adGroupName:text(row.adGroupName,300), adId:text(row.adId,180) }));
  if (!lineIds.length || lineIds.length > 500 || !/^[a-z0-9_-]{1,40}$/.test(platform) || !accountId || !campaignId ||
      /[\u0000-\u001f]/.test(accountId + campaignId) || rawAssignments.length !== lineIds.length ||
      new Set(rawAssignments.map(row=>row.lineId)).size !== lineIds.length || lineIds.some(lineId=>!rawAssignments.some(row=>row.lineId===lineId))) throw new Error(W.invalid);
  if (!hasPermission(user, 'marketing.publish_prep.manage') && !(await deps.canReviewPlan(sql, user))) throw new Error(W.denied);
  if (!(await marketingStrategyDraftsReady(sql))) throw new Error(STRATEGY_DRAFT_MIGRATION_MESSAGE);
  if (!(await marketingStrategyCampaignAdGroupLinksReady(sql))) throw new Error('حدّث قاعدة بيانات التسويق إلى schema-25 لتفعيل ربط مجموعات الإعلانات.');
  if (!(await marketingStrategyCampaignCreativeLinksReady(sql))) throw new Error('حدّث قاعدة بيانات التسويق إلى schema-26 لتفعيل ربط الكرييتيف بالمنشورات.');
  if (!(await marketingStrategyCampaignSharedAdsReady(sql))) throw new Error('حدّث قاعدة بيانات التسويق إلى schema-28 للسماح بربط الإعلان بأكثر من منشور.');
  const {verifyPublishCatalogAssignments,assertPublishCatalogLinePlatforms,verifyPendingCampaignLink}=await import('../_publish-campaign-catalog.js');
  const pendingModule = await import('../_campaign-pending-link.js');
  const pendingLink = pendingCreative ? (await pendingModule.requirePendingCreativeReady(sql), await verifyPendingCampaignLink(sql,platform,accountId,campaignId,rawAssignments.map(row=>row.adGroupId))) : null;
  const {campaignName,assignments:verifiedAssignments}=pendingCreative ? {campaignName:pendingLink!.campaignName,assignments:[] as any[]} : await verifyPublishCatalogAssignments(sql,platform,accountId,campaignId,rawAssignments);
  const assignmentByLine=new Map(verifiedAssignments.map(row=>[row.lineId,row]));
  const today = saudiCalendarDay();
  return sql.begin(async tx => {
    const [plan] = await tx<any[]>`select p.id::text,p.kind,p.review_status,p.is_deleted from marketing.work_plans p
      join marketing.strategy_plan_drafts d on d.work_plan_id=p.id where p.id=${planId}::uuid for update of p`;
    if (!plan || plan.is_deleted || plan.kind !== 'campaign') throw new Error(W.notFound);
    if (!['publishing', 'published'].includes(plan.review_status)) throw new Error('لا يمكن ربط الحملة بالنشر المباشر قبل اعتمادها');
    const valid = await tx<{id:string;platform_code:string;platform_name:string}[]>`select l.id::text,pf.code as platform_code,pf.name as platform_name
      from marketing.work_plan_items l left join marketing.platform_post_types pt on pt.id=l.post_type_id
      left join marketing.platforms pf on pf.id=pt.platform_id
      where l.plan_id=${planId}::uuid and l.is_deleted=false and l.id=any(${lineIds}::uuid[])`;
    if (valid.length !== lineIds.length) throw new Error(W.invalid);
    assertPublishCatalogLinePlatforms(platform,valid);
    const pendingIds = await strategyItemsPendingFiles(tx as unknown as Sql, (await tx<any[]>`select distinct product_id::text from marketing.work_plan_items where id=any(${lineIds}::uuid[])`).map(row => row.product_id));
    if (pendingIds.size) throw new Error('بعض المنشورات المختارة لم يُسلَّم منتجها النهائي بعد — لا يمكن ربطها بالنشر المباشر قبل التنفيذ والاعتماد');
    if (pendingCreative) {
      const saved=await pendingModule.savePendingCampaignLinks(tx,user,today,{platform,accountId,campaignId,campaignName},lineIds,new Map(rawAssignments.filter(row=>row.adGroupId).map(row=>[row.lineId,{id:row.adGroupId,name:pendingLink!.groupNames.get(row.adGroupId)||row.adGroupId}])));
      await tx`update marketing.work_plan_items set updated_at=now() where id=any(${saved}::uuid[])`;
      return { ok: true, id: planId, linkedOn: today, excusedLineIds: [] as string[], pendingLineIds: saved, message: 'تم الربط المبدئي بالحملة؛ يلزم استكمال المجموعة والإعلان لاحقًا' };
    }
    // Ad identity may be shared by multiple lines. Upsert only the selected
    // line IDs; other posts referencing the same ad are never touched.
    // The original first link date is intentionally preserved on conflict.
    for (const lineId of lineIds) {
      const ad=assignmentByLine.get(lineId)!;
      await tx`insert into marketing.strategy_campaign_links
        (line_id,platform,account_id,campaign_id,campaign_name,ad_group_id,ad_group_name,ad_id,ad_name,creative_id,linked_on,linked_by)
        values(${lineId}::uuid,${platform},${accountId},${campaignId},${campaignName},
          ${ad.adGroupId},${ad.adGroupName},
          ${ad.adId},${ad.adName},${ad.creativeId||null},${today}::date,${user.id}::uuid)
        on conflict(line_id) do update set platform=excluded.platform,account_id=excluded.account_id,
          campaign_id=excluded.campaign_id,campaign_name=excluded.campaign_name,
          ad_group_id=excluded.ad_group_id,ad_group_name=excluded.ad_group_name,
          ad_id=excluded.ad_id,ad_name=excluded.ad_name,creative_id=excluded.creative_id,updated_at=now()`;
    }
    if (await marketingStrategyCampaignPendingCreativeReady(sql)) await pendingModule.clearPendingFlag(tx,lineIds);
    const excusedLineIds=await recordCampaignLinkExceptions(tx,user,exceptionReason,planId,{platform,accountId,campaignId},lineIds,true);
    await tx`update marketing.work_plan_items set updated_at=now() where id=any(${lineIds}::uuid[])`;
    return { ok: true, id: planId, linkedOn: today, excusedLineIds, message: 'تم ربط الحملة بالنشر المباشر' };
  });
}

/** Post-processing for planLines(): strategy campaign lines are measured
 * against their funding date and published by the campaign-report link.
 * Native agenda/campaign lines are returned unchanged. */
export async function decorateStrategyPlanLines<T extends Row>(sql: Sql, rows: T[]): Promise<T[]> {
  if (!rows.length || !(await marketingStrategyDraftsReady(sql))) return rows;
  const lineIds = rows.map(row => String(row.id));
  const planIds = [...new Set(rows.map(row => String(row.plan_id)))];
  const groupsReady=await marketingStrategyCampaignAdGroupLinksReady(sql);
  const creativeReady=await marketingStrategyCampaignCreativeLinksReady(sql);
  const [meta, links, drafts] = await Promise.all([
    sql<any[]>`select line_id::text,funding_on::text from marketing.strategy_plan_line_meta where line_id=any(${lineIds}::uuid[])`,
    creativeReady
      ? sql<any[]>`select line_id::text,platform,account_id,campaign_id,campaign_name,ad_group_id,ad_group_name,ad_id,ad_name,creative_id,linked_on::text from marketing.strategy_campaign_links where line_id=any(${lineIds}::uuid[])`
      : groupsReady
        ? sql<any[]>`select line_id::text,platform,account_id,campaign_id,campaign_name,ad_group_id,ad_group_name,null::text as ad_id,null::text as ad_name,null::text as creative_id,linked_on::text from marketing.strategy_campaign_links where line_id=any(${lineIds}::uuid[])`
        : sql<any[]>`select line_id::text,platform,account_id,campaign_id,campaign_name,null::text as ad_group_id,null::text as ad_group_name,null::text as ad_id,null::text as ad_name,null::text as creative_id,linked_on::text from marketing.strategy_campaign_links where line_id=any(${lineIds}::uuid[])`,
    sql<any[]>`select id::text,work_plan_id::text from marketing.strategy_plan_drafts where work_plan_id=any(${planIds}::uuid[])`,
  ]);
  if (!drafts.length) return rows;
  const strategyPlanIds = new Set(drafts.map(row => row.work_plan_id));
  const pendingItems = await strategyItemsPendingFiles(sql, [...new Set(rows.filter(row => strategyPlanIds.has(String(row.plan_id))).map(row => String(row.product_id)))]);
  const fundingByLine = new Map(meta.map(row => [row.line_id, day(row.funding_on)]));
  const pendingReady = await marketingStrategyCampaignPendingCreativeReady(sql);
  const pendingIds = pendingReady ? new Set((await sql<{ line_id: string }[]>`select line_id::text from marketing.strategy_campaign_links where line_id=any(${lineIds}::uuid[]) and creative_pending`).map(row => row.line_id)) : new Set<string>();
  const readyWithAds = pendingIds.size ? await (await import('../_publish-campaign-catalog.js')).pendingLinksWithAds(sql, [...pendingIds]) : new Set<string>();
  const linkByLine = new Map(links.map(row => [row.line_id, row]));
  const exceptions=await campaignLinkExceptions(sql,links.map(row=>row.line_id));
  const draftByPlan = new Map(drafts.map(row => [row.work_plan_id, row.id]));
  const today = saudiCalendarDay();
  return rows.map(row => {
    const draftId = draftByPlan.get(String(row.plan_id));
    if (!draftId) return row;
    const strategy_product_pending = pendingItems.has(String(row.product_id));
    if (row.kind !== 'campaign') return { ...row, strategy_draft_id: draftId, strategy_product_pending };
    const fundingOn = fundingByLine.get(String(row.id)) || null;
    const link = linkByLine.get(String(row.id)) || null;
    // A «ربط مبدئي» (campaign only, creative pending) is not a completed link: the post is not published yet.
    const pendingCreative = Boolean(link) && pendingIds.has(String(row.id));
    // Timing is judged by the day of the first (provisional) link, so completing the ad/creative later never makes the post late.
    const linkedOn = link ? day(link.linked_on) : null;
    const publishedReady = Boolean(row.published_ready) || (Boolean(link) && !pendingCreative);
    // Creative link rule: only a complete link (campaign + ad + creative) counts as published. A missing or provisional
    // (creative pending) link past the due day is «تأخر في النشر»; before the due day it simply waits.
    const timing=classifyWorkPublicationTiming(fundingOn || row.scheduled_on,Boolean(link)&&!pendingCreative,linkedOn,today);
    const exceptionReason=timing==='late'?exceptions.get(String(row.id)):undefined;
    return { ...row, strategy_draft_id: draftId, strategy_product_pending, strategy_funding_on: fundingOn,
      strategy_campaign_link: link ? { platform: link.platform, accountId: link.account_id, campaignId: link.campaign_id,
        campaignName: link.campaign_name, adGroupId: link.ad_group_id || null, adGroupName: link.ad_group_name || null, adId:link.ad_id||null, adName:link.ad_name||null, creativeId:link.creative_id||null, linkedOn,
        ...(pendingCreative ? { pendingCreative: true, catalogHasAds: readyWithAds.has(String(row.id)) } : {}) } : null,
      published_ready: publishedReady,
      published_on: link ? linkedOn : row.published_on,
      publication_timing: exceptionReason ? 'excused' : timing, campaign_link_exception_reason:exceptionReason||null,
      status: row.review_status === 'publishing' && publishedReady ? 'published' : row.status };
  });
}

/** Product rows for pickers: the strategy category and the draft/plan code
 * (رقم الطلب). Native fields are untouched; rows without a draft get nothing. */
export async function decorateStrategyProducts<T extends Row>(sql: Sql, rows: T[]): Promise<T[]> {
  if (!rows.length || !(await marketingStrategyDraftsReady(sql))) return rows;
  const ids = rows.map(row => String(row.id));
  const placements = await sql<any[]>`select e.item_id::text,e.marketing_category,d.plan_no,coalesce(p.is_deleted,false) as plan_deleted
    from marketing.strategy_plan_draft_entries e join marketing.strategy_plan_drafts d on d.id=e.draft_id
    left join marketing.work_plans p on p.id=d.work_plan_id where e.item_id=any(${ids}::uuid[]) order by e.added_at`;
  const byItem = new Map<string, any>();
  for (const row of placements) if (!row.plan_deleted || !byItem.has(row.item_id)) byItem.set(row.item_id, row);
  return rows.map(row => {
    const placement = byItem.get(String(row.id));
    return placement ? { ...row, strategy_category: placement.marketing_category || '', strategy_order_no: placement.plan_no } : row;
  });
}

/** Items (of strategy plans) whose final files are not yet approved: their
 * publications cannot be prepared or published until execution completes. */
async function strategyItemsPendingFiles(sql: Sql, itemIds: string[]) {
  if (!itemIds.length) return new Set<string>();
  const rows = await sql<any[]>`select i.id::text,i.status,i.formats,i.media_kind,
      coalesce((select jsonb_agg(jsonb_build_object('id',f.id::text,'name',f.original_name,'mime_type',f.mime_type,
        'category',j.category,'format_id',j.format_id,'status',f.status))
        from marketing.work_item_files j join marketing.files f on f.id=j.file_id
        where j.item_id=i.id and j.category='final' and f.status='ready'),'[]'::jsonb) as files
    from marketing.work_items i where i.id=any(${itemIds}::uuid[])`;
  return new Set(rows.filter(row => row.status !== 'approved' ||
    !finalCoverage({ formats: list(row.formats), files: list(row.files), media_kind: row.media_kind } as any)).map(row => String(row.id)));
}

/** Strategy flow: a strategy requirement (files) may be scheduled before it is
 * executed. Visibility follows the same scope as the products list. */
export async function strategyPendingProduct(db: any, user: SessionUser, itemId: string,
  scope: { productManager: boolean; manager: boolean; departments: string[] }) {
  if (!(await marketingStrategyDraftsReady(db))) return null;
  const [row] = await db`select i.*,i.id::text,i.task_id::text,i.due_on::text,t.task_no,t.name as task_name
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id left join core.departments cd on cd.id=i.department_id
    where i.id=${itemId}::uuid and t.is_deleted=false and i.delivery_mode='files' and i.status<>'rejected'
      and exists(select 1 from marketing.work_history h where h.task_id=t.id and h.action='strategy_assigned')
      and (${scope.productManager} or ${scope.manager} or i.assigned_to=${user.id}::uuid or t.created_by=${user.id}::uuid or cd.code=any(${scope.departments}::text[]))`;
  return row ? { ...row, strategy_pending: true } : null;
}

/** «إنشاء حملة / إنشاء أجندة»: strategy requirements shown before execution,
 * in the same shape as products() so the native composer can list them. */
export async function strategyPlanProducts(sql: Sql, user: SessionUser, scope: { productManager: boolean; manager: boolean; departments: string[] }) {
  if (!hasPermission(user, 'marketing.products.view')) throw new Error(W.denied);
  if (!(await marketingStrategyDraftsReady(sql))) return { ok: true, rows: [] as any[] };
  const rows = await sql<any[]>`select i.*,i.id::text,i.task_id::text,i.due_on::text,t.task_no,t.name as task_name,
      coalesce(u.full_name,'') as assignee_name,requirement.requirement_number,
      (select h.data from marketing.work_history h where h.task_id=t.id and h.action='strategy_assigned' order by h.id desc limit 1) as marker
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
    left join core.users u on u.id=i.assigned_to left join core.departments cd on cd.id=i.department_id
    left join lateral (select numbered.requirement_number from (
      select candidate.id,row_number() over(order by candidate.sort_order,candidate.created_at,candidate.id)::int as requirement_number
      from marketing.work_items candidate where candidate.task_id=i.task_id) numbered where numbered.id=i.id) requirement on true
    where t.is_deleted=false and i.delivery_mode='files' and i.status<>'rejected'
      and exists(select 1 from marketing.work_history h where h.task_id=t.id and h.action='strategy_assigned')
      and (${scope.productManager} or ${scope.manager} or i.assigned_to=${user.id}::uuid or t.created_by=${user.id}::uuid or cd.code=any(${scope.departments}::text[]))
    order by t.created_at desc,requirement.requirement_number`;
  const decorated = await decorateStrategyProducts(sql, rows.map(row => {
    const keys = list(row.marker?.clientKeys), codes = list(row.marker?.itemIdeaCodes);
    const position = keys.indexOf(String(row.client_key));
    const { marker: _marker, ...rest } = row;
    return { ...rest, idea_code: position >= 0 ? String(codes[position] || '') : '', files: [], strategy_pending: row.status !== 'approved',
      statement: `${row.task_name} - ${row.media_kind === 'video' ? W.video : W.image}` };
  }));
  return { ok: true, rows: decorated };
}

/** «حذف الاسم» from the strategy assignment page: open drafts only; tasks and
 * products are never removed. Called by the integration (owner session). */
export async function deleteStrategyDraftFromIntegration(sql: Sql, draftId: string) {
  if (!(await marketingStrategyDraftsReady(sql))) throw new Error(`Invalid placement: ${STRATEGY_DRAFT_MIGRATION_MESSAGE}`);
  const [removed] = await sql<any[]>`update marketing.strategy_plan_drafts
    set status='archived',version=version+1,updated_at=now()
    where id=${draftId}::uuid and status='draft' returning id::text,name`;
  if (!removed) throw new Error('Invalid placement: المسودة غير موجودة أو تم إرسالها للمراجعة.');
  return { ok: true, id: removed.id, name: removed.name, archived: true };
}

/** Strategy plans: caption + hashtags of a publication can be written before
 * the product is delivered. Publishing/link still waits for final files. */
export async function saveStrategyLineCopy(sql: Sql, user: SessionUser, body: Row, planLines: (db: Sql, user: SessionUser, planId?: string) => Promise<any[]>) {
  if (!hasPermission(user, 'marketing.publish_prep.manage')) throw new Error(W.denied);
  const lineId = id(body.lineId);
  const caption = text(body.caption, 10000), hashtags = text(body.hashtags, 3000);
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    const [line] = await tx<any[]>`select l.id::text,l.plan_id::text,l.version from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
      where l.id=${lineId}::uuid and l.is_deleted=false and p.is_deleted=false for update of l`;
    if (!line) throw new Error(W.notFound);
    if (body.version !== undefined && Number(body.version) !== Number(line.version)) throw new Error(W.conflict);
    const visible = (await planLines(tx as unknown as Sql, user, line.plan_id)).find(row => row.id === lineId);
    if (!visible || !visible.strategy_draft_id) throw new Error(W.denied);
    if (Number(visible.prepared_count || 0) > 0) throw new Error('المنشور مُجهز بالفعل؛ عدّل الكابشن من زر «فتح» في تجهيز النشر.');
    await tx`update marketing.work_plan_items set caption=${caption},hashtags=${hashtags},version=version+1,updated_at=now() where id=${lineId}::uuid`;
    return { ok: true, id: lineId, message: W.saved };
  });
}
