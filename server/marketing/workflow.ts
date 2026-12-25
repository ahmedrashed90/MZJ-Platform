import { campaignLinkExceptionReason, recordCampaignLinkExceptions, campaignLinkExceptions } from './campaign-link-exception.js';
import { getPlanExecutorDates, savePlanExecutorDates, planExecutorDatesSchemaReady } from './plan-executor-dates.js';
import { applyApprovedPlanExecutorDates } from './approved-executor-dates.js';
import { getBulkPublishSettings, bulkPublishSettingFor, bulkPublishAtTimeCodes, defaultPublishTimeFor, publishSettingFor, getAutoActivationSettings } from '../_marketing-bulkpublish-settings.js';
import { bulkPublishConfigured, riyadhPublishIso, bulkPublishStatus, rescheduleBulkPublish, bulkPublishLabel, bulkPublishPostsOf, riyadhMinutesAfter, SNAPCHAT_STORY_SPACING_MS } from '../_marketing-bulkpublish.js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomUUID } from 'node:crypto';
import { strategyRead } from '../agent/_agent-strategy-client.js';
import { getSql, withDatabaseAdvisoryLock } from '../_db.js';
import { loadUserProfile, type SessionUser } from '../_auth.js';
import { hasPermission, isPlatformAdmin } from '../../shared/system-access.js';
import { sizeMixSlot, sizeMixProblems } from '../../shared/marketing-size-mix.js';
import { getSystemAccess } from '../_access-control.js';
import { assertMarketingWorkflowReady, marketingPlanScheduleSchemaStatus, marketingWorkflowStructureStatus, ensureMarketingWorkflowSchema } from '../_marketing-workflow-schema.js';
import { createNotification } from '../_notifications.js';
import { createUploadUrl, headMediaObject, mediaStorageConfigured, buildMarketingStorageKey } from '../_media-storage.js';
import { createGoogleDriveResumableUpload, verifyGoogleDriveUploadedFile } from '../_google-drive-storage.js';
import { normalizeMarketingPublishFormat } from '../../shared/marketing-publishing.js';
import { publishCopyOptional } from '../../shared/marketing-publish-preparation.js';
import { normalizeYouTubePublishOptions } from '../../shared/youtube-publishing.js';
import { WORK_INQUIRY_RETURN_STATES } from '../../shared/marketing-workflow.js';
import { workBulkPublishKey, finalCoverage, workFormatsReadyForReview, matchingWorkflowPublishFiles, fallbackWorkPublishFiles, defaultWorkPublishTime, workTargetAspectRatio, WORK_AUTO_PUBLISH_PLATFORMS, workPlatformSupportsAutoPublish, workPlatformUsesBulkPublish, workPlatformPublishable, workManualOnlyPublish, WORK_BULKPUBLISH_PLATFORM_CODES, workItemReadiness, workReadiness, workReviewableFormats, linkedCaptureItemIds, isWorkDate, supportsWorkMedia, ideaFileAllowed, workFileMatches, workDate, type WorkItem, type WorkFormat, type WorkCapabilities } from '../../shared/marketing-workflow.js';
import { W } from '../../shared/marketing-workflow-labels.js';
import { assertFinalMediaDimensions, ENFORCE_FINAL_MEDIA_DIMENSIONS } from '../../shared/marketing-media-dimensions.js';
import { publisherCriteria, publisherRatingResult, isPublisherScore, type PublisherScores } from '../../shared/marketing-publisher-rating.js';
import { mediaByteRange } from './media-range.js';
import { classifyWorkPublicationTiming, saudiCalendarDay } from '../../shared/marketing-publication-timing.js';
import { buildCalendarPlanEvents, type CalendarPlanRow } from '../../shared/marketing-plan-calendar.js';
import { evaluationSettings, manageEvaluationSetting, saveItemRating, manageItemReviewNote, ratingsReport, canGradeWorkItem, saveRejectedItemRating } from './evaluations.js';
import { decorateStrategyPlanLines, decorateStrategyProducts, strategyPendingProduct, strategyPlanProducts, saveStrategyLineCopy, strategyDraftsForDashboard, strategyDraftDetail, strategyPlanReport, strategyProducts,
  saveStrategyDraftEntry, saveStrategyDraftEntryDates, saveStrategyDraftSettings, deleteStrategyDraft, submitStrategyDraft, reopenStrategyDraft, strategyDraftForPlan, linkStrategyCampaign, type StrategyDraftDeps } from './strategy-drafts.js';
import { marketingStrategyDraftsReady, marketingStrategyCampaignAdGroupLinksReady, marketingStrategyCampaignCreativeLinksReady, marketingStrategyCampaignSharedAdsReady } from '../_marketing-workflow-schema.js';
import { strategyCodeMap, calculateIdeaTracking, type StrategyAssignedItem, type StrategyMarker } from '../../shared/marketing-idea-identity.js';
import { logPlanLifecycle, planLifecycleTimeline } from './plan-lifecycle.js';
import { sendAgendaPublicationSnapshot } from './agenda-publication-sync.js';
import { canRescheduleAgendaIdeas, getAgendaIdeaSchedule, saveAgendaIdeaSchedule } from './agenda-idea-schedule.js';

type Sql = ReturnType<typeof getSql>;
type Row = Record<string, any>;
export type WorkflowServices = {
  meta: (sql: Sql, user: SessionUser, synchronize?: boolean) => Promise<any>;
  streamFile: (sql: Sql, id: string, user: SessionUser, response: VercelResponse, download: boolean, range?: string) => Promise<any>;
  publishItem: (sql: Sql, schedule: any, user: SessionUser) => Promise<any>;
  validatePublishItem: (sql: Sql, schedule: any) => Promise<void>;
  youtubeDefaults: (sql: Sql) => Promise<any>;
  legacyDatabase: (sql: Sql, user: SessionUser) => Promise<any>;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function text(v: unknown, limit = 2000) { return String(v ?? '').trim().slice(0, limit); }
function id(v: unknown): string { const s = text(v, 64); if (!uuidPattern.test(s)) throw new Error(W.invalid); return s; }
function list(v: unknown): any[] { return Array.isArray(v) ? v : []; }
function json(value: unknown): any { return JSON.parse(JSON.stringify(value ?? null)); }
function requirePermission(user: SessionUser, permission: string) { if (!hasPermission(user, permission)) throw new Error(W.denied); }
function isManager(user: SessionUser) {
  return (hasPermission(user, 'marketing.task.view_all') || hasPermission(user, 'marketing.task.review')) && getSystemAccess(user, 'marketing').dataScope === 'all';
}
function departmentScope(user: SessionUser) {
  const access = getSystemAccess(user, 'marketing');
  return ['department', 'departments', 'branch_and_department'].includes(access.dataScope) &&
    (hasPermission(user, 'marketing.task.view_all') || hasPermission(user, 'marketing.task.review')) ? access.departmentCodes : [];
}
/** Only the Marketing administrator or platform system administrator may remove
 * a configured output size. Review permission by itself is insufficient. */
function canManageItemFormats(user: SessionUser) {
  const marketingRole = getSystemAccess(user, 'marketing').roleCode;
  return hasPermission(user, 'platform.superadmin') ||
    ((marketingRole === 'marketing_admin' || (user.roleCodes || []).includes('marketing_admin')) &&
      hasPermission(user, 'marketing.task.review'));
}
function canManagePublishControls(user: SessionUser) {
  return hasPermission(user, 'platform.superadmin') ||
    (getSystemAccess(user, 'marketing').roleCode === 'marketing_admin' &&
      hasPermission(user, 'settings.marketing.manage'));
}
function canDeletePlan(user: SessionUser, kind: 'agenda' | 'campaign') {
  return canManagePublishControls(user) &&
    hasPermission(user, kind === 'agenda' ? 'marketing.agenda.delete' : 'marketing.campaign.delete');
}
/** The absent-table fallback keeps existing dashboards readable before schema-13. */
async function publishControlSettings(sql: Sql) {
  const [table] = await sql<{ ready: boolean }[]>`select to_regclass('marketing.work_publish_controls') is not null as ready`;
  if (!table?.ready) return { enabled: false, migrationRequired: true };
  const [row] = await sql<{ dashboard_publish_enabled: boolean }[]>`
    select dashboard_publish_enabled from marketing.work_publish_controls where singleton=true`;
  return { enabled: Boolean(row?.dashboard_publish_enabled), migrationRequired: false };
}
async function savePublishControlSettings(sql: Sql, user: SessionUser, body: Row) {
  if (!canManagePublishControls(user)) throw new Error(W.denied);
  if (typeof body.enabled !== 'boolean') throw new Error(W.invalid);
  const settings = await publishControlSettings(sql);
  if (settings.migrationRequired) throw new Error('حدّث قاعدة بيانات التسويق من الداش بورد أولًا لتفعيل إعدادات النشر');
  await sql`insert into marketing.work_publish_controls(singleton,dashboard_publish_enabled,updated_by,updated_at)
    values(true,${body.enabled},${user.id}::uuid,now())
    on conflict(singleton) do update set dashboard_publish_enabled=excluded.dashboard_publish_enabled,
      updated_by=excluded.updated_by,updated_at=now()`;
  return { ok: true, enabled: body.enabled, message: 'تم حفظ إعداد زر النشر' };
}
/** Campaign goals are configured by marketing settings administrators.
 * Publication reviewers may map already-created campaigns without editing
 * budgets, status, dates or publication records. */
async function campaignGoalSettings(sql: Sql, user: SessionUser) {
  if (!['settings.marketing.view','settings.marketing.manage','marketing.campaign.create','marketing.campaign.edit','marketing.dashboard.view','marketing.database.view'].some(permission => hasPermission(user, permission)) && !(await canReviewPlan(sql,user))) throw new Error(W.denied);
  const [table] = await sql<{ ready: boolean }[]>`select to_regclass('marketing.work_campaign_goals') is not null as ready`;
  if (!table?.ready) return { ok: true, goals: [], migrationRequired: true };
  const goals = await sql<any[]>`select id::text,name,sort_order,is_active from marketing.work_campaign_goals where is_active=true order by sort_order,name`;
  return { ok: true, goals, migrationRequired: false };
}
async function manageCampaignGoal(sql: Sql, user: SessionUser, body: Row, remove = false) {
  requirePermission(user, 'settings.marketing.manage');
  const [table] = await sql<{ ready: boolean }[]>`select to_regclass('marketing.work_campaign_goals') is not null as ready`;
  if (!table?.ready) throw new Error('حدّث جداول التسويق من الداش بورد أولًا لإدارة أهداف الحملات.');
  const targetId = body.id ? id(body.id) : null;
  if (remove) {
    if (!targetId) throw new Error(W.invalid);
    const [removed] = await sql<any[]>`update marketing.work_campaign_goals set is_active=false,updated_by=${user.id}::uuid,updated_at=now()
      where id=${targetId}::uuid and is_active=true returning id`;
    if (!removed) throw new Error(W.notFound);
    return { ok:true,id:targetId,message:'تم حذف الهدف من الاختيارات الجديدة مع الاحتفاظ به في الحملات السابقة.' };
  }
  const name = text(body.name,121).replace(/\s+/g,' ').trim();
  const sortOrder = Number(body.sortOrder || 0);
  if (!name || name.length > 120 || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) throw new Error('أدخل اسم هدف صحيحًا وترتيبًا صالحًا.');
  const [duplicate] = await sql<any[]>`select id::text from marketing.work_campaign_goals where is_active=true and lower(btrim(name))=lower(${name}) and (${targetId}::uuid is null or id<>${targetId}::uuid) limit 1`;
  if (duplicate) throw new Error('هذا الهدف موجود بالفعل في الإعدادات.');
  if (targetId) {
    const [updated] = await sql<any[]>`update marketing.work_campaign_goals set name=${name},sort_order=${sortOrder},updated_by=${user.id}::uuid,updated_at=now() where id=${targetId}::uuid and is_active=true returning id`;
    if (!updated) throw new Error(W.notFound);
    return { ok:true,id:targetId,message:'تم تحديث الهدف.' };
  }
  const [added] = await sql<any[]>`insert into marketing.work_campaign_goals(name,sort_order,created_by,updated_by)
    values(${name},${sortOrder},${user.id}::uuid,${user.id}::uuid) returning id::text`;
  return { ok:true,id:added.id,message:'تمت إضافة الهدف.' };
}
/** Validate IDs against the current catalog, and snapshot the official names.
 * Malformed, foreign or duplicate platform/goal selections are rejected. */
async function validateCampaignPlatformGoals(tx: any, requested: unknown, permittedPlatforms: string[]) {
  if (!Array.isArray(requested)) throw new Error('اختر هدفًا واحدًا على الأقل لكل منصة في الحملة.');
  const allowed = new Set(permittedPlatforms.map(platformId => platformId.toLowerCase()));
  const selected = new Map<string,string[]>();
  if (requested.length !== allowed.size) throw new Error('حدد أهداف جميع المنصات في الحملة بدون تكرار.');
  for (const item of requested) {
    if (!item || typeof item !== 'object') throw new Error(W.invalid);
    const platformId = id(item.platformId).toLowerCase();
    if (!allowed.has(platformId) || selected.has(platformId)) throw new Error('اختيارات المنصات غير مطابقة للحملة.');
    if (!Array.isArray(item.goalIds) || !item.goalIds.length || item.goalIds.length > 30) throw new Error('اختر من هدف واحد إلى 30 هدفًا لكل منصة.');
    const ids = item.goalIds.map((value: unknown) => id(value).toLowerCase());
    if (new Set(ids).size !== ids.length) throw new Error('لا يمكن اختيار نفس الهدف مرتين للمنصة.');
    selected.set(platformId,ids);
  }
  const wantedIds = [...new Set([...selected.values()].flat())];
  const catalog = await tx<any[]>`select id::text,name from marketing.work_campaign_goals where is_active=true and id=any(${wantedIds}::uuid[])`;
  const names = new Map<string, string>(catalog.map((goal: any): [string, string] => [String(goal.id), String(goal.name)]));
  if (names.size !== wantedIds.length) throw new Error('بعض الأهداف المختارة لم تعد متاحة في الإعدادات. حدّث الصفحة واختَر أهدافًا فعالة.');
  return [...selected.entries()].map(([platformId,goalIds]) => ({ platformId, goals: goalIds.map(goalId => ({ id:goalId,name:names.get(goalId)! })) }));
}
async function saveCampaignGoals(sql: Sql, user: SessionUser, body: Row) {
  const planId = id(body.planId);
  if (!(await canReviewPlan(sql,user))) throw new Error('تعديل أهداف الحملات السابقة متاح فقط لحسابات مراجعة واعتماد الحملات.');
  return sql.begin(async tx => {
    const [plan] = await tx<any[]>`select id,kind,is_deleted from marketing.work_plans where id=${planId}::uuid for update`;
    if (!plan || plan.is_deleted || plan.kind!=='campaign') throw new Error(W.notFound);
    const platforms = await tx<any[]>`select distinct pf.id::text as id from marketing.work_plan_items item
      join marketing.platform_post_types pt on pt.id=item.post_type_id join marketing.platforms pf on pf.id=pt.platform_id
      where item.plan_id=${planId}::uuid and item.is_deleted=false`;
    if (!platforms.length) throw new Error('الحملة ليس بها منصات نشر لاختيار أهداف لها.');
    const platformGoals = await validateCampaignPlatformGoals(tx,body.platformGoals,platforms.map((p: any)=>p.id));
    const [updated] = await tx<any[]>`update marketing.campaigns set payload=jsonb_set(coalesce(payload,'{}'::jsonb),'{platformGoals}',${tx.json(platformGoals)}::jsonb,true),updated_at=now()
      where id=${planId}::uuid and is_deleted=false returning id`;
    if (!updated) throw new Error(W.notFound);
    await tx`update marketing.work_plans set updated_at=now() where id=${planId}::uuid`;
    return { ok:true,id:planId,platformGoals,message:'تم حفظ أهداف المنصات للحملة دون تعديل النشر أو الاعتماد أو الميزانيات.' };
  });
}
/** A Marketing-owned, reusable product: never a strategy task or a final-file approval. */
const MANUAL_KEYWORDS_TASK_NO = 'MANUAL-KEYWORDS';
const MANUAL_KEYWORDS_NAME = 'كلمات بحث';
function isManualKeywordsProduct(taskNo: unknown): boolean {
  return String(taskNo || '') === MANUAL_KEYWORDS_TASK_NO;
}
function canAddManualKeywordsProduct(user: SessionUser): boolean {
  return hasPermission(user, 'marketing.products.view') && hasPermission(user, 'marketing.campaign.create');
}
function productManager(user: SessionUser) {
  return getSystemAccess(user, 'marketing').dataScope === 'all' &&
    (hasPermission(user, 'marketing.products.view') || hasPermission(user, 'marketing.publish_prep.view'));
}
export function workflowCapabilities(user: SessionUser): WorkCapabilities {
  return {
    createTask: hasPermission(user, 'marketing.task.create'), editTask: hasPermission(user, 'marketing.task.edit'),
    review: hasPermission(user, 'marketing.task.review'), manageFormats: canManageItemFormats(user), createAgenda: hasPermission(user, 'marketing.agenda.create'),
    createCampaign: hasPermission(user, 'marketing.campaign.create'), products: hasPermission(user, 'marketing.products.view'),
    prepare: hasPermission(user, 'marketing.publish_prep.manage'), publish: hasPermission(user, 'marketing.publish.now'), viewAll: isManager(user),
  };
}
function queryBody(request: VercelRequest): Row {
  if (request.body && typeof request.body === 'object' && !Array.isArray(request.body)) return request.body;
  if (typeof request.body === 'string') { try { return JSON.parse(request.body); } catch { throw new Error(W.invalid); } }
  return {};
}
async function history(db: any, user: SessionUser, taskId: string | null, itemId: string | null, action: string, note = '', data: Row = {}) {
  await db`insert into marketing.work_history(task_id,item_id,action,note,actor_id,actor_name,data)
    values(${taskId}::uuid,${itemId}::uuid,${action},${note},${user.id}::uuid,${user.fullName},${db.json(json(data))})`;
}
async function notify(user: SessionUser, action: string, taskId: string, title: string, audience: string[], note = '', eventId: string = randomUUID()) {
  if (!audience.length) return;
  await createNotification({ systemCode: 'marketing', eventType: `workflow.${action}`, title, body: note,
    entityType: 'marketing_work_task', entityId: taskId, actionUrl: `/marketing?task=${encodeURIComponent(taskId)}`,
    actorId: user.id, actorName: user.fullName, audienceUserIds: [...new Set(audience)],
    severity: action === 'approved' ? 'success' : action === 'revision' ? 'warning' : 'info', dedupeKey: `marketing-workflow:${action}:${eventId}`,
  }).catch(error => console.error('Marketing workflow notification failed', error));
}
async function taskVisible(db: any, user: SessionUser, taskId: string) {
  const scopes = departmentScope(user);
  const gradeAccess = await canGradeWorkItem(db, user);
  const [row] = await db`select t.* from marketing.work_tasks t where t.id=${taskId}::uuid and t.is_deleted=false and t.task_no<>'MANUAL-KEYWORDS' and (
    ${(isManager(user) || gradeAccess)} or t.created_by=${user.id}::uuid or exists(
      select 1 from marketing.work_items i left join core.departments d on d.id=i.department_id
      where i.task_id=t.id and (i.assigned_to=${user.id}::uuid or d.code=any(${scopes}::text[]))
    ) or exists(select 1 from marketing.work_rejected_items r where r.task_id=t.id and r.assigned_to=${user.id}::uuid))`;
  if (!row) throw new Error(W.notFound);
  return row;
}
const INQUIRY_OPEN_MESSAGE = 'المطلوب قيد الاستفسار؛ بانتظار رد المراجع على استفسار المنفذ';
async function visibleItem(db: any, user: SessionUser, itemId: string, forEdit = false) {
  const scopes = departmentScope(user);
  const gradeAccess = await canGradeWorkItem(db, user);
  const [row] = await db`select i.*,t.name as task_name,t.task_no,t.created_by,t.status as task_status
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
    left join core.departments d on d.id=i.department_id where i.id=${itemId}::uuid and t.is_deleted=false and (
      ${(isManager(user) || gradeAccess)} or i.assigned_to=${user.id}::uuid or
      (${(hasPermission(user, 'marketing.task.edit') || hasPermission(user, 'marketing.task.review'))} and t.created_by=${user.id}::uuid) or d.code=any(${scopes}::text[]))`;
  if (!row) throw new Error(W.notFound);
  if (forEdit && row.status === 'inquiry') throw new Error(INQUIRY_OPEN_MESSAGE);
  if (forEdit && !['in_progress', 'editing', 'revision', 'submitted'].includes(row.status)) throw new Error(W.immutable);
  return row;
}
async function loadItems(db: any, taskId: string, onlyUser = ''): Promise<WorkItem[]> {
  const rows = await db`select i.*,i.due_on::text,coalesce(d.name,'') as department_name,coalesce(u.full_name,'') as assignee_name,
    coalesce((select h.data->>'explanation' from marketing.work_history h where h.item_id=i.id
      and h.action in ('created','edited') and h.data ? 'explanation'
      order by h.created_at desc,h.id desc limit 1),'') as explanation,
    case when i.delivery_mode='drive_link' and i.status='approved' and i.approved_at is not null and i.capture_submitted_at is not null then
      case when i.due_on is null then null when (i.capture_submitted_at at time zone 'Asia/Riyadh')::date <= i.due_on then 'on_time' else 'late' end
      when i.status='approved' and i.approved_at is not null and i.submitted_at is not null then
      case when exists(select 1 from marketing.work_item_deadline_exceptions de where de.item_id=i.id and de.status='approved') then 'exception_approved'
        when i.due_on is null then null when (i.submitted_at at time zone 'Asia/Riyadh')::date <= i.due_on then 'on_time' else 'late' end
      else null end as delivery_status,
    (select jsonb_build_object('id',de.id::text,'status',de.status,'request_note',de.request_note,
      'requested_at',de.requested_at,'decision_note',de.decision_note,'decided_at',de.decided_at,
      'decided_by_name',coalesce(du.full_name,''))
      from marketing.work_item_deadline_exceptions de left join core.users du on du.id=de.decided_by
      where de.item_id=i.id) as deadline_exception,
    coalesce((select jsonb_agg(jsonb_build_object('id',f.id::text,'name',f.original_name,'mime_type',f.mime_type,
      'file_size',f.file_size,'category',j.category,'format_id',j.format_id,'status',f.status,'order_index',j.order_index)
      order by j.order_index,j.created_at,j.id) from marketing.work_item_files j join marketing.files f on f.id=j.file_id
      where j.item_id=i.id and f.status='ready'),'[]'::jsonb) as files,
    coalesce((select jsonb_agg(jsonb_build_object('id',f.id::text,'name',f.original_name,'category',up.category))
      from marketing.work_uploads up join marketing.files f on f.id=up.file_id
      where up.item_id=i.id and up.cancelled_at is null and f.status='uploading'),'[]'::jsonb) as pending_uploads,
    coalesce((select jsonb_agg(jsonb_build_object('format_id',fr.format_id,'status',fr.status,
      'submitted_at',fr.submitted_at,'approved_at',fr.approved_at) order by fr.format_id)
      from marketing.work_format_reviews fr where fr.item_id=i.id),'[]'::jsonb) as format_reviews,
    (select jsonb_build_object('action',h.action,'note',coalesce(h.note,''),
      'actor_name',coalesce(h.actor_name,''),'created_at',h.created_at)
      from marketing.work_history h where h.item_id=i.id
        and h.action in ('revision','revision_declined','submitted','approved','rejected','format_approval_undone','product_approval_undone')
      order by h.created_at desc,h.id desc limit 1) as latest_review_event,
    (select jsonb_build_object('percentage',r.percentage::float8,'scores',r.scores,
      'created_at',r.created_at,'updated_at',r.updated_at,'reviewer_name',coalesce(ru.full_name,''))
      from marketing.work_item_ratings r left join core.users ru on ru.id=r.rated_by
      where r.item_id=i.id) as rating,
    coalesce((select jsonb_agg(jsonb_build_object(
      'id',n.id::text,'category_id',n.category_id::text,'category_name',coalesce(c.name,''),
      'note',n.note,'created_at',n.created_at,'updated_at',n.updated_at,
      'author_name',coalesce(nu.full_name,''),'responded_at',n.responded_at,
      'revision_number',n.revision_number,'executor_response',n.executor_response
    ) order by n.created_at desc,n.id desc)
      from marketing.work_item_review_notes n
      left join marketing.work_review_categories c on c.id=n.category_id
      left join core.users nu on nu.id=n.created_by
      where n.item_id=i.id and n.deleted_at is null),'[]'::jsonb) as review_notes,

    coalesce((select jsonb_agg(jsonb_build_object('id',q.id::text,'question',q.question,'asked_by_name',coalesce(qu.full_name,''),
      'asked_at',q.asked_at,'status_before',q.status_before,'answer',q.answer,'answered_by_name',coalesce(au.full_name,''),
      'answered_at',q.answered_at) order by q.asked_at,q.id)
      from marketing.work_item_inquiries q left join core.users qu on qu.id=q.asked_by left join core.users au on au.id=q.answered_by
      where q.item_id=i.id),'[]'::jsonb) as inquiries,

    coalesce((select jsonb_agg(jsonb_build_object('id',a.id::text,'name',a.name,'completed',coalesce(ap.completed,false),
      'admin_only',a.admin_only,'is_final_approval',a.is_final_approval) order by a.sort_order,a.created_at)
      from marketing.assignment_actions a left join marketing.work_action_progress ap on ap.action_id=a.id and ap.item_id=i.id
      where a.department_id=i.department_id and a.is_active=true),'[]'::jsonb) as actions
    from marketing.work_items i left join marketing.departments d on d.id=i.department_id
    left join core.users u on u.id=i.assigned_to
    where i.task_id=${taskId}::uuid and (${onlyUser}='' or i.assigned_to=nullif(${onlyUser},'')::uuid)
    order by i.sort_order,i.created_at,i.id`;
  return rows as WorkItem[];
}
async function recalculateTask(db: any, taskId: string) {
  await db`select id from marketing.work_tasks where id=${taskId}::uuid for update`;
  const items = await loadItems(db, taskId);
  const readiness = workReadiness(items);
  await db`update marketing.work_tasks set status=${readiness.complete ? 'completed' : items.length ? 'active' : 'empty'},
    completed_at=case when ${readiness.complete} then coalesce(completed_at,now()) else null end,
    updated_at=now(),version=version+1 where id=${taskId}::uuid`;
  return readiness;
}
/** Image count of each carousel idea, read from the idea bank (the ideas page shows it as «N صور»). Cached for a few minutes; a failed
 *  lookup simply leaves the item without a count (the page then falls back to the brief text). */
const IDEA_IMAGE_COUNTS = new Map<string, { count: number; at: number }>();
async function withCarouselCounts(sql: Sql, detail: any) {
  try {
    const items: any[] = detail?.task?.items || [];
    const images = items.filter(item => item.media_kind === 'image');
    if (!images.length) return detail;
    const identities = await strategyProductIdentities(sql, [String(detail.task.id)]);
    for (const item of images) {
      const code = identities.get(String(item.id))?.ideaCode;
      if (!code) continue;
      let hit = IDEA_IMAGE_COUNTS.get(code);
      if (!hit || Date.now() - hit.at > 10 * 60_000) {
        const result = await strategyRead('idea_detail', { code }) as { ok?: boolean; idea?: { imageCount?: number } };
        if (result?.ok === false) continue;
        hit = { count: Math.max(1, Math.min(10, Number(result?.idea?.imageCount) || 1)), at: Date.now() };
        IDEA_IMAGE_COUNTS.set(code, hit);
      }
      if (hit.count > 1) item.carousel_count = hit.count;
    }
  } catch { /* the count is an aid only */ }
  return detail;
}

async function taskSummary(db: any, user: SessionUser, taskId: string) {
  const task = await taskVisible(db, user, taskId);
  const all = await loadItems(db, taskId);
  const gradeAccess = await canGradeWorkItem(db,user);
  const canSeeAll = isManager(user) || gradeAccess || (task.created_by === user.id && (hasPermission(user, 'marketing.task.edit') || hasPermission(user, 'marketing.task.review')));
  const scopes = departmentScope(user);
  const permittedDepartments = scopes.length ? await db`select id::text from core.departments where code=any(${scopes}::text[]) and system_code='marketing'` : [];
  const departmentIds = new Set(permittedDepartments.map((d: any) => d.id));
  // An executor sees their own requirements plus the photography of the same ideas, not the whole task's shooting.
  const identities = !canSeeAll && all.some(i => i.assigned_to === user.id)
    && all.some(i => i.assigned_to !== user.id && i.delivery_mode === 'drive_link')
    ? await strategyProductIdentities(db, [taskId]) : new Map<string, { ideaCode: string }>();
  const linkedCapture = linkedCaptureItemIds(all, user.id, id => identities.get(id)?.ideaCode || '');
  const items = canSeeAll ? all : all.filter(i => i.assigned_to === user.id || departmentIds.has(i.department_id) ||
    linkedCapture.has(i.id));
  // Legacy rejections from earlier versions have a separate rating archive.
  // New rejections remain in work_items and count in task readiness.
  let rejectedItems: any[] = [];
  try { rejectedItems = await db`select r.item_id::text as id,r.assigned_to::text,
    coalesce(u.full_name,'') as assignee_name,r.idea_name,r.media_kind,
    'rejected'::text as status,r.rejected_at,r.rejection_note,r.revision_notes,
    case when r.percentage is not null then jsonb_build_object(
      'percentage',r.percentage::float8,'scores',r.scores,
      'created_at',r.rated_at,'updated_at',r.rated_at,
      'reviewer_name',coalesce(rv.full_name,'')) else null end as rating
    from marketing.work_rejected_items r
    left join core.users u on u.id=r.assigned_to
    left join core.users rv on rv.id=r.rated_by
    where r.task_id=${taskId}::uuid and (${canSeeAll} or r.assigned_to=${user.id}::uuid)
    order by r.rejected_at desc,r.item_id`;
  } catch (error) {
    // Keep existing task details usable if the new grading archive migration
    // has not yet been applied. New rejection/rating requires that migration.
    if (String((error as {code?:string})?.code || '') !== '42P01') throw error;
  }
  const readiness = workReadiness(items);
  const dates = items.map(i => workDate(i.due_on)).sort();
  const [type] = await db`select name from marketing.campaign_types where id=${task.type_id}::uuid`;
  const canReviewFormats = hasPermission(user, 'marketing.task.review');
  const [dimensionSchema] = canReviewFormats
    ? await db`select to_regclass('marketing.production_dimensions') is not null as ready`
    : [{ ready: false }];
  const formatOptions: WorkFormat[] = canReviewFormats
    ? dimensionSchema?.ready
      ? await db`select id::text,''::text as platform_id,''::text as platform_name,''::text as platform_code,
          case when width is null or height is null then concat(case media_type when 'video' then 'فيديو' when 'image' then 'صورة' else '' end,' ',aspect_ratio)
            else concat(width,' × ',height) end as name,width,height
          from marketing.production_dimensions where is_active=true order by media_type nulls first,width nulls last,height nulls last,id`
      : await db`select distinct on(pt.width,pt.height) pt.id::text,''::text as platform_id,
          ''::text as platform_name,''::text as platform_code,concat(pt.width,' × ',pt.height) as name,pt.width,pt.height
          from marketing.platform_post_types pt join marketing.platforms p on p.id=pt.platform_id
          where pt.is_active=true and p.is_active=true and pt.width>0 and pt.height>0
          order by pt.width,pt.height,pt.id`
    : [];
  const itemIds = items.map(i => i.id);
  const events = await db`select id,action,note,actor_name,created_at,item_id,data from marketing.work_history
    where task_id=${taskId}::uuid and (${canSeeAll} or item_id=any(${itemIds}::uuid[])) order by created_at desc,id desc limit 150`;
  return { ok: true, task: { ...task, type_name: type?.name || '', items, product_count: readiness.total,
    approved_count: readiness.approved, readiness: readiness.percent, due_from: dates[0] || null, due_to: dates.at(-1) || null }, rejectedItems,
    events, formatOptions, capabilities: workflowCapabilities(user), canRate: gradeAccess };
}
async function taskList(sql: Sql, user: SessionUser, activeOnly = false) {
  const scopes = departmentScope(user);
  const rows = await sql<any[]>`select t.*,ct.name as type_name,
    count(i.id)::int as product_count,
    -- Keep the IDs from the permission-scoped join. The next query loads
    -- only these requirements, so its readiness uses the same exact shared
    -- final-file coverage rules as the detail view, without N+1 queries.
    coalesce(array_agg(i.id::text) filter(where i.id is not null),'{}'::text[]) as visible_item_ids,
    -- Search only the same permission-scoped requirements as the dashboard.
    coalesce(array_agg(distinct assignee.full_name) filter(where assignee.full_name is not null),'{}'::text[]) as assignee_names,
    coalesce(array_agg(distinct i.idea_name) filter(where nullif(btrim(i.idea_name),'') is not null),'{}'::text[]) as search_ideas,
    coalesce(array_agg(distinct left(i.idea,3000)) filter(where nullif(btrim(i.idea),'') is not null),'{}'::text[]) as search_briefs,
    coalesce(array_agg(distinct i.due_on::text) filter(where i.due_on is not null),'{}'::text[]) as due_dates,
    -- Show delivery badges only after final approval. Classify punctuality by
    -- the executor's original submission date in Riyadh, not admin review time.
    count(i.id) filter(where i.delivery_mode='files' and i.status='approved' and i.approved_at is not null and i.submitted_at is not null
      and ((i.submitted_at at time zone 'Asia/Riyadh')::date <= i.due_on or exists(select 1 from marketing.work_item_deadline_exceptions de where de.item_id=i.id and de.status='approved')))::int as submitted_on_time_count,
    count(i.id) filter(where i.delivery_mode='files' and i.status='approved' and i.approved_at is not null and i.submitted_at is not null
      and (i.submitted_at at time zone 'Asia/Riyadh')::date > i.due_on
      and not exists(select 1 from marketing.work_item_deadline_exceptions de where de.item_id=i.id and de.status='approved'))::int as submitted_late_count,
    -- Photography counts only after the reviewer approves the Drive link, like every other executor.
    count(i.id) filter(where i.delivery_mode='drive_link' and i.status='approved' and i.approved_at is not null and i.capture_submitted_at is not null
      and (i.capture_submitted_at at time zone 'Asia/Riyadh')::date <= i.due_on)::int as capture_on_time_count,
    count(i.id) filter(where i.delivery_mode='drive_link' and i.status='approved' and i.approved_at is not null and i.capture_submitted_at is not null
      and (i.capture_submitted_at at time zone 'Asia/Riyadh')::date > i.due_on)::int as capture_late_count,
    min(i.due_on)::text as due_from,max(i.due_on)::text as due_to
    from marketing.work_tasks t join marketing.campaign_types ct on ct.id=t.type_id
    left join marketing.work_items i on i.task_id=t.id and (
      ${isManager(user)} or (t.created_by=${user.id}::uuid and ${(hasPermission(user, 'marketing.task.edit') || hasPermission(user, 'marketing.task.review'))})
      or i.assigned_to=${user.id}::uuid or exists(
        select 1 from core.departments visible_department where visible_department.id=i.department_id
        and visible_department.code=any(${scopes}::text[])))
    left join core.users assignee on assignee.id=i.assigned_to
    where t.is_deleted=false and t.task_no<>'MANUAL-KEYWORDS' and (${!activeOnly} or t.status='active') and (
      ${isManager(user)} or (t.created_by=${user.id}::uuid and ${(hasPermission(user, 'marketing.task.edit') || hasPermission(user, 'marketing.task.review'))})
      or exists(select 1 from marketing.work_items own
        left join core.departments d on d.id=own.department_id where own.task_id=t.id and
          (own.assigned_to=${user.id}::uuid or d.code=any(${scopes}::text[])))
      or exists(select 1 from marketing.work_rejected_items r where r.task_id=t.id and r.assigned_to=${user.id}::uuid))
    group by t.id,ct.name order by t.created_at desc,t.task_number desc`;
  const visibleItemIds = rows.flatMap(row => Array.isArray(row.visible_item_ids) ? row.visible_item_ids : []);
  const itemsByTask = new Map<string, WorkItem[]>();
  if (visibleItemIds.length) {
    // Use the very same item status, configured formats and ready final
    // attachments as workItemReadiness. Scoped IDs came from the query above.
    const readyItems = await sql<any[]>`select i.task_id::text as task_id,i.status,i.media_kind,i.delivery_mode,i.capture_url,i.formats,
      coalesce((select jsonb_agg(jsonb_build_object('name',f.original_name,'mime_type',f.mime_type,
        'category',j.category,'format_id',j.format_id,'status',f.status))
        from marketing.work_item_files j join marketing.files f on f.id=j.file_id
        where j.item_id=i.id and j.category='final' and f.status='ready'),'[]'::jsonb) as files
      from marketing.work_items i where i.id=any(${visibleItemIds}::uuid[])`;
    for (const item of readyItems) {
      const taskId = String(item.task_id);
      const grouped = itemsByTask.get(taskId) || [];
      grouped.push(item as WorkItem);
      itemsByTask.set(taskId, grouped);
    }
  }
  return rows.map(row => {
    const { visible_item_ids: _scopedItemIds, ...task } = row;
    const readiness = workReadiness(itemsByTask.get(String(row.id)) || []);
    return { ...task, product_count: readiness.total, approved_count: readiness.approved, readiness: readiness.percent };
  });
}
async function reserveTask(sql: Sql, body: Row, user: SessionUser) {
  requirePermission(user, 'marketing.task.create');
  const key = id(body.requestKey);
  const [row] = await sql<any[]>`insert into marketing.work_reservations(created_by,request_key)
    values(${user.id}::uuid,${key}::uuid) on conflict(created_by,request_key) do update set request_key=excluded.request_key
    returning id::text,task_number::text,created_at,used_at`;
  return { ok: true, reservation: { ...row, task_no: `TSK-${String(row.task_number).padStart(6, '0')}` } };
}
async function validateAssignee(db: any, departmentId: string, userId: string) {
  const [row] = await db`select u.id from core.users u join core.user_system_departments usd on usd.user_id=u.id
    join core.user_systems us on us.user_id=u.id and us.system_code='marketing' and us.is_enabled=true
    join marketing.departments d on d.id=usd.department_id and d.is_active=true
    join core.departments cd on cd.id=d.id and cd.system_code='marketing' and cd.is_active=true
    where usd.system_code='marketing' and d.id=${departmentId}::uuid and u.id=${userId}::uuid and u.is_active=true
      and coalesce(u.is_archived,false)=false and coalesce(u.disabled_reason,'') not like 'ACCOUNT_DELETED:%'`;
  if (!row) throw new Error(`${W.assignee}: ${W.invalid}`);
}
async function validateFormats(db: any, kind: 'image' | 'video', ids: string[]): Promise<WorkFormat[]> {
  if (!ids.length || ids.length > 150) throw new Error(W.selectFormats);
  const uniqueIds = [...new Set(ids.map(id))];
  const rows = await db`select pt.id::text,pt.platform_id::text,pt.name,pt.width,pt.height,p.name as platform_name,p.code as platform_code
    from marketing.platform_post_types pt join marketing.platforms p on p.id=pt.platform_id and p.is_active=true
    where pt.id=any(${uniqueIds}::uuid[]) and pt.is_active=true order by p.name,pt.name,pt.id`;
  if (rows.length !== uniqueIds.length || rows.some((r: WorkFormat) => !supportsWorkMedia(kind, r.name))) throw new Error(W.selectFormats);
  return rows as WorkFormat[];
}
/** Canonical creative output dimensions; legacy platform IDs are accepted only
 * as inputs and translated to a single dimension. Publishing still validates
 * platform post type IDs with validateFormats above. */
async function validateProductionFormats(db: any, _kind: 'image' | 'video', ids: string[]): Promise<WorkFormat[]> {
  if (!ids.length || ids.length > 150) throw new Error(W.selectFormats);
  const uniqueIds = [...new Set(ids.map(id))];
  const [sizes,legacy] = await Promise.all([
    db`select id::text,width,height,media_type,aspect_ratio from marketing.production_dimensions
      where id=any(${uniqueIds}::uuid[]) and is_active=true`,
    // Accept historical platform format IDs from strategy/older clients, but
    // resolve every output to the same unique platform-independent dimension.
    db`select pt.id::text,d.id::text as dimension_id,d.width,d.height
      from marketing.platform_post_types pt join marketing.platforms p on p.id=pt.platform_id
      join marketing.production_dimensions d on d.width=pt.width and d.height=pt.height and d.is_active=true and d.media_type is null
      where pt.id=any(${uniqueIds}::uuid[]) and pt.is_active=true and p.is_active=true`,
  ]);
  const byId = new Map<string,any>();
  for(const row of sizes)byId.set(row.id,row);
  for(const row of legacy)byId.set(row.id,{id:row.dimension_id,width:row.width,height:row.height});
  if(uniqueIds.some(value=>!byId.has(value)))throw new Error(W.selectFormats);
  const uniqueDimensions = new Map<string,WorkFormat>();
  for(const requestedId of uniqueIds){
    const size=byId.get(requestedId);
    // A size profile with a declared type must match the requirement's media kind.
    if(size.media_type && size.media_type!==_kind)throw new Error(W.selectFormats);
    // Legacy rows (no type) keep the old width×height de-duplication; typed profiles are keyed by id.
    const key=size.media_type||size.width==null?`id:${size.id}`:`${size.width}x${size.height}`;
    const label=size.width!=null&&size.height!=null?`${size.width} × ${size.height}`:`${size.media_type==='video'?'فيديو':'صورة'} ${size.aspect_ratio||''}`.trim();
    if(!uniqueDimensions.has(key))uniqueDimensions.set(key,{
      id:size.id,name:label,width:size.width??null,height:size.height??null,
      platform_id:'',platform_name:'',platform_code:'',
    });
  }
  if(!uniqueDimensions.size)throw new Error(W.selectFormats);
  return [...uniqueDimensions.values()];
}
async function createTask(sql: Sql, body: Row, user: SessionUser, strategyMarker?: { planId: string; ideaCodes: string[]; requestKey: string; clientKeys: string[]; itemIdeaCodes: string[] }) {
  requirePermission(user, 'marketing.task.create');
  const reservationId = id(body.reservationId), typeId = id(body.typeId), name = text(body.name, 250);
  const incoming = list(body.items);
  if (!name || !incoming.length || incoming.length > 100) throw new Error(W.requiredFields);
  const audiences: string[] = [];
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const [reservation] = await tx<any[]>`select * from marketing.work_reservations where id=${reservationId}::uuid and created_by=${user.id}::uuid for update`;
    if (!reservation) throw new Error(W.notFound);
    if (reservation.used_at) return { ok: true, id: reservationId, message: W.saved, existed: true };
    const [type] = await tx<any[]>`select id from marketing.campaign_types where id=${typeId}::uuid and is_active=true`;
    if (!type) throw new Error(W.invalid);
    const taskNo = `TSK-${String(reservation.task_number).padStart(6, '0')}`;
    await tx`insert into marketing.work_tasks(id,task_number,task_no,name,type_id,created_by,created_at)
      values(${reservationId}::uuid,${reservation.task_number},${taskNo},${name},${typeId}::uuid,${user.id}::uuid,${reservation.created_at})`;
    const clientKeys = new Set<string>();
    for (let index = 0; index < incoming.length; index++) {
      const input = incoming[index], clientKey = id(input.clientKey), departmentId = id(input.departmentId), assigneeId = id(input.assigneeId);
      if (clientKeys.has(clientKey)) throw new Error(W.invalid);
      clientKeys.add(clientKey);
      const kind = input.mediaKind === 'image' || input.mediaKind === 'video' ? input.mediaKind : null;
      const deliveryMode = strategyMarker && input.deliveryMode === 'drive_link' ? 'drive_link' : 'files';
      const idea = text(input.idea, 20000), dueOn = text(input.dueOn, 10), fileIds = [...new Set(list(input.ideaFileIds).map(id))];
      // The strategy bridge may send NO delivery date for a photography
      // (drive_link) assignment: that date is optional for the photographer.
      // Every file-delivery assignment still requires a valid date.
      const undated = deliveryMode === 'drive_link' && dueOn === '';
      if (!kind || (!isWorkDate(dueOn) && !undated) || (!idea && !fileIds.length)) throw new Error(W.requiredFields);
      await validateAssignee(tx, departmentId, assigneeId);
      const formats = await validateProductionFormats(tx, kind, list(input.formatIds));
      const [item] = await tx<any[]>`insert into marketing.work_items(task_id,client_key,department_id,assigned_to,media_kind,idea_name,idea,formats,due_on,sort_order,delivery_mode,creative_treatment)
        values(${reservationId}::uuid,${clientKey}::uuid,${departmentId}::uuid,${assigneeId}::uuid,${kind},
          ${text(input.ideaName, 250) || idea.split('\n')[0].slice(0, 120) || `${name} - ${index + 1}`},${idea},${tx.json(json(formats))},${undated ? null : dueOn}::date,${index},
          ${deliveryMode},${strategyMarker ? text(input.creativeTreatment, 20000) : ''}) returning id::text`;
      if (fileIds.length) {
        const files = await tx<any[]>`select f.id::text from marketing.files f join marketing.work_uploads up on up.file_id=f.id
          where f.id=any(${fileIds}::uuid[]) and up.reservation_id=${reservationId}::uuid and up.created_by=${user.id}::uuid
          and up.category='idea' and up.cancelled_at is null and f.status='ready'`;
        if (files.length !== fileIds.length) throw new Error(W.invalid);
        for (const fileId of fileIds) await tx`insert into marketing.work_item_files(item_id,file_id,category) values(${item.id}::uuid,${fileId}::uuid,'idea')`;
      }
      audiences.push(assigneeId);
      await history(tx, user, reservationId, item.id, 'created', '', { assigneeId, kind, dueOn, deliveryMode, explanation: text(input.explanation, 20000) });
    }
    // Strategy assignments have an audit marker in the SAME transaction as
    // all work items and reservation consumption. A retry cannot convert a
    // pre-existing ordinary task to a strategy-origin task.
    if (strategyMarker) await history(tx, user, reservationId, null, 'strategy_assigned', '', {
      source: 'mzj-content-strategy', ...strategyMarker,
    });
    await tx`update marketing.work_reservations set used_at=now() where id=${reservationId}::uuid`;
    return { ok: true, id: reservationId, taskNo, message: W.saved, existed: false };
  });
  if (!result.existed) await notify(user, 'created', reservationId, `${W.task}: ${name}`, audiences, W.execution, reservationId);
  return result;
}
/** Strict contract shared by the strategy input validator and Marketing work-task creation. */
export type StrategyWorkflowTaskInput = {
  requestKey: string;
  typeId: string;
  name: string;
  source: { planId: string; ideaCodes: string[] };
  items: Array<{
    clientKey: string;
    ideaCode?: string;
    deliveryMode?: 'files' | 'drive_link';
    creativeTreatment?: string;
    departmentId: string;
    assigneeId: string;
    mediaKind: 'image' | 'video';
    ideaName: string;
    idea: string;
    explanation: string;
    dueOn: string;
    formatIds: string[];
  }>;
};

/** The only Marketing mutation exposed by the independent strategy bridge. */
/** The nine-idea size mix (3 vertical videos, 1 horizontal video, 4 vertical images, 1 square image)
 * is checked BEFORE a reservation or task exists. Only typed approved profiles take part, so tasks
 * and ideas created earlier with legacy sizes are never reinterpreted. */
async function assertStrategySizeMix(sql: Sql, input: StrategyWorkflowTaskInput) {
  const ids = [...new Set(input.items.flatMap(item => item.formatIds))];
  const rows = ids.length ? await sql<any[]>`select id::text,media_type,aspect_ratio from marketing.production_dimensions where id=any(${ids}::uuid[])` : [];
  const perIdea = new Map<string, { kind: 'image' | 'video'; formatIds: string[] }>();
  input.items.forEach((item, index) => perIdea.set(String(item.ideaCode || index), { kind: item.mediaKind, formatIds: item.formatIds }));
  const problems = sizeMixProblems([...perIdea.values()].map(entry => sizeMixSlot(entry.kind, entry.formatIds, rows)));
  if (problems.length) throw new Error('Invalid size mix: ' + problems.join('، '));
}

export async function createStrategyWorkflowTask(sql: Sql, input: StrategyWorkflowTaskInput, user: SessionUser) {
  await assertStrategySizeMix(sql, input);
  const reservation = await reserveTask(sql, { requestKey: input.requestKey }, user);
  const marker = { planId: input.source.planId, ideaCodes: input.source.ideaCodes,
    requestKey: input.requestKey, clientKeys: input.items.map(item => item.clientKey),
    itemIdeaCodes: input.items.map(item => String(item.ideaCode || '')) };
  const result = await createTask(sql, {
    reservationId: reservation.reservation.id, typeId: input.typeId, name: input.name, items: input.items,
  }, user, marker);
  // The reservation may already have been used by an ordinary Marketing task
  // or a different strategy request. Never adopt it as this integration's task.
  const [record] = await sql<any[]>`select data from marketing.work_history
    where task_id=${result.id}::uuid and action='strategy_assigned' order by id desc limit 1`;
  const audited = record?.data || {};
  if (audited.source !== 'mzj-content-strategy' || audited.requestKey !== marker.requestKey ||
      audited.planId !== marker.planId || JSON.stringify(audited.ideaCodes) !== JSON.stringify(marker.ideaCodes) ||
      JSON.stringify(audited.clientKeys) !== JSON.stringify(marker.clientKeys) ||
      (Array.isArray(audited.itemIdeaCodes) && JSON.stringify(audited.itemIdeaCodes) !== JSON.stringify(marker.itemIdeaCodes))) {
    throw new Error('Assignment idempotency conflict');
  }
  const items = await sql<any[]>`select id::text,client_key::text,assigned_to::text,media_kind,delivery_mode,idea_name,
    due_on::text,status,version from marketing.work_items
    where task_id=${result.id}::uuid order by sort_order`;
  return { ok: true, id: result.id, taskNo: ('taskNo' in result ? result.taskNo : '') || reservation.reservation.task_no,
    existed: Boolean(result.existed), items };
}

async function saveItem(sql: Sql, body: Row, user: SessionUser) {
  const itemId = id(body.itemId);
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    // Descriptive brief edits must not depend on whether the executor has
    // submitted or the reviewer has already approved the files. Keep the
    // approval/revision status, dates and file approvals untouched, and retain
    // the normal immutability of rejected historical work.
    const current = await visibleItem(tx, user, itemId);
    await tx`select id from marketing.work_tasks where id=${current.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (!locked || locked.version !== Number(body.version)) throw new Error(W.conflict);
    if (!['in_progress', 'editing', 'revision', 'submitted', 'approved', 'inquiry'].includes(locked.status)) throw new Error(W.immutable);
    const managerEdit = hasPermission(user, 'marketing.task.edit') &&
      (isManager(user) || current.created_by === user.id || departmentScope(user).length > 0);
    const executorEdit = current.assigned_to === user.id && ['in_progress', 'editing', 'submitted'].includes(locked.status);
    if (!managerEdit && !executorEdit) throw new Error(W.denied);
    // While a question is open only an authorized task editor may correct the brief (to answer it).
    const briefOnly = locked.status === 'approved' || locked.status === 'revision' || locked.status === 'inquiry';
    // Approved/revision work may have its *brief* corrected by an authorized
    // task editor, not its deadline, assignment, media or approval state.
    if (briefOnly && (!managerEdit || body.dueOn !== undefined || body.assigneeId !== undefined || body.departmentId !== undefined))
      throw new Error(W.immutable);
    const idea = text(body.idea ?? locked.idea, 20000), ideaName = text(body.ideaName ?? locked.idea_name, 250);
    const explanation = body.explanation === undefined ? undefined : text(body.explanation, 20000);
    if (briefOnly && ideaName !== locked.idea_name) throw new Error(W.immutable);
    let due: string | null = workDate(locked.due_on) || null;
    let assignedTo = locked.assigned_to, departmentId = locked.department_id;
    if (managerEdit && body.dueOn !== undefined) {
      // A date cleared by an approved plan is preserved on unrelated text
      // edits. Only plan approval can clear an existing non-null due date.
      if (body.dueOn === '' && !due) { /* already cleared */ }
      else { if (!isWorkDate(body.dueOn)) throw new Error(W.dateInvalid); due = body.dueOn; }
    }
    if (managerEdit && body.assigneeId !== undefined) {
      assignedTo = id(body.assigneeId); departmentId = id(body.departmentId); await validateAssignee(tx, departmentId, assignedTo);
    }
    // Description is stored in the existing work_history JSON (no DB
    // migration). One transaction updates the idea and saves explanation.
    const [row] = await tx<any[]>`update marketing.work_items set idea=${idea},idea_name=${ideaName || idea.split('\n')[0].slice(0, 120)},
      due_on=${due}::date,assigned_to=${assignedTo}::uuid,department_id=${departmentId}::uuid,version=version+1,updated_at=now()
      where id=${itemId}::uuid returning version`;
    await history(tx, user, current.task_id, itemId, 'edited', '', { dueOn: due, assigneeId: assignedTo,
      ...(explanation === undefined ? {} : { explanation }) });
    await recalculateTask(tx, current.task_id);
    return { ok: true, version: row.version, idea, explanation, message: W.saved };
  });
}
/** Append configured media sizes to one existing assignment, preserving all
 * earlier files and per-format approvals. An approved assignment becomes
 * active again until its new sizes have been delivered and approved. */
async function addItemFormats(sql: Sql, body: Row, user: SessionUser) {
  requirePermission(user, 'marketing.task.review');
  const itemId = id(body.itemId);
  const requestedIds = list(body.formatIds).map(value => id(value));
  if (!requestedIds.length || requestedIds.length > 150 || new Set(requestedIds).size !== requestedIds.length) throw new Error(W.selectFormats);
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const visible = await visibleItem(tx, user, itemId);
    await tx`select id from marketing.work_tasks where id=${visible.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (!locked || locked.version !== Number(body.version)) throw new Error(W.conflict);
    if (locked.status === 'rejected') throw new Error(W.immutable);
    const original: WorkFormat[] = Array.isArray(locked.formats) ? locked.formats : [];
    const existing = new Set(original.map(format => format.id));
    if (requestedIds.some(value => existing.has(value)) || original.length + requestedIds.length > 150) throw new Error(W.selectFormats);
    // Same active catalog and image/video checks as task creation. An invalid
    // video size on an image requirement (or vice versa) never gets persisted.
    const added = await validateProductionFormats(tx, locked.media_kind, requestedIds);
    // A legacy task may already contain a platform-specific format with the
    // same pixel dimensions. Never add the canonical size a second time.
    const dimensionKey = (format: WorkFormat) => format.width && format.height
      ? `${format.width}x${format.height}` : format.id;
    const existingDimensions = new Set(original.map(dimensionKey));
    if (added.some(format => existingDimensions.has(dimensionKey(format)))) throw new Error(W.selectFormats);
    const wasApproved = locked.status === 'approved';
    const [updated] = await tx<any[]>`update marketing.work_items
      set formats=${tx.json(json([...original, ...added]))},
        status=case when ${wasApproved} then 'in_progress' else status end,
        approved_at=case when ${wasApproved} then null else approved_at end,
        approved_by=case when ${wasApproved} then null else approved_by end,
        version=version+1,updated_at=now()
      where id=${itemId}::uuid returning version`;
    if (wasApproved) {
      await tx`update marketing.work_action_progress ap
        set completed=false,completed_by=null,updated_at=now()
        from marketing.assignment_actions a
        where ap.item_id=${itemId}::uuid and ap.action_id=a.id and a.is_final_approval=true`;
    }
    const names = added.map(format => format.width && format.height ? `${format.width} × ${format.height}` : format.name);
    await history(tx, user, visible.task_id, itemId, 'formats_added', names.join(', '), {
      formatIds: added.map(format => format.id), formats: names,
    });
    await recalculateTask(tx, visible.task_id);
    return { ok: true, taskId: String(visible.task_id), assigneeId: String(locked.assigned_to),
      version: updated.version, added: added.length, message: W.saved };
  });
  await notify(user, 'formats_added', result.taskId, W.addFormats, [result.assigneeId], W.finalFiles);
  return result;
}
/** Remove one configured format without deleting any physical media or
 * rewriting historical approvals. All other formats remain mandatory. */
async function removeItemFormat(sql: Sql, body: Row, user: SessionUser) {
  if (!canManageItemFormats(user)) throw new Error('حذف المقاس متاح للأدمن أو مدير النظام فقط');
  const itemId = id(body.itemId), formatId = id(body.formatId);
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const visible = await visibleItem(tx, user, itemId);
    await tx`select id from marketing.work_tasks where id=${visible.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (!locked || Number(locked.version) !== Number(body.version)) throw new Error(W.conflict);
    if (locked.status === 'rejected') throw new Error(W.immutable);
    if (locked.status === 'approved') throw new Error('تراجع عن اعتماد المنتج أولًا قبل حذف المقاس');
    const original: WorkFormat[] = Array.isArray(locked.formats) ? locked.formats : [];
    const removed = original.find(format => format.id === formatId);
    if (!removed) throw new Error(W.selectFormats);
    if (original.length <= 1) throw new Error('لا يمكن حذف آخر مقاس؛ يجب أن يبقى مقاس واحد على الأقل');
    const [review] = await tx<any[]>`select status from marketing.work_format_reviews
      where item_id=${itemId}::uuid and format_id=${formatId} for update`;
    if (review?.status === 'approved') throw new Error('تراجع عن اعتماد المقاس أولًا قبل حذفه');
    if (review?.status === 'submitted') throw new Error('المقاس قيد المراجعة؛ أعده للتعديل أولًا قبل حذفه');
    const [pending] = await tx<any[]>`select 1 from marketing.work_uploads
      where item_id=${itemId}::uuid and cancelled_at is null and committed_at is null
        and format_ids @> ${tx.json([formatId])}::jsonb limit 1`;
    if (pending) throw new Error('انتظر اكتمال رفع الملفات أو ألغِ الرفع قبل حذف المقاس');
    const files = await tx<any[]>`select j.file_id::text as id,f.original_name as name
      from marketing.work_item_files j join marketing.files f on f.id=j.file_id
      where j.item_id=${itemId}::uuid and j.format_id=${formatId}`;
    // Detach links from this requirement only. Physical files, immutable
    // review notes and history are preserved for auditing.
    await tx`delete from marketing.work_item_files where item_id=${itemId}::uuid and format_id=${formatId}`;
    await tx`delete from marketing.work_format_reviews where item_id=${itemId}::uuid and format_id=${formatId}`;
    const remaining = original.filter(format => format.id !== formatId);
    const reviews = await tx<any[]>`select format_id,status from marketing.work_format_reviews where item_id=${itemId}::uuid`;
    const statuses = new Map<string,string>(reviews.map(row => [row.format_id, row.status]));
    const allApproved = remaining.every(format => statuses.get(format.id) === 'approved');
    const hasRevision = reviews.some(row => row.status === 'revision');
    const hasSubmitted = reviews.some(row => row.status === 'submitted');
    const nextStatus = allApproved ? 'approved' : hasRevision
      ? locked.status === 'editing' ? 'editing' : 'revision'
      : hasSubmitted ? 'submitted' : 'in_progress';
    const [updated] = await tx<any[]>`update marketing.work_items
      set formats=${tx.json(json(remaining))},status=${nextStatus},
        approved_at=case when ${allApproved} then coalesce(approved_at,now()) else null end,
        approved_by=case when ${allApproved} then ${user.id}::uuid else null end,
        submitted_at=case when ${allApproved} then coalesce(submitted_at,
          (select max(coalesce(up.committed_at,j.created_at)) from marketing.work_item_files j
            left join marketing.work_uploads up on up.file_id=j.file_id and up.item_id=j.item_id
            where j.item_id=${itemId}::uuid and j.category='final'
              and j.format_id=any(${remaining.map(format => format.id)}::text[]))) else submitted_at end,
        version=version+1,updated_at=now()
      where id=${itemId}::uuid returning version`;
    if (allApproved) {
      await tx`insert into marketing.work_action_progress(item_id,action_id,completed,completed_by)
        select ${itemId}::uuid,id,true,${user.id}::uuid from marketing.assignment_actions
        where department_id=${locked.department_id}::uuid and is_active=true and is_final_approval=true
        on conflict(item_id,action_id) do update set completed=true,completed_by=excluded.completed_by,updated_at=now()`;
    }
    await history(tx,user,visible.task_id,itemId,'format_removed',`${removed.platform_name} - ${removed.name}`,
      { formatId, format: removed, detachedFiles: files, remainingFormatIds: remaining.map(format => format.id) });
    await recalculateTask(tx,visible.task_id);
    return { ok: true, taskId: String(visible.task_id), assigneeId: String(locked.assigned_to),
      version: updated.version, message: 'تم حذف المقاس من المطلوب وتحديث الجاهزية' };
  });
  await notify(user,'format_removed',result.taskId,'تم حذف مقاس من المطلوب',[result.assigneeId]);
  return result;
}
/** Submit one set of ready formats within the same transaction as the upload
 * commit. Used by both the explicit fallback and automatic final-file path. */
async function markItemFormatsSubmitted(tx: any, user: SessionUser, itemId: string, taskId: string,
  formats: WorkFormat[]) {
  for (const format of formats) {
    await tx`insert into marketing.work_format_reviews(item_id,format_id,status,submitted_at,updated_at)
      values(${itemId}::uuid,${format.id},'submitted',now(),now())
      on conflict(item_id,format_id) do update set status='submitted',submitted_at=now(),approved_at=null,approved_by=null,updated_at=now()`;
  }
  await tx`update marketing.work_items set status='submitted',submitted_at=now(),version=version+1,updated_at=now()
    where id=${itemId}::uuid`;
  await history(tx, user, taskId, itemId, 'submitted');
  await recalculateTask(tx, taskId);
}

/** Called only after the last selected file has been committed.  Never send
 * incomplete, uploading, approved, or revision-requested sizes to review. */
async function submitCompletedUpload(tx: any, user: SessionUser, itemId: string, current: any) {
  if (!['in_progress','editing','revision','submitted'].includes(current.status) || current.assigned_to !== user.id) return null;
  const [pending] = await tx`select count(*)::int as count from marketing.work_uploads up
    join marketing.files f on f.id=up.file_id where up.item_id=${itemId}::uuid
      and up.cancelled_at is null and f.status='uploading'`;
  if (Number(pending?.count || 0) > 0) return null;
  const items = await loadItems(tx, current.task_id);
  const item = items.find(row => row.id === itemId);
  if (!item) return null;
  const formats = workFormatsReadyForReview(item, true);
  if (!formats.length) return null;
  await markItemFormatsSubmitted(tx, user, itemId, current.task_id, formats);
  return { taskId: String(current.task_id), owner: String(current.created_by), title: String(current.task_name) };
}

async function notifyItemSubmission(sql: Sql, user: SessionUser, itemId: string,
  result: { taskId: string; owner: string; title: string }) {
  // Keep the same reviewer scope, explicit permissions, and notification as
  // the existing manual submission; do not notify unrelated employees.
  const candidates = await sql<any[]>`select u.id::text from core.users u join core.user_systems us on us.user_id=u.id
    where us.system_code='marketing' and us.is_enabled=true and u.is_active=true and coalesce(u.is_archived,false)=false`;
  const reviewers: string[] = [];
  for (const candidate of candidates) {
    const reviewer = await loadUserProfile(candidate.id);
    if (!reviewer || !hasPermission(reviewer, 'marketing.task.review')) continue;
    try { await visibleItem(sql, reviewer, itemId); reviewers.push(candidate.id); } catch { /* Outside this reviewer's scope. */ }
  }
  await notify(user, 'submitted', result.taskId, `${W.submitted}: ${result.title}`, [...reviewers, result.owner]);
}

async function submitItem(sql: Sql, body: Row, user: SessionUser) {
  requirePermission(user, 'marketing.task.final_file.upload');
  const itemId = id(body.itemId);
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const current = await visibleItem(tx, user, itemId, true);
    if (current.assigned_to !== user.id) throw new Error(W.denied);
    await tx`select id from marketing.work_tasks where id=${current.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (locked.version !== Number(body.version)) throw new Error(W.conflict);
    if (!['in_progress','editing','revision','submitted'].includes(locked.status)) throw new Error(W.immutable);
    const items = await loadItems(tx, current.task_id), item = items.find(row => row.id === itemId);
    if (!item) throw new Error(W.notFound);
    const revision = new Set((item.format_reviews || []).filter(r => r.status === 'revision').map(r => r.format_id));
    if (['editing','revision'].includes(locked.status) && revision.size > 0)
      throw new Error('ارفع الملفات الجديدة لكل المقاسات المطلوبة تعديلها قبل الإرسال للمراجعة');
    const selectable = workFormatsReadyForReview(item);
    if (!selectable.length) throw new Error(W.incompleteFiles);
    const [uploads] = await tx`select count(*)::int as count from marketing.work_uploads up join marketing.files f on f.id=up.file_id
      where up.item_id=${itemId}::uuid and up.cancelled_at is null and f.status='uploading'`;
    if (Number(uploads.count) > 0) throw new Error(W.incompleteFiles);
    await markItemFormatsSubmitted(tx, user, itemId, current.task_id, selectable);
    return { ok: true, taskId: current.task_id, owner: current.created_by, title: current.task_name, message: W.saved };
  });
  await notifyItemSubmission(sql, user, itemId, result).catch(error =>
    console.error('Marketing workflow submission notification failed', error));
  return result;
}

async function requestDeadlineException(sql: Sql, body: Row, user: SessionUser) {
  requirePermission(user, 'marketing.task.final_file.upload');
  const itemId = id(body.itemId), note = text(body.note, 2000);
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const current = await visibleItem(tx, user, itemId);
    if (current.assigned_to !== user.id || current.status !== 'submitted') throw new Error(W.denied);
    const [late] = await tx<any[]>`select id,due_on from marketing.work_items
      where id=${itemId}::uuid and due_on < (now() at time zone 'Asia/Riyadh')::date`;
    if (!late) throw new Error('لا يمكن طلب الاستثناء قبل تجاوز تاريخ التسليم');
    await tx`select id from marketing.work_tasks where id=${current.task_id}::uuid for update`;
    const [saved] = await tx<any[]>`insert into marketing.work_item_deadline_exceptions(item_id,requested_by,request_note,status,decided_by,decided_at,decision_note)
      values(${itemId}::uuid,${user.id}::uuid,${note},'pending',null,null,'')
      on conflict(item_id) do update set requested_by=excluded.requested_by,requested_at=now(),request_note=excluded.request_note,
        status='pending',decided_by=null,decided_at=null,decision_note=''
      returning id::text`;
    await tx`update marketing.work_items set version=version+1,updated_at=now() where id=${itemId}::uuid`;
    await history(tx,user,current.task_id,itemId,'deadline_exception_requested',note,{dueOn:String(current.due_on)});
    return { ok:true, taskId:current.task_id, itemId, owner:current.created_by, exceptionId:saved.id, message:'تم إرسال طلب استثناء التأخير للمراجعة' };
  });
  const raters = await sql<any[]>`select user_id::text from marketing.work_rating_reviewers`;
  await notify(user,'deadline_exception',result.taskId,'طلب استثناء عن موعد التسليم',raters.map(row => String(row.user_id)),result.message);
  return result;
}

async function decideDeadlineException(sql: Sql, body: Row, user: SessionUser, decision: 'approved' | 'rejected') {
  if (!(await canGradeWorkItem(sql,user))) throw new Error(W.denied);
  const itemId = id(body.itemId), note = text(body.note, 2000);
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const current = await visibleItem(tx,user,itemId);
    if (current.status !== 'submitted') throw new Error('لا يمكن اتخاذ قرار في طلب الاستثناء بعد تغيير حالة المطلوب');
    const [exception] = await tx<any[]>`select * from marketing.work_item_deadline_exceptions where item_id=${itemId}::uuid for update`;
    if (!exception || exception.status !== 'pending') throw new Error('لا يوجد طلب استثناء معلق');
    await tx`update marketing.work_item_deadline_exceptions set status=${decision},decided_by=${user.id}::uuid,decided_at=now(),decision_note=${note} where item_id=${itemId}::uuid`;
    await tx`update marketing.work_items set version=version+1,updated_at=now() where id=${itemId}::uuid`;
    await history(tx,user,current.task_id,itemId,decision === 'approved' ? 'deadline_exception_approved' : 'deadline_exception_rejected',note,{exceptionId:exception.id});
    return { ok:true,taskId:current.task_id,itemId,assigneeId:current.assigned_to,message:decision === 'approved' ? 'تم اعتماد استثناء التأخير' : 'تم رفض استثناء التأخير' };
  });
  await notify(user,'deadline_exception',result.taskId,result.message,[result.assigneeId],result.message);
  return result;
}
/** Executor response to an immutable review request. Accept => editing,
 * decline => review of the EXISTING ready files. Never approve automatically. */
async function respondToItemRevision(sql: Sql, body: Row, user: SessionUser, accept: boolean) {
  // Accepting or declining a requested revision is an assignee response, NOT
  // a final-file upload. The upload permission remains mandatory for file changes.
  if (!getSystemAccess(user, 'marketing')?.enabled) throw new Error(W.denied);
  const itemId = id(body.itemId), reason = text(body.reason, 2000);
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const current = await visibleItem(tx, user, itemId);
    if (current.assigned_to !== user.id) throw new Error(W.denied);
    await tx`select id from marketing.work_tasks where id=${current.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (!locked || locked.version !== Number(body.version)) throw new Error(W.conflict);
    if (locked.status !== 'revision') throw new Error('لا يوجد تعديل مطلوب في انتظار رد المنفذ');
    const pending = await tx<any[]>`select format_id::text from marketing.work_format_reviews
      where item_id=${itemId}::uuid and status='revision' for update`;
    let formatIds = pending.map(row => String(row.format_id));
    if (!formatIds.length) {
      // Historical revision notes survive schema upgrades even when the
      // corresponding format_review row is absent or left as 'submitted'.
      // Never discard the executor's response to a genuine outstanding note.
      const [unanswered] = await tx<any[]>`select id::text from marketing.work_item_review_notes
        where item_id=${itemId}::uuid and deleted_at is null and executor_response is null
        order by created_at desc,id desc limit 1 for update`;
      if (!unanswered) throw new Error('لا يوجد تعديل مطلوب لقبوله أو رفضه');
      const [request] = await tx<any[]>`select data from marketing.work_history
        where item_id=${itemId}::uuid and action='revision'
        order by created_at desc,id desc limit 1`;
      const assignedFormats = new Set(list(locked.formats).map(format => String(format.id)));
      formatIds = [...new Set(list(request?.data?.formatIds).map(String))]
        .filter(formatId => assignedFormats.has(formatId));
      if (!formatIds.length) {
        const submittedFormats = await tx<any[]>`select format_id::text from marketing.work_format_reviews
          where item_id=${itemId}::uuid and status='submitted' for update`;
        formatIds = submittedFormats.map(row => String(row.format_id))
          .filter(formatId => assignedFormats.has(formatId));
      }
      if (accept && formatIds.length) {
        // Restore editable state for only the formats of this old request.
        // Approved formats remain protected, and no saved file is deleted.
        await tx`update marketing.work_format_reviews set status='revision',
          approved_at=null,approved_by=null,updated_at=now()
          where item_id=${itemId}::uuid and status='submitted'
            and format_id=any(${formatIds}::text[])`;
      }
    }
    const response = accept ? 'accepted' : 'declined';
    await tx`update marketing.work_item_review_notes set executor_response=${response},responded_at=now()
      where item_id=${itemId}::uuid and executor_response is null and deleted_at is null`;
    if (!accept) await tx`update marketing.work_format_reviews set status='submitted',
      submitted_at=now(),approved_at=null,approved_by=null,updated_at=now()
      where item_id=${itemId}::uuid and status='revision' and format_id=any(${formatIds}::text[])`;
    await tx`update marketing.work_items set status=${accept ? 'editing' : 'submitted'},
      approved_at=null,approved_by=null,version=version+1,updated_at=now()
      where id=${itemId}::uuid`;
    await history(tx,user,locked.task_id,itemId,accept ? 'revision_accepted' : 'revision_declined',reason,{formatIds});
    await recalculateTask(tx, locked.task_id);
    return { ok:true, taskId:locked.task_id, itemId, owner:current.created_by,
      title:current.task_name, message:accept ? 'تم قبول التعديل، يمكنك رفع الملفات الجديدة' : 'تم إرسال رفض التعديل إلى المراجعة' };
  });
  // Notification failures after commit never change the saved decision.
  try {
    if (!accept) await notify(user,'revision_declined',result.taskId,`المنفذ رفض التعديل: ${result.title}`,
      [result.owner],reason || 'بانتظار قرار المراجع: اعتماد المنتج أو رفضه');
    else await notify(user,'revision_accepted',result.taskId,`المنفذ قبل التعديل: ${result.title}`,[result.owner]);
  } catch(error) { console.error('Marketing revision response notification failed',error); }
  return result;
}


/** Executor question on one requirement. The item enters 'inquiry' and remembers the
 * state it came from; only the assigned executor may ask, one open question at a time. */
async function askItemInquiry(sql: Sql, body: Row, user: SessionUser) {
  if (!getSystemAccess(user, 'marketing')?.enabled) throw new Error(W.denied);
  const itemId = id(body.itemId), question = text(body.question, 4000);
  if (!question) throw new Error('اكتب الاستفسار قبل الإرسال');
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const current = await visibleItem(tx, user, itemId);
    if (current.assigned_to !== user.id) throw new Error(W.denied);
    await tx`select id from marketing.work_tasks where id=${current.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (!locked || locked.version !== Number(body.version)) throw new Error(W.conflict);
    if (locked.status === 'inquiry') throw new Error('لديك استفسار مفتوح بانتظار الرد على هذا المطلوب');
    if (!(WORK_INQUIRY_RETURN_STATES as readonly string[]).includes(locked.status)) throw new Error('لا يمكن إرسال استفسار على مطلوب معتمد أو مرفوض');
    const [inquiry] = await tx<any[]>`insert into marketing.work_item_inquiries(item_id,question,asked_by,status_before)
      values(${itemId}::uuid,${question},${user.id}::uuid,${locked.status}) returning id::text`;
    await tx`update marketing.work_items set status='inquiry',version=version+1,updated_at=now() where id=${itemId}::uuid`;
    await history(tx, user, locked.task_id, itemId, 'inquiry_asked', question, { inquiryId: inquiry.id, statusBefore: locked.status });
    await recalculateTask(tx, locked.task_id);
    return { ok: true, taskId: String(locked.task_id), itemId, inquiryId: inquiry.id, owner: String(current.created_by),
      title: String(current.task_name), message: 'تم إرسال الاستفسار، وحالة المطلوب الآن: قيد الاستفسار' };
  });
  // Notification failures after commit never change the saved inquiry.
  try {
    const candidates = await sql<any[]>`select u.id::text from core.users u join core.user_systems us on us.user_id=u.id
      where us.system_code='marketing' and us.is_enabled=true and u.is_active=true and coalesce(u.is_archived,false)=false`;
    const reviewers: string[] = [];
    for (const candidate of candidates) {
      const reviewer = await loadUserProfile(candidate.id);
      if (!reviewer || !hasPermission(reviewer, 'marketing.task.review')) continue;
      try { await visibleItem(sql, reviewer, result.itemId); reviewers.push(candidate.id); } catch { /* Outside this reviewer's scope. */ }
    }
    await notify(user, 'inquiry_asked', result.taskId, `استفسار من المنفذ: ${result.title}`, [...reviewers, result.owner], question, result.inquiryId);
  } catch (error) { console.error('Marketing inquiry notification failed', error); }
  return result;
}

/** Reply to the open inquiry from the same place it is shown. The item returns to exactly the
 * state it had when the question was asked. */
async function answerItemInquiry(sql: Sql, body: Row, user: SessionUser) {
  requirePermission(user, 'marketing.task.review');
  const itemId = id(body.itemId), answer = text(body.answer, 4000);
  if (!answer) throw new Error('اكتب الرد قبل الإرسال');
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const current = await visibleItem(tx, user, itemId);
    await tx`select id from marketing.work_tasks where id=${current.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (!locked || locked.version !== Number(body.version)) throw new Error(W.conflict);
    if (locked.status !== 'inquiry') throw new Error('لا يوجد استفسار مفتوح لهذا المطلوب');
    const [open] = await tx<any[]>`select id::text,status_before from marketing.work_item_inquiries
      where item_id=${itemId}::uuid and answered_at is null for update`;
    if (!open) throw new Error('لا يوجد استفسار مفتوح لهذا المطلوب');
    await tx`update marketing.work_item_inquiries set answer=${answer},answered_by=${user.id}::uuid,answered_at=now() where id=${open.id}::uuid`;
    await tx`update marketing.work_items set status=${open.status_before},version=version+1,updated_at=now() where id=${itemId}::uuid`;
    await history(tx, user, locked.task_id, itemId, 'inquiry_answered', answer, { inquiryId: open.id, statusAfter: open.status_before });
    await recalculateTask(tx, locked.task_id);
    return { ok: true, taskId: String(locked.task_id), itemId, inquiryId: open.id, executorId: String(locked.assigned_to),
      title: String(current.task_name), statusAfter: String(open.status_before), message: 'تم إرسال الرد، وعادت حالة المطلوب إلى ما قبل الاستفسار' };
  });
  try { await notify(user, 'inquiry_answered', result.taskId, `رد على استفسارك: ${result.title}`, [result.executorId], answer, result.inquiryId); }
  catch (error) { console.error('Marketing inquiry answer notification failed', error); }
  return result;
}

async function reviewItem(sql: Sql, body: Row, user: SessionUser) {
  requirePermission(user, 'marketing.task.review');
  const itemId = id(body.itemId), decision = text(body.decision), note = text(body.note, 10000);
  const categoryId = body.categoryId ? id(body.categoryId) : null;
  const requestedFormat = body.formatId ? text(body.formatId, 80) : '';
  if (!['approve', 'revise', 'reject'].includes(decision)) throw new Error(W.invalid);
  if (decision === 'revise' && (!note || !categoryId)) throw new Error('اختر نوع الملاحظة واكتب التفاصيل');
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const visible = await visibleItem(tx, user, itemId);
    await tx`select id from marketing.work_tasks where id=${visible.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (!locked || locked.version !== Number(body.version)) throw new Error(W.conflict);
    if (locked.status === 'inquiry') throw new Error(INQUIRY_OPEN_MESSAGE + '؛ أجب عنه أولًا');
    if (locked.status === 'approved' || locked.status === 'rejected') throw new Error(W.immutable);
    if (locked.delivery_mode === 'drive_link') {
      // Photographer requirement: the Drive link is what the reviewer checks, with the same approve / revise / reject decisions.
      if (decision !== 'reject' && !locked.capture_url) throw new Error('بانتظار رابط التصوير من المنفذ');
      if (decision === 'revise' && locked.status !== 'submitted') throw new Error(W.immutable);
      let revisionNumber = 0;
      if (decision === 'revise') {
        const [count] = await tx<any[]>`select coalesce(max(revision_number),0)::int as number,count(*)::int as count
          from marketing.work_item_review_notes where item_id=${itemId}::uuid`;
        revisionNumber = Math.max(Number(count?.number || 0), Number(count?.count || 0)) + 1;
        if (revisionNumber > 3) throw new Error('تم استخدام التعديلات الثلاثة لهذا المطلوب؛ لا يمكن إضافة تعديل رابع');
        if (categoryId) {
          const [category] = await tx<any[]>`select id from marketing.work_review_categories where id=${categoryId}::uuid and is_active=true`;
          if (!category) throw new Error('نوع الملاحظة غير موجود في الإعدادات');
        }
        await tx`insert into marketing.work_item_review_notes(item_id,category_id,note,created_by,revision_number)
          values(${itemId}::uuid,${categoryId}::uuid,${note},${user.id}::uuid,${revisionNumber})`;
      }
      await history(tx, user, locked.task_id, itemId,
        decision === 'approve' ? 'approved' : decision === 'revise' ? 'revision' : 'rejected', note,
        { captureLink: true, categoryId, revisionNumber: decision === 'revise' ? revisionNumber : null });
      const nextStatus = decision === 'approve' ? 'approved' : decision === 'revise' ? 'revision' : 'rejected';
      const approvedNow = decision === 'approve';
      await tx`update marketing.work_items set status=${nextStatus},
        approved_at=case when ${approvedNow} then now() else null end,
        approved_by=case when ${approvedNow} then ${user.id}::uuid else null end,
        version=version+1,updated_at=now() where id=${itemId}::uuid`;
      if (approvedNow) await tx`insert into marketing.work_action_progress(item_id,action_id,completed,completed_by)
        select ${itemId}::uuid,id,true,${user.id}::uuid from marketing.assignment_actions
        where department_id=${locked.department_id}::uuid and is_active=true and is_final_approval=true
        on conflict(item_id,action_id) do update set completed=true,completed_by=excluded.completed_by,updated_at=now()`;
      const readiness = await recalculateTask(tx, locked.task_id);
      return { ok: true, taskId: locked.task_id, assigneeId: locked.assigned_to, readiness, message: W.saved };
    }
    if (locked.status === 'revision' && decision === 'approve')
      throw new Error('يجب أن يقبل المنفذ التعديل أو يرفضه قبل اعتماد المنتج');
    const item = (await loadItems(tx, locked.task_id)).find(row => row.id === itemId);
    if (!item) throw new Error(W.notFound);
    if (requestedFormat && !item.formats.some(format => format.id === requestedFormat)) throw new Error(W.selectFormats);
    // Reviewer actions are based on ready FINAL files, not the executor's
    // optional Submit click. Rejection has no file or submission prerequisite.
    const pendingRevision = decision === 'revise' && locked.status === 'revision';
    const reviewable = decision === 'reject' ? [] : workReviewableFormats(item, decision === 'approve' ? 'approve' : 'revise');
    const targets = requestedFormat ? reviewable.filter(format => format.id === requestedFormat) : reviewable;
    if (decision !== 'reject' && !targets.length && !pendingRevision)
      throw new Error(decision === 'approve' ? W.incompleteFiles : W.immutable);
    if (decision === 'revise' && !['in_progress','submitted','revision'].includes(locked.status)) throw new Error(W.immutable);
    if (pendingRevision && requestedFormat && !(item.format_reviews || []).some(r => r.format_id === requestedFormat && r.status === 'revision'))
      throw new Error('المقاس المختار ليس ضمن التعديل الحالي');
    // The executor's decline never removes the reviewer's right to use the remaining
    // revisions: a new revision supersedes the dispute and re-opens the requirement.
    let nextRevisionNumber = 0;
    if (decision === 'revise') {
      // Item row is already locked: concurrent requests cannot exceed three.
      const [count] = await tx<any[]>`select coalesce(max(revision_number),0)::int as number,
        count(*)::int as count from marketing.work_item_review_notes where item_id=${itemId}::uuid`;
      nextRevisionNumber = Math.max(Number(count?.number || 0),Number(count?.count || 0))+1;
      if (nextRevisionNumber > 3) throw new Error('تم استخدام التعديلات الثلاثة لهذا المطلوب؛ لا يمكن إضافة تعديل رابع');
    }
    if (categoryId) {
      const [category] = await tx<any[]>`select id from marketing.work_review_categories where id=${categoryId}::uuid and is_active=true`;
      if (!category) throw new Error('نوع الملاحظة غير موجود في الإعدادات');
    }
    await history(tx, user, locked.task_id, itemId,
      decision === 'approve' ? 'approved' : decision === 'revise' ? 'revision' : 'rejected', note,
      { formatIds: pendingRevision ? (item.format_reviews || []).filter(row=>row.status==='revision').map(row=>row.format_id) : targets.map(row => row.id),
        categoryId, revisionNumber: decision === 'revise' ? nextRevisionNumber : null });
    if (decision === 'reject') {
      // A rejected requirement is a terminal, visible outcome of the SAME task.
      // Never delete its files, immutable revision notes, history or rating.
      // Products/publication continue to query status='approved' exclusively.
      await tx`update marketing.work_items set status='rejected', approved_at=null,
        approved_by=null, version=version+1, updated_at=now()
        where id=${itemId}::uuid`;
    } else {
      for (const format of pendingRevision ? [] : targets) {
        const approved = decision === 'approve';
        await tx`insert into marketing.work_format_reviews
          (item_id,format_id,status,submitted_at,approved_at,approved_by,updated_at)
          values(${itemId}::uuid,${format.id},${approved ? 'approved' : 'revision'},now(),
            case when ${approved} then now() else null end,${approved ? user.id : null}::uuid,now())
          on conflict(item_id,format_id) do update set status=excluded.status,
            approved_at=excluded.approved_at,approved_by=excluded.approved_by,updated_at=now()`;
      }
      const all = await tx<any[]>`select format_id,status from marketing.work_format_reviews where item_id=${itemId}::uuid`;
      const statuses = new Map<string,string>(all.map(row => [row.format_id, row.status]));
      const completelyApproved = item.formats.every(format => statuses.get(format.id) === 'approved');
      const pendingReview = all.some(row => row.status === 'submitted');
      const awaitingRevision = all.some(row => row.status === 'revision');
      const nextStatus = completelyApproved ? 'approved' : decision === 'revise' ? 'revision' :
        locked.status === 'editing' ? 'editing' : awaitingRevision ? 'revision' :
        pendingReview ? 'submitted' : 'in_progress';
      if (decision === 'revise') {
        await tx`insert into marketing.work_item_review_notes(item_id,category_id,note,created_by,revision_number)
          values(${itemId}::uuid,${categoryId}::uuid,${note},${user.id}::uuid,${nextRevisionNumber})`;
      }
      await tx`update marketing.work_items set status=${nextStatus},
        approved_at=case when ${completelyApproved} then now() else null end,
        approved_by=case when ${completelyApproved} then ${user.id}::uuid else null end,
        -- A directly approved item has no Submit timestamp; record its actual
        -- latest final upload date so delivery-on-time reporting still works.
        submitted_at=case when ${completelyApproved} then coalesce(submitted_at,
          (select max(coalesce(up.committed_at,j.created_at)) from marketing.work_item_files j
            left join marketing.work_uploads up on up.file_id=j.file_id and up.item_id=j.item_id
            where j.item_id=${itemId}::uuid and j.category='final')) else submitted_at end,
        version=version+1,updated_at=now() where id=${itemId}::uuid`;
      if (completelyApproved) await tx`insert into marketing.work_action_progress(item_id,action_id,completed,completed_by)
        select ${itemId}::uuid,id,true,${user.id}::uuid from marketing.assignment_actions
        where department_id=${locked.department_id}::uuid and is_active=true and is_final_approval=true
        on conflict(item_id,action_id) do update set completed=true,completed_by=excluded.completed_by,updated_at=now()`;
    }
    const readiness = await recalculateTask(tx, locked.task_id);
    return { ok: true, taskId: locked.task_id, assigneeId: locked.assigned_to, readiness, message: W.saved };
  });
  await notify(user, decision === 'approve' ? 'approved' : decision === 'revise' ? 'revision' : 'rejected', result.taskId,
    decision === 'approve' ? W.approve : decision === 'revise' ? W.revise : W.reject, [result.assigneeId], note);
  return result;
}
/** Reverse approval without deleting or replacing uploaded finals. A single
 * format or all currently approved formats return to the review queue.
 * Publication that is already scheduled/in progress/published must not be
 * invalidated by reopening its source product. */
/** Reviewer fixes the order of a carousel's final images for ONE size: the list must be exactly that size's current final files.
 * Only the order changes (no file is deleted or replaced), so approvals and posts already published are untouched. */
async function reorderFinalFiles(sql: Sql, body: Row, user: SessionUser) {
  requirePermission(user, 'marketing.task.review');
  const itemId = id(body.itemId), formatId = text(body.formatId, 80);
  const fileIds = list(body.fileIds).map(id);
  if (!formatId || fileIds.length < 2 || new Set(fileIds).size !== fileIds.length) throw new Error(W.invalid);
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const visible = await visibleItem(tx, user, itemId);
    await tx`select id from marketing.work_tasks where id=${visible.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (!locked || locked.status === 'rejected') throw new Error(W.immutable);
    if (!list(locked.formats).some((format: WorkFormat) => format.id === formatId)) throw new Error(W.selectFormats);
    const current = await tx<any[]>`select file_id::text from marketing.work_item_files
      where item_id=${itemId}::uuid and category='final' and format_id=${formatId} for update`;
    const have = new Set(current.map(row => String(row.file_id)));
    if (have.size !== fileIds.length || fileIds.some(fileId => !have.has(fileId))) throw new Error(W.invalid);
    for (const [position, fileId] of fileIds.entries()) await tx`update marketing.work_item_files set order_index=${position}
      where item_id=${itemId}::uuid and category='final' and format_id=${formatId} and file_id=${fileId}::uuid`;
    // A preparation that was never sent keeps its own copy of the order: it is rebuilt from the new files when prepared again.
    await tx`update marketing.work_items set version=version+1,updated_at=now() where id=${itemId}::uuid`;
    await history(tx, user, locked.task_id, itemId, 'final_files_reordered', 'تعديل ترتيب صور الكاروسيل', { formatId, fileIds });
    return { ok: true, message: W.saved };
  });
}

async function unapproveItem(sql: Sql, body: Row, user: SessionUser) {
  requirePermission(user, 'marketing.task.review');
  const itemId = id(body.itemId), requestedFormat = body.formatId ? id(body.formatId) : '';
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const visible = await visibleItem(tx, user, itemId);
    await tx`select id from marketing.work_tasks where id=${visible.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if (!locked || locked.version !== Number(body.version)) throw new Error(W.conflict);
    const configured = new Set((Array.isArray(locked.formats) ? locked.formats : []).map((format: WorkFormat) => format.id));
    if (requestedFormat && !configured.has(requestedFormat)) throw new Error(W.selectFormats);
    const rows = await tx<any[]>`select format_id,status,submitted_at,approved_at,approved_by
      from marketing.work_format_reviews where item_id=${itemId}::uuid for update`;
    const approved = rows.filter(row => row.status === 'approved' && configured.has(row.format_id) &&
      (!requestedFormat || row.format_id === requestedFormat));
    if (locked.status === 'rejected') throw new Error(W.immutable);
    if (!approved.length) throw new Error('لا توجد مقاسات معتمدة للتراجع عنها');
    // Reopening published/scheduled creative files could invalidate downstream
    // publication; require its publication workflow to be resolved first.
    const [publication] = await tx<any[]>`select 1 from marketing.work_plan_items line
      join marketing.work_publish_targets target on target.line_id=line.id
      join marketing.publish_schedule schedule on schedule.id=target.schedule_id
      where line.product_id=${itemId}::uuid and line.is_deleted=false
        and schedule.status not in ('cancelled','waiting')
        -- Undoing ONE size only matters to posts that were built from that size's files.
        and (${requestedFormat || null}::text is null or exists(select 1 from marketing.work_publish_files pf
          join marketing.work_item_files jf on jf.file_id=pf.file_id and jf.item_id=${itemId}::uuid
          where pf.schedule_id=schedule.id and jf.format_id=${requestedFormat || null}::text)) limit 1`;
    if (publication) throw new Error('لا يمكن التراجع عن اعتماد منتج مرتبط بنشر مجدول أو منشور. راجع حالة النشر أولًا.');
    // A preparation that was never sent (still «waiting») holds nothing on any platform: it is cancelled so the files can be replaced,
    // and the post is prepared again from the new files.
    // The undo is a person's decision: the cancelled preparation is marked so the automatic activation does not prepare and publish
    // the post again from the old files before the executor uploads the new ones.
    await tx`update marketing.publish_schedule set status='cancelled',
        publish_options=(publish_options-'autoPublish'-'activatedBy'-'activatedAt'-'publishNow'-'autoActivated') || '{"autoActivationOff":true}'::jsonb,updated_at=now()
      where status='waiting' and id in (select target.schedule_id from marketing.work_plan_items line
        join marketing.work_publish_targets target on target.line_id=line.id where line.product_id=${itemId}::uuid and line.is_deleted=false)`;
    const formatIds = approved.map(row => row.format_id);
    // Undoing an approval reopens the files for the assignee (no review note, no revision counted): the undone sizes become
    // editable «قيد التعديل» so the executor can remove and upload again, then send them back for review.
    await tx`update marketing.work_format_reviews
      set status='revision',approved_at=null,approved_by=null,
        submitted_at=coalesce(submitted_at,now()),updated_at=now()
      where item_id=${itemId}::uuid and format_id=any(${formatIds}::text[]) and status='approved'`;
    await tx`update marketing.work_items set status='editing',approved_at=null,approved_by=null,
      version=version+1,updated_at=now() where id=${itemId}::uuid`;
    await tx`update marketing.work_action_progress ap
      set completed=false,completed_by=null,updated_at=now()
      from marketing.assignment_actions a
      where ap.item_id=${itemId}::uuid and ap.action_id=a.id and a.is_final_approval=true`;
    await history(tx, user, locked.task_id, itemId,
      requestedFormat ? 'format_approval_undone' : 'product_approval_undone',
      requestedFormat ? 'تراجع عن اعتماد المقاس' : 'تراجع عن اعتماد المنتج 100% للملفات المرفوعة',
      { formatIds, previousApprovals: approved.map(row => ({ formatId: row.format_id,
        approvedAt: row.approved_at, approvedBy: row.approved_by })) });
    const readiness = await recalculateTask(tx, locked.task_id);
    return { ok: true, taskId: String(locked.task_id), assigneeId: String(locked.assigned_to),
      count: approved.length, readiness, message: W.saved };
  });
  await notify(user, 'approval_undone', result.taskId, 'تراجع عن اعتماد الملفات النهائية', [result.assigneeId]);
  return result;
}

async function toggleAction(sql: Sql, body: Row, user: SessionUser) {
  const itemId = id(body.itemId), actionId = id(body.actionId);
  const item = await visibleItem(sql, user, itemId);
  const [action] = await sql<any[]>`select * from marketing.assignment_actions where id=${actionId}::uuid and department_id=${item.department_id}::uuid and is_active=true`;
  if (!action) throw new Error(W.notFound);
  if (action.is_final_approval) return reviewItem(sql, { ...body, decision: 'approve' }, user);
  requirePermission(user, action.admin_only ? 'marketing.assignment_action.admin' : 'marketing.assignment_action.execute');
  if (item.status === 'approved' || item.status === 'submitted' || item.status === 'revision') throw new Error(W.immutable);
  if (!action.admin_only && item.assigned_to !== user.id && !isManager(user)) throw new Error(W.denied);
  await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    await tx`select id from marketing.work_tasks where id=${item.task_id}::uuid for update`;
    const [locked] = await tx<any[]>`select status,version from marketing.work_items where id=${itemId}::uuid for update`;
    if (locked.version !== Number(body.version)) throw new Error(W.conflict);
    if (!['in_progress','editing'].includes(locked.status)) throw new Error(W.immutable);
    await tx`insert into marketing.work_action_progress(item_id,action_id,completed,completed_by)
      values(${itemId}::uuid,${actionId}::uuid,${body.completed === true},${user.id}::uuid)
      on conflict(item_id,action_id) do update set completed=excluded.completed,completed_by=excluded.completed_by,updated_at=now()`;
    await tx`update marketing.work_items set version=version+1,updated_at=now() where id=${itemId}::uuid`;
    await history(tx, user, item.task_id, itemId, 'action', action.name, { completed: body.completed === true });
  });
  return { ok: true, message: W.saved };
}

/** The photographer records only the first Drive link and its timestamp.
 * Unlike an uploaded product, this requirement can never be published. */
async function submitCaptureLink(sql: Sql, body: Row, user: SessionUser) {
  requirePermission(user, 'marketing.task.final_file.upload');
  const itemId=id(body.itemId), raw=text(body.url,1600);
  let url: URL;
  try { url=new URL(raw); } catch { throw new Error('أدخل رابط Google Drive صحيحًا'); }
  if(url.protocol!=='https:' || url.username || url.password ||
     !['drive.google.com','docs.google.com'].includes(url.hostname) || url.pathname==='/' || raw.length>1500)
    throw new Error('رابط التسليم يجب أن يكون رابطًا مباشرًا من Google Drive');
  const result=await sql.begin(async tx=>{
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const visible=await visibleItem(tx,user,itemId,true);
    if(visible.assigned_to!==user.id)throw new Error(W.denied);
    await tx`select id from marketing.work_tasks where id=${visible.task_id}::uuid for update`;
    const [item]=await tx<any[]>`select * from marketing.work_items where id=${itemId}::uuid for update`;
    if(!item || item.version!==Number(body.version))throw new Error(W.conflict);
    // First delivery (in progress) or a corrected link after the photographer ACCEPTED the requested revision
    // (status 'editing'), exactly like other executors. The first delivery time is kept.
    const resubmission=item.status==='editing'&&Boolean(item.capture_url);
    if(item.delivery_mode!=='drive_link'||!(item.status==='in_progress'&&!item.capture_url&&!item.capture_submitted_at||resubmission))
      throw new Error('تم تسجيل رابط التصوير بالفعل أو حالة المطلوب لا تسمح بالتسليم');
    await tx`update marketing.work_items set capture_url=${raw},capture_submitted_at=coalesce(capture_submitted_at,now()),
      submitted_at=now(),status='submitted',version=version+1,updated_at=now() where id=${itemId}::uuid`;
    await history(tx,user,item.task_id,itemId,resubmission?'capture_link_resubmitted':'capture_link_submitted',resubmission?'تم تسليم رابط تصوير معدّل':'تم تسليم رابط التصوير',{url:raw});
    await recalculateTask(tx,item.task_id);
    return {ok:true,taskId:String(item.task_id),owner:visible.created_by,url:raw,message:'تم تسجيل تسليم التصوير'};
  });
  await notify(user,'capture_submitted',result.taskId,'تم تسليم التصوير',[result.owner]);
  return result;
}

async function prepareUpload(sql: Sql, body: Row, user: SessionUser) {
  const category = text(body.category), itemId = body.itemId ? id(body.itemId) : null, reservationId = body.reservationId ? id(body.reservationId) : null;
  const fileName = text(body.fileName, 255).replace(/[\r\n/\\]/g, '_'), mimeType = text(body.mimeType, 120) || 'application/octet-stream';
  const size = Number(body.fileSize);
  if (!!itemId === !!reservationId || !['idea','final'].includes(category) || !fileName || !Number.isSafeInteger(size) || size <= 0 || size > 5 * 1024 ** 3) throw new Error(W.fileInvalid);
  if (category === 'idea' && (!ideaFileAllowed(fileName) || size > 50 * 1024 ** 2)) throw new Error(W.fileInvalid);
  const provider = category === 'final' ? 'google-drive' : mediaStorageConfigured() ? 'r2' : 'google-drive';
  // Persist the pending upload under the same task/item locks as submission.
  // Submission can never overlook an upload being staged concurrently.
  const staged = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    let formats: string[] = [], taskId: string | null = null, taskNo = '';
    if (itemId) {
      const visible = await visibleItem(tx, user, itemId, true);
      await tx`select id from marketing.work_tasks where id=${visible.task_id}::uuid for update`;
      await tx`select id from marketing.work_items where id=${itemId}::uuid for update`;
      const item = await visibleItem(tx, user, itemId, true);
      if (item.delivery_mode === 'drive_link') throw new Error('مطلوب التصوير يستقبل رابط Google Drive فقط');
      if (item.status === 'revision') throw new Error('اقبل التعديل أولًا قبل حذف أو استبدال الملفات');
      if (category === 'final') {
        requirePermission(user, 'marketing.task.final_file.upload');
        if (item.assigned_to !== user.id) throw new Error(W.denied);
        if (!workFileMatches(item.media_kind, fileName, mimeType)) throw new Error(W.fileInvalid);
        formats = [...new Set(list(body.formatIds).map(id))];
        if (!formats.length || formats.some(formatId => !list(item.formats).some(f => f.id === formatId))) throw new Error(W.selectFormats);
        if (ENFORCE_FINAL_MEDIA_DIMENSIONS) {
          assertFinalMediaDimensions(body.dimensions, list(item.formats).filter(f => formats.includes(f.id)));
        }
        const lockedFormats = await tx<any[]>`select format_id from marketing.work_format_reviews
          where item_id=${itemId}::uuid and status in ('approved','submitted') and format_id=any(${formats}::text[])`;
        if (lockedFormats.length) throw new Error('لا يمكن استبدال مقاس معتمد أو قيد المراجعة');
      } else if (item.assigned_to !== user.id && !hasPermission(user, 'marketing.task.edit')) throw new Error(W.denied);
      taskId = item.task_id; taskNo = item.task_no;
    } else {
      requirePermission(user, 'marketing.task.create');
      if (category !== 'idea' || !reservationId) throw new Error(W.invalid);
      const [reservation] = await tx<any[]>`select task_number from marketing.work_reservations where id=${reservationId}::uuid and created_by=${user.id}::uuid and used_at is null for update`;
      if (!reservation) throw new Error(W.notFound);
      taskNo = `TSK-${String(reservation.task_number).padStart(6, '0')}`;
    }
    const storageKey = buildMarketingStorageKey({ sourceType: 'task', sourceId: taskId || reservationId || '', sourceCode: taskNo,
      sourceName: taskNo, taskId: itemId || '', taskName: category, category: `workflow-${category}`, fileName });
    const [file] = await tx<any[]>`insert into marketing.files(storage_key,original_name,mime_type,file_size,category,source_type,source_id,status,uploaded_by,storage_provider)
      values(${storageKey},${fileName},${mimeType},${size},${`workflow-${category}`},'workflow',${taskId || reservationId}::uuid,'uploading',${user.id}::uuid,${provider}) returning id::text`;
    // A carousel image carries the position the executor chose for it: its order never depends on which upload finishes first.
    const slot = category === 'final' && Number.isInteger(Number(body.slot)) && body.slot !== null && body.slot !== '' && Number(body.slot) >= 0 && Number(body.slot) < 50 ? Number(body.slot) : null;
    await tx`insert into marketing.work_uploads(file_id,reservation_id,item_id,category,format_ids,created_by,slot_index)
      values(${file.id}::uuid,${reservationId}::uuid,${itemId}::uuid,${category},${tx.json(formats)},${user.id}::uuid,${slot})`;
    return { fileId: file.id as string, storageKey };
  });
  try {
    const uploadUrl = provider === 'google-drive'
      ? (await createGoogleDriveResumableUpload(sql, { fileId: staged.fileId, fileName, mimeType, fileSize: size, category: `workflow-${category}`, storageKey: staged.storageKey })).uploadUrl
      : createUploadUrl(staged.storageKey, 900);
    return { ok: true, fileId: staged.fileId, uploadUrl, storageProvider: provider };
  } catch (error) {
    await sql`update marketing.files set status='failed',updated_at=now() where id=${staged.fileId}::uuid and status='uploading'`;
    throw error;
  }
}
async function commitUpload(sql: Sql, body: Row, user: SessionUser) {
  const fileId = id(body.fileId);
  const [upload] = await sql<any[]>`select up.*,f.storage_provider,f.storage_key,f.status,f.original_name,f.mime_type,f.file_size,f.external_id
    from marketing.work_uploads up join marketing.files f on f.id=up.file_id
    where up.file_id=${fileId}::uuid and up.created_by=${user.id}::uuid and up.cancelled_at is null`;
  if (!upload) throw new Error(W.notFound);
  if (upload.committed_at && upload.status === 'ready') return { ok: true, fileId, message: W.saved };
  if (upload.status !== 'uploading') throw new Error(W.invalid);
  let externalId: string | null = null, externalUrl: string | null = null;
  if (upload.storage_provider === 'google-drive') {
    const info = await verifyGoogleDriveUploadedFile(sql, { externalId: text(body.externalId) || undefined, fileId, expectedSize: Number(upload.file_size) });
    if (Number(info.size || 0) !== Number(upload.file_size)) throw new Error(W.fileInvalid);
    externalId = text(info.id); externalUrl = text(info.webViewLink || info.webContentLink) || null;
  } else {
    const head = await headMediaObject(upload.storage_key);
    if (!head.exists || head.size !== Number(upload.file_size)) throw new Error(W.fileInvalid);
  }
  const submission = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    let currentItem: any = null;
    if (upload.item_id) {
      const item = await visibleItem(tx, user, upload.item_id, true);
      await tx`select id from marketing.work_tasks where id=${item.task_id}::uuid for update`;
      const [current] = await tx<any[]>`select * from marketing.work_items where id=${upload.item_id}::uuid for update`;
      currentItem = { ...current, task_id: item.task_id, created_by: item.created_by, task_name: item.task_name };
      if (!current || !['in_progress','editing','submitted'].includes(current.status)) throw new Error('اقبل التعديل أولًا قبل تعديل الملفات');
      if (current.delivery_mode === 'drive_link') throw new Error('مطلوب التصوير يستقبل رابط Google Drive فقط');
      await visibleItem(tx, user, upload.item_id, true);
      if (upload.category === 'final') { requirePermission(user, 'marketing.task.final_file.upload'); if (current.assigned_to !== user.id) throw new Error(W.denied); }
      else if (current.assigned_to !== user.id && !hasPermission(user, 'marketing.task.edit')) throw new Error(W.denied);
    } else {
      const [reservation] = await tx<any[]>`select id from marketing.work_reservations where id=${upload.reservation_id}::uuid and created_by=${user.id}::uuid and used_at is null for update`;
      if (!reservation) throw new Error(W.notFound);
    }
    const [locked] = await tx<any[]>`select * from marketing.work_uploads where file_id=${fileId}::uuid for update`;
    if (locked.cancelled_at) throw new Error(W.invalid);
    if (locked.committed_at) return;
    await tx`update marketing.files set status='ready',external_id=${externalId},external_url=${externalUrl},updated_at=now() where id=${fileId}::uuid`;
    await tx`update marketing.work_uploads set committed_at=now() where file_id=${fileId}::uuid`;
    if (upload.item_id) {
      const formatIds = upload.category === 'final' ? list(upload.format_ids).map(String) : [''];
      if (upload.category === 'final') {
        const [blocked] = await tx<any[]>`select format_id from marketing.work_format_reviews
          where item_id=${upload.item_id}::uuid and status in ('approved','submitted') and format_id=any(${formatIds}::text[]) limit 1`;
        if (blocked) throw new Error('لا يمكن تعديل مقاس معتمد أو قيد المراجعة');
      }
      const [kind] = await tx<any[]>`select media_kind from marketing.work_items where id=${upload.item_id}::uuid`;
      const revisionReplacements = upload.category === 'final' ? await tx<any[]>`select format_id
        from marketing.work_format_reviews where item_id=${upload.item_id}::uuid and status='revision'
          and format_id=any(${formatIds}::text[])` : [];
      const replacingIds = revisionReplacements.map(row => String(row.format_id));
      // Replace previously rejected output at the first NEW upload. The old
      // upload remains in work_history/storage but is no longer a final file.
      if (upload.category === 'final' && replacingIds.length) await tx`delete from marketing.work_item_files
        where item_id=${upload.item_id}::uuid and category='final' and format_id=any(${replacingIds}::text[])`;
      if (upload.category === 'final' && kind.media_kind === 'video') await tx`delete from marketing.work_item_files
        where item_id=${upload.item_id}::uuid and category='final' and format_id=any(${formatIds}::text[])`;
      for (const formatId of formatIds) await tx`insert into marketing.work_item_files(item_id,file_id,category,format_id,order_index)
        values(${upload.item_id}::uuid,${fileId}::uuid,${upload.category},${formatId},
          coalesce(${upload.slot_index}::int,
            (select coalesce(max(order_index),-1)+1 from marketing.work_item_files where item_id=${upload.item_id}::uuid and format_id=${formatId})))
        on conflict(item_id,file_id,format_id) do nothing`;
      if (upload.category === 'final') {
        await tx`delete from marketing.work_format_reviews where item_id=${upload.item_id}::uuid
          and format_id=any(${formatIds}::text[]) and status='revision'`;
        // Review notes are immutable. Only an explicit executor response sets
        // responded_at, never uploading or replacing files.
      }
      await tx`update marketing.work_items set version=version+1,updated_at=now() where id=${upload.item_id}::uuid`;
      // Last file of the current selection triggers review only if *every*
      // required format is ready. Previously approved sizes stay approved.
      if (upload.category === 'final' && body.autoSubmit === true)
        return submitCompletedUpload(tx, user, String(upload.item_id), currentItem);
    }
    return null;
  });
  if (submission && upload.item_id) await notifyItemSubmission(sql, user, String(upload.item_id), submission)
    .catch(error => console.error('Marketing automatic submission notification failed', error));
  return { ok: true, fileId, autoSubmitted: Boolean(submission), message: W.saved };
}
async function removeUpload(sql: Sql, body: Row, user: SessionUser) {
  const fileId = id(body.fileId), requestedItemId = body.itemId ? id(body.itemId) : null;
  await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const [upload] = await tx<any[]>`select * from marketing.work_uploads where file_id=${fileId}::uuid`;
    const itemId = requestedItemId || upload?.item_id;
    if (itemId) {
      const item = await visibleItem(tx, user, itemId, true);
      if (item.assigned_to !== user.id && !hasPermission(user, 'marketing.task.edit')) throw new Error(W.denied);
      // Same ordering as submit/review/commit: task -> item -> upload.
      await tx`select id from marketing.work_tasks where id=${item.task_id}::uuid for update`;
      const [current] = await tx<any[]>`select status,assigned_to from marketing.work_items where id=${itemId}::uuid for update`;
      if (!current || !['in_progress','editing','submitted'].includes(current.status))
        throw new Error('يجب قبول طلب التعديل قبل حذف أو استبدال الملفات الحالية');
      await visibleItem(tx, user, itemId, true);
      if (current.assigned_to !== user.id && !hasPermission(user, 'marketing.task.edit')) throw new Error(W.denied);
      const [linked] = await tx<any[]>`select 1 from marketing.work_item_files where item_id=${itemId}::uuid and file_id=${fileId}::uuid`;
      if (!linked && upload?.item_id !== itemId) throw new Error(W.notFound);
      const approvedFile = await tx<any[]>`select 1 from marketing.work_item_files wf
        join marketing.work_format_reviews fr on fr.item_id=wf.item_id and fr.format_id=wf.format_id
        where wf.item_id=${itemId}::uuid and wf.file_id=${fileId}::uuid and fr.status in ('approved','submitted') limit 1`;
      if (approvedFile.length) throw new Error('لا يمكن حذف ملف معتمد أو قيد المراجعة');
      await tx`delete from marketing.work_item_files where item_id=${itemId}::uuid and file_id=${fileId}::uuid`;
      if (upload?.item_id === itemId) {
        await tx`update marketing.work_uploads set cancelled_at=now() where file_id=${fileId}::uuid`;
        await tx`update marketing.files set status='cancelled',updated_at=now() where id=${fileId}::uuid and status='uploading'`;
      }
      await tx`update marketing.work_items set version=version+1,updated_at=now() where id=${itemId}::uuid`;
      await history(tx, user, item.task_id, itemId, 'file_removed');
    } else {
      if (!upload || upload.created_by !== user.id || !upload.reservation_id) throw new Error(W.notFound);
      const [reservation] = await tx<any[]>`select used_at from marketing.work_reservations
        where id=${upload.reservation_id}::uuid and created_by=${user.id}::uuid for update`;
      if (!reservation || reservation.used_at) throw new Error(W.immutable);
      await tx`update marketing.work_uploads set cancelled_at=now() where file_id=${fileId}::uuid`;
      await tx`update marketing.files set status='cancelled',updated_at=now() where id=${fileId}::uuid and status='uploading'`;
    }
    // No shared/approved physical object is deleted. Detach this requirement only.
  });
  return { ok: true, message: W.saved };
}

export async function assertWorkflowFileAccess(sql: Sql, file: any, user: SessionUser) {
  await assertMarketingWorkflowReady(sql);
  const scopes = departmentScope(user);
  const [allowed] = await sql<any[]>`select 1 where exists(
    select 1 from marketing.work_item_files j join marketing.work_items i on i.id=j.item_id
    join marketing.work_tasks t on t.id=i.task_id left join core.departments d on d.id=i.department_id
    where j.file_id=${file.id}::uuid and (
      ${isManager(user)} or i.assigned_to=${user.id}::uuid or
      (t.created_by=${user.id}::uuid and (${hasPermission(user, 'marketing.task.edit') || hasPermission(user, 'marketing.task.review')} or (j.category='final' and i.status='approved' and t.is_deleted=false))) or d.code=any(${scopes}::text[]) or
      (i.status='approved' and t.is_deleted=false and j.category='final' and ${productManager(user)})
    )) or exists(select 1 from marketing.work_uploads up join marketing.work_reservations r on r.id=up.reservation_id
      where up.file_id=${file.id}::uuid and up.created_by=${user.id}::uuid and up.cancelled_at is null and r.used_at is null)`;
  if (!allowed) throw new Error(W.denied);
}
/** PostgreSQL queries return RowList<T>, which includes query metadata.
 * Rows grouped in memory are ordinary arrays of the selected records. */
type StrategyProductLinkRow = StrategyAssignedItem & {
  task_id: string;
  source: StrategyMarker;
};
type StrategyTrackingLinkRow = StrategyProductLinkRow & {
  task_no: string;
  created_at: Date;
};

/** Read the canonical strategy audit links for products, without copying their
 * identity to a second table or altering existing Marketing workflow records. */
async function strategyProductIdentities(sql:Sql, taskIds:string[]) {
  const result=new Map<string,{ideaCode:string;sourcePlanId:string}>();
  if(!taskIds.length)return result;
  const linked=await sql<StrategyProductLinkRow[]>`select i.id::text as id,i.task_id::text as task_id,
    i.client_key::text as client_key,i.idea_name,i.sort_order,h.data as source
    from marketing.work_items i
    join lateral (select data from marketing.work_history h
      where h.task_id=i.task_id and h.action='strategy_assigned'
        and h.data->>'source'='mzj-content-strategy'
      order by h.created_at desc,h.id desc limit 1) h on true
    where i.task_id=any(${taskIds}::uuid[])
    order by i.task_id,i.sort_order,i.created_at,i.id`;
  const tasks=new Map<string,StrategyProductLinkRow[]>();
  for(const row of linked)tasks.set(String(row.task_id),[...(tasks.get(String(row.task_id))||[]),row]);
  for(const rows of tasks.values()){
    const marker=rows[0].source as StrategyMarker;
    const mappings=strategyCodeMap(marker,rows as StrategyAssignedItem[]);
    for(const row of rows){const ideaCode=mappings.get(String(row.id));
      if(ideaCode && marker.planId)result.set(String(row.id),{ideaCode,sourcePlanId:marker.planId});}
  }
  return result;
}

/** This is a read-only projection of task creation, approval, agenda and
 * campaign records. No manual tracking mutation or new tracking table. */
async function marketingIdeaTracking(sql:Sql,user:SessionUser,filters:Row) {
  requirePermission(user,'marketing.idea_tracking.view');
  const from=text(filters.from,10),to=text(filters.to,10);
  if((from&&!isWorkDate(from))||(to&&!isWorkDate(to))||(from&&to&&from>to))throw Error(W.invalid);
  const rows=await sql<StrategyTrackingLinkRow[]>`select t.id::text as task_id,t.task_no,t.created_at,
    i.id::text as id,i.client_key::text,i.idea_name,i.sort_order,i.status,i.delivery_mode,i.submitted_at,
    h.data as source,
    exists(select 1 from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
      where l.product_id=i.id and l.is_deleted=false and p.is_deleted=false and p.kind='agenda'
        and (coalesce(l.manual_post_url,'')<>'' or exists(select 1 from marketing.work_publish_targets target
          join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status='published'
            and nullif(s.publish_result->>'url','') is not null))) as agenda_published,
    exists(select 1 from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
      where l.product_id=i.id and l.is_deleted=false and p.is_deleted=false and p.kind='agenda') as in_agenda,
    exists(select 1 from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
      where l.product_id=i.id and l.is_deleted=false and p.is_deleted=false and p.kind='campaign') as in_campaign
    from marketing.work_tasks t
    join lateral (select data from marketing.work_history h
      where h.task_id=t.id and h.action='strategy_assigned' and h.data->>'source'='mzj-content-strategy'
      order by h.created_at desc,h.id desc limit 1) h on true
    join marketing.work_items i on i.task_id=t.id
    where t.is_deleted=false
      and (${isManager(user)} or t.created_by=${user.id}::uuid)
      and (${!from} or t.created_at::date>=${from||'1970-01-01'}::date)
      and (${!to} or t.created_at::date<=${to||'9999-12-31'}::date)
    order by t.created_at desc,t.task_no desc,i.sort_order,i.id`;
  // Funding 2nd half: the strategy campaign was linked to «تقارير الحملات».
  const linked=await marketingStrategyDraftsReady(sql) && rows.length ? new Set((await sql<any[]>`select distinct l.product_id::text as id
    from marketing.strategy_campaign_links link join marketing.work_plan_items l on l.id=link.line_id
    join marketing.work_plans p on p.id=l.plan_id where l.is_deleted=false and p.is_deleted=false
      and coalesce(to_jsonb(link)->>'creative_pending','false')<>'true'
      and l.product_id=any(${rows.map(row=>String(row.id))}::uuid[])`).map(row=>row.id)) : new Set<string>();
  for(const row of rows as any[])row.campaign_linked=linked.has(String(row.id));
  const grouped=new Map<string,StrategyTrackingLinkRow[]>();
  for(const row of rows)grouped.set(String(row.task_id),[...(grouped.get(String(row.task_id))||[]),row]);
  const tracking=[...grouped.values()].map(items=>calculateIdeaTracking(
    String(items[0].task_id),String(items[0].task_no),String(items[0].created_at),
    items[0].source as StrategyMarker,items as StrategyAssignedItem[]));
  return {ok:true,rows:tracking};
}

/** Add one Keywords product through the existing approved-product contract.
 * The internal task satisfies historical plan-item foreign keys but is hidden
 * from task execution, receipt calendar and strategy idea tracking. */
async function createManualKeywordsProduct(sql: Sql, user: SessionUser) {
  if (!canAddManualKeywordsProduct(user)) throw new Error(W.denied);
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    await tx`select pg_advisory_xact_lock(hashtext('mzj:manual_keywords_product')::bigint)`;
    const [existing] = await tx<any[]>`select i.id::text as id from marketing.work_items i
      join marketing.work_tasks t on t.id=i.task_id
      where t.task_no=${MANUAL_KEYWORDS_TASK_NO} and t.is_deleted=false limit 1`;
    if (existing) return { ok:true, id:existing.id, existed:true, message:W.saved };
    const [kind] = await tx<any[]>`select id::text as id from marketing.campaign_types
      where is_active=true order by name,id limit 1`;
    const [department] = await tx<any[]>`select id::text as id from marketing.departments
      where is_active=true order by name,id limit 1`;
    if (!kind || !department) throw new Error('يجب تفعيل تصنيف تكليف وقسم في إعدادات التسويق أولًا');
    const available = await tx<WorkFormat[]>`select pt.id::text,pt.platform_id::text,pt.name,pt.width,pt.height,
      p.name as platform_name,p.code as platform_code
      from marketing.platform_post_types pt join marketing.platforms p on p.id=pt.platform_id and p.is_active=true
      where pt.is_active=true order by p.name,pt.name,pt.id`;
    // Keywords have no file payload; keep the legacy format/media contract
    // intact so campaign budgets, platform types and preparation all validate.
    const formats = available.filter(format => supportsWorkMedia('image',format.name));
    if (!formats.length || formats.length > 150) throw new Error(W.selectFormats);
    const [reservation] = await tx<any[]>`insert into marketing.work_reservations(request_key,created_by)
      values(${randomUUID()}::uuid,${user.id}::uuid) returning id::text,task_number`;
    await tx`insert into marketing.work_tasks(id,task_number,task_no,name,type_id,created_by,status,completed_at)
      values(${reservation.id}::uuid,${reservation.task_number},${MANUAL_KEYWORDS_TASK_NO},
        ${MANUAL_KEYWORDS_NAME},${kind.id}::uuid,${user.id}::uuid,'completed',now())`;
    const [product] = await tx<any[]>`insert into marketing.work_items
      (task_id,client_key,department_id,assigned_to,media_kind,idea_name,idea,formats,due_on,status,
       submitted_at,approved_at,approved_by,sort_order)
      values(${reservation.id}::uuid,${randomUUID()}::uuid,${department.id}::uuid,${user.id}::uuid,
        'image',${MANUAL_KEYWORDS_NAME},${MANUAL_KEYWORDS_NAME},${tx.json(formats)},
        (now() at time zone 'Asia/Riyadh')::date,'approved',now(),now(),${user.id}::uuid,0)
      returning id::text`;
    await history(tx,user,reservation.id,product.id,'manual_product_created','',{
      source:'marketing',manualKind:'keywords',name:MANUAL_KEYWORDS_NAME
    });
    await tx`update marketing.work_reservations set used_at=now() where id=${reservation.id}::uuid`;
    return {ok:true,id:product.id,existed:false,message:W.saved};
  });
}

async function products(sql: Sql, user: SessionUser) {
  if (!hasPermission(user, 'marketing.products.view') && !hasPermission(user, 'marketing.publish_prep.view')) throw new Error(W.denied);
  const scopes = departmentScope(user);
  const rows = await sql<any[]>`select i.*,i.due_on::text,t.task_no,t.name as task_name,i.approved_at as released_at,
    (select min(l.scheduled_on)::text from marketing.work_plan_items l
      join marketing.work_plans p on p.id=l.plan_id
      where l.product_id=i.id and l.is_deleted=false and p.is_deleted=false and p.kind='agenda') as publish_on,
    coalesce((select h.data->>'explanation' from marketing.work_history h where h.item_id=i.id
      and h.action in ('created','edited') and h.data ? 'explanation'
      order by h.created_at desc,h.id desc limit 1),'') as explanation,
    coalesce(d.name,'') as department_name,coalesce(u.full_name,'') as assignee_name,requirement.requirement_number,
    coalesce((select jsonb_agg(jsonb_build_object('id',f.id::text,'name',f.original_name,'mime_type',f.mime_type,'file_size',f.file_size,
      'category',j.category,'format_id',j.format_id,'status',f.status,'order_index',j.order_index) order by j.order_index,j.id)
      from marketing.work_item_files j join marketing.files f on f.id=j.file_id
      where j.item_id=i.id and j.category='final' and f.status='ready'),'[]'::jsonb) as files
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
    left join marketing.departments d on d.id=i.department_id left join core.departments cd on cd.id=i.department_id
    left join core.users u on u.id=i.assigned_to
    left join lateral (select numbered.requirement_number from (
      select candidate.id,row_number() over(order by candidate.sort_order,candidate.created_at,candidate.id)::int as requirement_number
      from marketing.work_items candidate where candidate.task_id=i.task_id
    ) numbered where numbered.id=i.id) requirement on true
    where t.is_deleted=false and i.status='approved' and (${productManager(user)} or ${isManager(user)} or
      i.assigned_to=${user.id}::uuid or t.created_by=${user.id}::uuid or cd.code=any(${scopes}::text[]) or
      t.task_no='MANUAL-KEYWORDS')
    order by i.approved_at desc,i.created_at desc,i.id desc`;
  const identities=await strategyProductIdentities(sql,[...new Set(rows.map(row=>String(row.task_id)))]);
  // Strategy flow adds category + order code (رقم الطلب) for the product pickers only.
  // A photographer's approved requirement appears on the Products page with its Drive link; it is never offered when building an agenda or campaign.
  const isCaptureProduct=(row:any)=>row.delivery_mode==='drive_link'&&Boolean(row.capture_url);
  return decorateStrategyProducts(sql, rows.filter(row=>isManualKeywordsProduct(row.task_no) || isCaptureProduct(row) || finalCoverage(row as WorkItem)).map(row=>({...row,
    capture_product:isCaptureProduct(row),
    manual_product:isManualKeywordsProduct(row.task_no),
    idea_code:identities.get(String(row.id))?.ideaCode||'',
    statement:isManualKeywordsProduct(row.task_no) ? MANUAL_KEYWORDS_NAME : `${row.task_name} - ${row.media_kind==='video'?W.video:W.image}`})));
}
/** Product for an agenda/campaign row. Native products must be approved with
 * final files (unchanged). Strategy requirements may be scheduled before
 * execution; their preparation/publication still waits for approved files. */
async function planProduct(db: any, user: SessionUser, itemId: string) {
  try { return await productVisible(db, user, itemId); }
  catch (error) {
    if (!(error instanceof Error) || error.message !== W.productUnavailable) throw error;
    const pending = await strategyPendingProduct(db, user, itemId, { productManager: productManager(user), manager: isManager(user), departments: departmentScope(user) });
    if (!pending) throw error;
    return pending;
  }
}
async function productVisible(db: any, user: SessionUser, itemId: string, allowPlanReviewer = false, anyStatus = false) {
  const scopes = departmentScope(user);
  const selectedPlanReviewer = allowPlanReviewer && await canReviewPlan(db as Sql,user);
  const [row] = await db`select i.*,i.due_on::text,t.name as task_name,t.task_no,t.status as task_status,t.completed_at,
    u.full_name as assignee_name,d.name as department_name from marketing.work_items i
    join marketing.work_tasks t on t.id=i.task_id left join core.users u on u.id=i.assigned_to
    left join marketing.departments d on d.id=i.department_id left join core.departments cd on cd.id=d.id
    where i.id=${itemId}::uuid and (${anyStatus}::boolean or i.status='approved') and t.is_deleted=false and (
      ${productManager(user)} or ${isManager(user)} or i.assigned_to=${user.id}::uuid or t.created_by=${user.id}::uuid or cd.code=any(${scopes}::text[]) or
      (t.task_no='MANUAL-KEYWORDS' and ${hasPermission(user, 'marketing.products.view') || hasPermission(user, 'marketing.publish_prep.view')}) or
      (${selectedPlanReviewer} and exists(select 1 from marketing.work_plan_items pl join marketing.work_plans wp on wp.id=pl.plan_id
        where pl.product_id=i.id and pl.is_deleted=false and wp.is_deleted=false and wp.review_status in ('publishing','published'))))`;
  if (!row) throw new Error(W.productUnavailable);
  const orderedItems = await loadItems(db, row.task_id);
  const itemIndex = orderedItems.findIndex(entry => entry.id === itemId);
  const item = orderedItems[itemIndex];
  if (!item || (!isManualKeywordsProduct(row.task_no) && !finalCoverage(item))) throw new Error(W.productUnavailable);
  return { ...row, ...item, manual_product:isManualKeywordsProduct(row.task_no), requirement_number:itemIndex + 1, files: item.files.filter(file => file.category === 'final'), actions: undefined, pending_uploads: undefined };
}
/** Product-level publishing preparation is independent of agenda/financing dates.
 * The draft does not create schedules, publish content or change approved files.
 * Creating an agenda/campaign snapshots its caption and hashtags into each line.
 */
async function productDrafts(sql: Sql, products: Row[]) {
  const productIds = products.map(product => String(product.id));
  if (!productIds.length) return [];
  return sql<any[]>`select product_id::text,format_ids,caption,hashtags,updated_at
    from marketing.work_product_drafts where product_id=any(${productIds}::uuid[])`;
}

async function saveProductDraft(sql: Sql, user: SessionUser, body: Row) {
  requirePermission(user, 'marketing.publish_prep.manage');
  const productId = id(body.productId);
  const product = await productVisible(sql, user, productId);
  const formats = list(product.formats) as WorkFormat[];
  const selected = [...new Set(list(body.formatIds).map(v => id(v)))];
  if (!selected.length || selected.some(formatId => !formats.some(format => format.id === formatId))) {
    throw new Error(W.selectFormats);
  }
  const caption = text(body.caption, 10000), hashtags = text(body.hashtags, 3000);
  await sql`insert into marketing.work_product_drafts(product_id,format_ids,caption,hashtags,updated_by,updated_at)
    values(${productId}::uuid,${sql.json(selected)},${caption},${hashtags},${user.id}::uuid,now())
    on conflict(product_id) do update set format_ids=excluded.format_ids,caption=excluded.caption,
      hashtags=excluded.hashtags,updated_by=excluded.updated_by,updated_at=now()`;
  return { ok: true, id: productId, message: W.saved };
}

async function planReviewerTableReady(sql: Sql) {
  const [row] = await sql<{ present: boolean }[]>`select to_regclass('marketing.work_plan_reviewers') is not null as present`;
  return Boolean(row?.present);
}
async function planReviewerIds(sql: Sql): Promise<string[]> {
  if (!(await planReviewerTableReady(sql))) return [];
  const rows = await sql<{ user_id: string }[]>`select rr.user_id::text from marketing.work_plan_reviewers rr
    join core.users u on u.id=rr.user_id and u.is_active=true and coalesce(u.is_archived,false)=false
    join core.user_systems us on us.user_id=u.id and us.system_code='marketing' and us.is_enabled=true
    order by rr.slot`;
  return rows.map(row => row.user_id);
}
async function canReviewPlan(sql: Sql, user: SessionUser) {
  return (await planReviewerIds(sql)).includes(user.id);
}
async function planReviewersSettings(sql: Sql, user: SessionUser) {
  if (!hasPermission(user,'settings.marketing.view') && !hasPermission(user,'settings.marketing.manage') && !hasPermission(user,'platform.superadmin')) throw new Error(W.denied);
  const canManage = hasPermission(user,'settings.marketing.manage') || hasPermission(user,'platform.superadmin');
  const migrationRequired = !(await planReviewerTableReady(sql));
  const [reviewers, options] = await Promise.all([
    migrationRequired ? Promise.resolve([]) : sql<any[]>`select rr.slot,rr.user_id::text,coalesce(u.full_name,'') as name,u.email
      from marketing.work_plan_reviewers rr join core.users u on u.id=rr.user_id order by rr.slot`,
    canManage ? sql<any[]>`select u.id::text,coalesce(u.full_name,'') as name,u.email
      from core.users u join core.user_systems us on us.user_id=u.id
      where us.system_code='marketing' and us.is_enabled=true and u.is_active=true
        and coalesce(u.is_archived,false)=false order by u.full_name,u.id` : Promise.resolve([])
  ]);
  return { ok:true, migrationRequired, canManage, reviewers, options };
}
async function savePlanReviewers(sql: Sql, user: SessionUser, body: Row) {
  if (!hasPermission(user,'settings.marketing.manage') && !hasPermission(user,'platform.superadmin')) throw new Error(W.denied);
  if (!(await planReviewerTableReady(sql))) throw new Error('\u062d\u062f\u0651\u062b \u0642\u0627\u0639\u062f\u0629 \u0628\u064a\u0627\u0646\u0627\u062a \u0627\u0644\u062a\u0633\u0648\u064a\u0642 \u0623\u0648\u0644\u064b\u0627');
  const selected = list(body.userIds).map(id);
  if (selected.length !== 2 || new Set(selected).size !== 2) throw new Error(W.invalid);
  return sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    await tx`lock table marketing.work_plan_reviewers in exclusive mode`;
    const valid = await tx<any[]>`select u.id::text from core.users u
      join core.user_systems us on us.user_id=u.id
      where u.id=any(${selected}::uuid[]) and u.is_active=true and coalesce(u.is_archived,false)=false
        and us.system_code='marketing' and us.is_enabled=true`;
    if (valid.length !== 2) throw new Error(W.denied);
    await tx`delete from marketing.work_plan_reviewers`;
    for (let slot=0;slot<2;slot++) await tx`insert into marketing.work_plan_reviewers(slot,user_id,updated_by)
      values(${slot+1},${selected[slot]}::uuid,${user.id}::uuid)`;
    return { ok:true, message:W.saved };
  });
}
async function notifyPlanDecision(sql: Sql, user: SessionUser, planId: string, decision: string, creatorId: string, planName: string, note = '') {
  const audience = decision === 'submitted' ? await planReviewerIds(sql) : [creatorId];
  if (!audience.length) return;
  const title = decision === 'revision'
    ? '\u062a\u0645 \u0625\u0631\u0633\u0627\u0644 \u0637\u0644\u0628 \u0627\u0644\u062a\u0639\u062f\u064a\u0644 \u0625\u0644\u0649 \u0645\u0646\u0634\u0626 \u0627\u0644\u062d\u0645\u0644\u0629 \u0623\u0648 \u0627\u0644\u0623\u062c\u0646\u062f\u0629'
    : decision === 'submitted' ? '\u062a\u0645 \u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u062a\u0639\u062f\u064a\u0644\u0627\u062a \u0644\u0644\u0645\u0631\u0627\u062c\u0639\u0629'
    : '\u062a\u0645 \u0627\u0639\u062a\u0645\u0627\u062f \u0627\u0644\u062d\u0645\u0644\u0629 \u0623\u0648 \u0627\u0644\u0623\u062c\u0646\u062f\u0629';
  await createNotification({ systemCode:'marketing',eventType:`workflow.plan.${decision}`,
    title: `${title}: ${planName}`,body:note,entityType:'marketing_work_plan',entityId:planId,
    actionUrl:`/marketing?plan=${encodeURIComponent(planId)}`,
    actorId:user.id,actorName:user.fullName,audienceUserIds:audience,
    severity:decision==='revision'?'warning':decision==='approved'?'success':'info',
    dedupeKey:`marketing-plan:${decision}:${randomUUID()}`
  }).catch(error => console.error('Marketing plan notification failed',error));
}
function publishedLink(value: unknown): string {
  const url = text(value, 2000);
  if (!url) return '';
  try { const parsed = new URL(url); if (['https:', 'http:'].includes(parsed.protocol) && parsed.hostname && !parsed.username && !parsed.password) return parsed.toString(); }
  catch { /* Invalid links cannot mark a publication complete. */ }
  throw new Error('رابط المنشور يجب أن يكون رابط HTTP أو HTTPS صحيحًا');
}
async function saveItemCopy(sql: Sql, body: Row, user: SessionUser) {
  const itemId = id(body.itemId);
  const item = await visibleItem(sql, user, itemId);
  if (item.assigned_to !== user.id && !canManageItemFormats(user)) throw new Error(W.denied);
  const caption = text(body.caption, 10000), hashtags = text(body.hashtags, 3000);
  await sql`update marketing.work_items set caption=${caption},hashtags=${hashtags},updated_at=now() where id=${itemId}::uuid`;
  return { ok: true, message: W.saved };
}
/** Persist funding metadata without changing publish dates, budget or approval.
 * Called only by the creator through the funding editor. */
async function persistPlanFundingWindow(tx: Sql, planId: string, fundingFrom: string, fundingTo: string) {
  const changed = await tx`update marketing.campaigns set
    payload=case when ${fundingTo}='' then
      jsonb_set(coalesce(payload,'{}'::jsonb),'{fundingFrom}',to_jsonb(${fundingFrom}::text)) - 'fundingTo'
    else jsonb_set(jsonb_set(coalesce(payload,'{}'::jsonb),'{fundingFrom}',to_jsonb(${fundingFrom}::text)),'{fundingTo}',to_jsonb(${fundingTo}::text)) end,
    updated_at=now() where id=${planId}::uuid and is_deleted=false returning id`;
  if (!changed.length) throw new Error(W.notFound);
}
function validFundingWindow(fundingFrom: string, fundingTo: string) {
  return isWorkDate(fundingFrom) && (!fundingTo || (isWorkDate(fundingTo) && fundingFrom <= fundingTo));
}
async function changePlanReview(sql: Sql, user: SessionUser, body: Row) {
  const planId = id(body.planId), action = text(body.decision, 24), note = text(body.note, 10000);
  const categoryId = body.categoryId ? id(body.categoryId) : null;
  const categoryName = text(body.categoryName, 100).replace(/[\r\n\t]+/g, ' ').trim();
  if (body.updateFunding === true) throw new Error(W.denied);
  // Custom category labels are stored with the review text; existing category UUIDs keep their native storage.
  // This preserves old records and avoids a database migration solely for a free-text note type.
  const revisionNote = action === 'revision' && categoryName && !categoryId
    ? `نوع الملاحظة: ${categoryName}\n${note}` : note;
  const auditedNote = revisionNote;
  if (!['revision','submitted','approved'].includes(action)) throw new Error(W.invalid);
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    const [plan] = await tx<any[]>`select * from marketing.work_plans where id=${planId}::uuid and is_deleted=false for update`;
    if (!plan) throw new Error(W.notFound);
    if (!(await planLines(tx as unknown as Sql, user, planId)).length) throw new Error(W.denied);
    if (plan.activated_at) throw new Error('تم تفعيل النشر بالفعل؛ لا يمكن تغيير قرار المراجعة');
    if (action === 'revision') {
      if (!(await canReviewPlan(tx as unknown as Sql,user)) || !['in_progress','submitted'].includes(plan.review_status) || !note) throw new Error('ملاحظة التعديل مطلوبة، ويجب أن يكون الجدول بانتظار المراجعة');
      if (categoryId) { const [category] = await tx<any[]>`select id from marketing.work_review_categories where id=${categoryId}::uuid and is_active=true`; if (!category) throw new Error(W.invalid); }
    } else if (action === 'approved') {
      if (!(await canReviewPlan(tx as unknown as Sql,user)) || !['in_progress','submitted'].includes(plan.review_status)) throw new Error(W.denied);
      // An edited campaign may add a new platform after its first draft.
      // Do not approve it until every CURRENT platform has at least one goal.
      // Historical already-approved campaigns are never rewritten by this rule.
      if (plan.kind === 'campaign') {
        const livePlatforms = await tx<{ platform_id: string }[]>`select distinct pt.platform_id::text as platform_id
          from marketing.work_plan_items item join marketing.platform_post_types pt on pt.id=item.post_type_id
          where item.plan_id=${planId}::uuid and item.is_deleted=false`;
        const [campaign] = await tx<{ platform_goals: Array<{ platformId: string; goals: Array<{ name: string }> }> | null }[]>`
          select payload->'platformGoals' as platform_goals from marketing.campaigns
          where id=${planId}::uuid and is_deleted=false`;
        const selectedGoals = Array.isArray(campaign?.platform_goals) ? campaign.platform_goals : [];
        if (!livePlatforms.length || livePlatforms.some(platform => !selectedGoals.some(row =>
          row.platformId === platform.platform_id && Array.isArray(row.goals) && row.goals.some(goal => String(goal?.name || '').trim())))) {
          throw new Error('لا يمكن اعتماد الحملة قبل اختيار هدف واحد على الأقل لكل منصة مستخدمة. افتح «تحديد أهداف منصات الحملة» ثم احفظ الأهداف.');
        }
      }
    } else if (plan.created_by !== user.id || !['in_progress','revision'].includes(plan.review_status)) throw new Error(W.denied);
    // A dated revision changes the canonical executor deadlines only when
    // the reviewer explicitly approves the plan, never on submit/revision.
    if (action === 'approved') await applyApprovedPlanExecutorDates(tx as unknown as Sql, user, planId);
    const status = action === 'approved' ? 'publishing' : action === 'submitted' ? 'submitted' : 'revision';
    await tx`update marketing.work_plans set review_status=${status},review_note=${action === 'revision' ? auditedNote : plan.review_note},
      review_revision=review_revision+${action === 'revision' ? 1 : 0},review_note_category_id=${action === 'revision' ? categoryId : plan.review_note_category_id}::uuid,reviewed_by=${user.id}::uuid,
      reviewed_at=now(),updated_at=now() where id=${planId}::uuid`;
    await tx`insert into marketing.work_plan_reviews(plan_id,action,note,category_id,actor_id,actor_name)
      values(${planId}::uuid,${action},${auditedNote},${action === 'revision' ? categoryId : null}::uuid,${user.id}::uuid,${user.fullName})`;
    return { ok:true, message:W.saved, creatorId:String(plan.created_by), planName:String(plan.name) };
  });
  await notifyPlanDecision(sql,user,planId,action,result.creatorId,result.planName,action==='revision'?note:'').catch(error => console.error('Marketing plan notification lookup failed',error));
  return { ok:true,message:result.message };
}
async function approvePlanExecutorDateChanges(sql: Sql, user: SessionUser, body: Row) {
  const planId = id(body.planId);
  if (!(await canReviewPlan(sql, user))) throw new Error(W.denied);
  const changed = await sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    const [plan] = await tx<any[]>`select id,review_status,is_deleted
      from marketing.work_plans where id=${planId}::uuid for update`;
    if (!plan || plan.is_deleted) throw new Error(W.notFound);
    // A submitted or revision plan must go through the ordinary plan review,
    // including its goals, permissions and revision checks.
    if (!['publishing','published'].includes(plan.review_status))
      throw new Error('اعتماد تواريخ المنفذين متاح هنا بعد اعتماد الأجندة أو الحملة فقط.');
    return applyApprovedPlanExecutorDates(tx as unknown as Sql, user, planId);
  });
  return { ok: true, changed, message: changed
    ? `تم اعتماد تعديل ${changed} من تواريخ المنفذين وتحديث التكليفات الأصلية.`
    : 'لا توجد تعديلات تواريخ معلقة للاعتماد.' };
}

/** `draftRevision` is set only by the strategy draft flow (a draft reopened from «مطلوب تعديل»):
 * the draft editor's permission check replaces the creator check, the plan must be in revision,
 * and the draft's goals and funding / agenda window are saved in the SAME transaction. */
async function updatePlanRows(sql: Sql, user: SessionUser, body: Row, opts: { draftRevision?: boolean } = {}) {
  const planId = id(body.planId), incoming = list(body.entries);
  if (!incoming.length || incoming.length > 500) throw new Error(W.requiredFields);
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    const [plan] = await tx<any[]>`select * from marketing.work_plans where id=${planId}::uuid and is_deleted=false for update`;
    if (!plan || plan.activated_at || (opts.draftRevision
      ? plan.review_status !== 'revision'
      : plan.created_by !== user.id || !['in_progress','revision','submitted'].includes(plan.review_status))) throw new Error(W.denied);
    const old = await tx<any[]>`select id::text,product_id::text,post_type_id::text,scheduled_on::text,
      manual_post_url,manual_published_on::text from marketing.work_plan_items
      where plan_id=${planId}::uuid and is_deleted=false for update`;
    const oldIds = new Set(old.map(line => String(line.id)));
    const existingLines = new Map(old.map(line => [String(line.id),line]));
    const linked = await tx<any[]>`select 1 from marketing.work_publish_targets target join marketing.work_plan_items l on l.id=target.line_id where l.plan_id=${planId}::uuid limit 1`;
    if (linked.length) throw new Error('تم تجهيز منشورات لهذا الجدول؛ لا يمكن تغيير المنتجات بعد التجهيز. تواصل مع مدير النظام لمراجعة الجدولة أولًا.');
    const kept = new Set<string>(), unique = new Set<string>();
    const rows: { id: string; productId: string; postTypeId: string; date: string; budget: number }[] = [];
    for (const entry of incoming) {
      const lineId = entry.id ? id(entry.id) : '';
      if (lineId && (!oldIds.has(lineId) || kept.has(lineId))) throw new Error(W.invalid);
      if (lineId) kept.add(lineId);
      const productId = id(entry.productId), postTypeId = id(entry.postTypeId), date = text(entry.date,10);
      if (!isWorkDate(date)) throw new Error(W.dateInvalid);
      const product = await planProduct(tx, user, productId);
      await validateFormats(tx, product.media_kind, [postTypeId]);
      const budget = plan.kind === 'campaign' ? Number(entry.budget) : 0;
      if (!Number.isFinite(budget) || budget < 0 || budget > 100000000 || Math.abs(budget * 100 - Math.round(budget * 100)) > 0.000001) throw new Error(W.invalid);
      const key = `${date}:${productId}:${postTypeId}`;
      if (unique.has(key)) throw new Error('نفس المنتج والمنصة ونوع النشر والتاريخ مكرر');
      unique.add(key);
      // A published URL is an immutable business record. The editor may change
      // only budget on such a line; never detach its URL from its product,
      // platform/post type or original planned date. An orphaned historical
      // publication date is also protected until the original URL is restored.
      const previous = lineId ? existingLines.get(lineId) : null;
      if (previous && (String(previous.manual_post_url || '').trim() || previous.manual_published_on) &&
        (String(previous.product_id) !== productId || String(previous.post_type_id) !== postTypeId ||
          workDate(previous.scheduled_on) !== date)) {
        throw new Error('لا يمكن تغيير المنتج أو المنصة أو تاريخ النشر لسطر نُشر بالفعل. رابط المنشور وتاريخه محفوظان؛ يمكن تعديل الميزانية فقط.');
      }
      rows.push({ id:lineId, productId, postTypeId, date, budget });
    }
    for (const row of rows) {
      if (row.id) await tx`update marketing.work_plan_items set product_id=${row.productId}::uuid,post_type_id=${row.postTypeId}::uuid,
        scheduled_on=${row.date}::date,budget_amount=${row.budget},
        caption=case when product_id is distinct from ${row.productId}::uuid then
          coalesce((select nullif(d.caption,'') from marketing.work_product_drafts d where d.product_id=${row.productId}::uuid),
            (select caption from marketing.work_items where id=${row.productId}::uuid),'') else caption end,
        hashtags=case when product_id is distinct from ${row.productId}::uuid then
          coalesce((select nullif(d.hashtags,'') from marketing.work_product_drafts d where d.product_id=${row.productId}::uuid),
            (select hashtags from marketing.work_items where id=${row.productId}::uuid),'') else hashtags end,
        version=version+1,updated_at=now() where id=${row.id}::uuid`;
      // Existing manual_post_url/manual_published_on are NEVER reset here.
      else await tx`insert into marketing.work_plan_items(plan_id,product_id,post_type_id,scheduled_on,budget_amount,caption,hashtags)
        select ${planId}::uuid,${row.productId}::uuid,${row.postTypeId}::uuid,${row.date}::date,${row.budget},
          case when coalesce(draft.caption,'')<>'' then draft.caption else coalesce(item.caption,'') end,
        case when coalesce(draft.hashtags,'')<>'' then draft.hashtags else coalesce(item.hashtags,'') end
        from marketing.work_items item left join marketing.work_product_drafts draft on draft.product_id=item.id where item.id=${row.productId}::uuid`;
    }
    const removed = [...oldIds].filter(oldId => !kept.has(oldId));
    if (removed.some(lineId => { const line = existingLines.get(lineId); return !!(String(line?.manual_post_url || '').trim() || line?.manual_published_on); })) {
      throw new Error('لا يمكن حذف سطر سبق حفظ رابط نشره أو تاريخ نشره الفعلي؛ يجب الاحتفاظ بالسجل المنشور.');
    }
    if (removed.length) await tx`update marketing.work_plan_items set is_deleted=true,updated_at=now() where plan_id=${planId}::uuid and id=any(${removed}::uuid[])`;
    const dates = rows.map(row=>row.date).sort();
    if (opts.draftRevision) await applyDraftRevisionSettings(tx as unknown as Sql, planId, String(plan.kind), body);
    // Saving plan revisions also submits them for review atomically.  Do not
    // clear the latest review note or the append-only history.
    await tx`update marketing.work_plans set review_status='submitted',reviewed_by=${user.id}::uuid,
      reviewed_at=now(),updated_at=now() where id=${planId}::uuid`;
    await tx`insert into marketing.work_plan_reviews(plan_id,action,note,actor_id,actor_name)
      values(${planId}::uuid,'submitted','تم إرسال التعديلات للمراجعة تلقائيًا بعد الحفظ',${user.id}::uuid,${user.fullName})`;
    if (plan.kind === 'agenda') await tx`update marketing.agendas set
      publish_start=coalesce(nullif(payload->>'agendaFrom','')::date,${dates[0]}::date),
      publish_end=coalesce(nullif(payload->>'agendaTo','')::date,${dates.at(-1)}::date)
      where id=${planId}::uuid`;
    else await tx`update marketing.campaigns set publish_start=${dates[0]}::date,publish_end=${dates.at(-1)}::date where id=${planId}::uuid`;
    return { ok:true, message:W.saved, planName:String(plan.name) };
  });
  await notifyPlanDecision(sql,user,planId,'submitted',user.id,result.planName).catch(error => console.error('Marketing plan notification lookup failed',error));
  return {ok:true,message:result.message};
}
/** Goals + funding window (campaign) or publication window (agenda) of a draft being re-applied to its plan. */
async function applyDraftRevisionSettings(tx: Sql, planId: string, kind: string, body: Row) {
  if (kind === 'campaign') {
    const fundingFrom = text(body.fundingFrom, 10), fundingTo = text(body.fundingTo, 10);
    if (!validFundingWindow(fundingFrom, fundingTo)) throw new Error('حدد تاريخ التمويل من، ويجب ألا تكون النهاية قبل البداية.');
    await persistPlanFundingWindow(tx, planId, fundingFrom, fundingTo);
    const platforms = await tx<any[]>`select distinct pt.platform_id::text as id from marketing.work_plan_items item
      join marketing.platform_post_types pt on pt.id=item.post_type_id where item.plan_id=${planId}::uuid and item.is_deleted=false`;
    const platformGoals = await validateCampaignPlatformGoals(tx, body.platformGoals, platforms.map((row: any) => String(row.id)));
    await tx`update marketing.campaigns set payload=jsonb_set(coalesce(payload,'{}'::jsonb),'{platformGoals}',${tx.json(platformGoals)}::jsonb,true),updated_at=now()
      where id=${planId}::uuid and is_deleted=false`;
  } else {
    const agendaFrom = text(body.agendaFrom, 10), agendaTo = text(body.agendaTo, 10);
    if (!isWorkDate(agendaFrom) || !isWorkDate(agendaTo) || agendaFrom > agendaTo) throw new Error('حدد تاريخ نشر الأجندة من وإلى بشكل صحيح.');
    await tx`update marketing.agendas set
      payload=jsonb_set(jsonb_set(coalesce(payload,'{}'::jsonb),'{agendaFrom}',to_jsonb(${agendaFrom}::text)),'{agendaTo}',to_jsonb(${agendaTo}::text)),
      publish_start=${agendaFrom}::date,publish_end=${agendaTo}::date,month_key=${agendaFrom.slice(0,7)},updated_at=now() where id=${planId}::uuid`;
  }
}
/** A reopened draft keeps the plan's existing lines (and their links) when product + publish type are unchanged. */
async function revisePlanFromDraft(sql: Sql, user: SessionUser, body: Row) {
  const planId = id(body.planId);
  const old = await sql<any[]>`select id::text,product_id::text,post_type_id::text from marketing.work_plan_items
    where plan_id=${planId}::uuid and is_deleted=false order by scheduled_on,id`;
  const used = new Set<string>();
  const entries = list(body.entries).map(entry => {
    const match = old.find(line => !used.has(line.id) && line.product_id === String(entry.productId) && line.post_type_id === String(entry.postTypeId));
    if (match) used.add(match.id);
    return { ...entry, id: match?.id || '' };
  });
  return updatePlanRows(sql, user, { ...body, planId, entries }, { draftRevision: true });
}
async function savePlanPostUrl(sql: Sql, user: SessionUser, body: Row) {
  const lineId = id(body.lineId), url = publishedLink(body.url);
  // The first saved manual publication URL and Saudi publication date are final.
  // Never accept a browser date or allow a second save, edit or deletion.
  return sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    const [line] = await tx<any[]>`select l.id,l.plan_id,l.manual_post_url,l.manual_published_on,p.review_status,p.created_by,p.activated_at from marketing.work_plan_items l
      join marketing.work_plans p on p.id=l.plan_id where l.id=${lineId}::uuid and l.is_deleted=false and p.is_deleted=false for update of l`;
    if (!line || !['publishing','published'].includes(line.review_status)) throw new Error('لا يمكن تسجيل رابط النشر قبل اعتماد الحملة أو الأجندة');
    const visibleLine = (await planLines(tx as unknown as Sql,user,String(line.plan_id))).find(visible => visible.id === lineId);
    if (!visibleLine) throw new Error(W.denied);
    if (visibleLine.strategy_product_pending) throw new Error('بانتظار تسليم الملفات النهائية واعتمادها — لا يمكن تسجيل النشر قبل تنفيذ المنتج');
    if (line.created_by !== user.id && !(await canReviewPlan(tx as unknown as Sql,user)) && !hasPermission(user,'marketing.publish.now')) throw new Error(W.denied);
    // Locking the row above makes the first-save check atomic across devices.
    // A previously deleted legacy link is also locked if it has a first-save date.
    if (String(line.manual_post_url || '').trim() || line.manual_published_on) {
      throw new Error('تم حفظ رابط المنشور مسبقًا، ولا يمكن تعديله أو حذفه أو إضافة رابط آخر.');
    }
    if (!url) throw new Error('أدخل رابط المنشور الصحيح قبل الحفظ.');
    const [saved] = await tx<any[]>`update marketing.work_plan_items
      set manual_post_url=${url},
        manual_published_on=(now() at time zone 'Asia/Riyadh')::date,
        updated_at=now(),version=version+1
      where id=${lineId}::uuid and coalesce(manual_post_url,'')='' and manual_published_on is null
      returning manual_published_on::text as published_on`;
    if (!saved) throw new Error('الرابط محفوظ بالفعل؛ أعد تحميل بيانات المنشور.');
    await tx`insert into audit.activity_log(user_id,system_code,action,entity_type,entity_id,after_data)
      values(${user.id}::uuid,'marketing','work_save_plan_post_url','marketing_workflow',${lineId},
        ${tx.json({lineId,url,publishedOn:saved.published_on})})`;
    return { ok:true, publishedOn:saved?.published_on || null, message:W.saved };
  });
}

/** Link one or more campaign plan lines to a campaign-report entry.
 * Works for EVERY campaign — both native (created in marketing) and
 * strategy-flow — using the same strategy_campaign_links table (line_id PK).
 * linked_on is fixed to today (Saudi) so «نشر في الموعد» is decided by
 * comparing the actual link day with the planned publish date (scheduled_on):
 * same day or earlier = on time, later = late. Re-linking keeps that day and
 * only corrects the campaign identity. Requires the plan to be approved. */
async function savePrepCampaignLink(sql: Sql, user: SessionUser, body: Row) {
  const exceptionReason=campaignLinkExceptionReason(user,body.timingExceptionReason);
  const planId = id(body.planId);
  const lineIds = [...new Set(list(body.lineIds).map(id))];
  const platform = text(body.platform, 40).toLowerCase();
  const accountId = text(body.accountId, 180);
  const campaignId = text(body.campaignId, 180);
  const pendingCreative = body.pendingCreative === true;
  const pendingGroupFor = (lineId:string) => text(list(body.lineAssignments).find(row => id(row.lineId) === lineId)?.adGroupId,180);
  const rawAssignments = pendingCreative ? lineIds.map(lineId => ({ lineId, adGroupId:pendingGroupFor(lineId), adGroupName:'', adId:'' })) : list(body.lineAssignments).map(row => ({ lineId:id(row.lineId), adGroupId:text(row.adGroupId,180), adGroupName:text(row.adGroupName,300), adId:text(row.adId,180) }));
  if (!lineIds.length || lineIds.length > 500 || !platform || !accountId || !campaignId ||
      /[\u0000-\u001f]/.test(accountId + campaignId) || rawAssignments.length !== lineIds.length ||
      new Set(rawAssignments.map(row=>row.lineId)).size !== lineIds.length || lineIds.some(lineId=>!rawAssignments.some(row=>row.lineId===lineId))) throw new Error(W.invalid);
  if (!hasPermission(user, 'marketing.publish_prep.manage') && !(await canReviewPlan(sql, user))) throw new Error(W.denied);
  if (!(await marketingStrategyDraftsReady(sql))) throw new Error('حدّث قاعدة بيانات التسويق لتفعيل ربط النشر المباشر.');
  if (!(await marketingStrategyCampaignAdGroupLinksReady(sql))) throw new Error('حدّث قاعدة بيانات التسويق إلى schema-25 لتفعيل ربط مجموعات الإعلانات.');
  if (!(await marketingStrategyCampaignCreativeLinksReady(sql))) throw new Error('حدّث قاعدة بيانات التسويق إلى schema-26 لتفعيل ربط الكرييتيف بالمنشورات.');
  if (!(await marketingStrategyCampaignSharedAdsReady(sql))) throw new Error('حدّث قاعدة بيانات التسويق إلى schema-28 للسماح بربط الإعلان بأكثر من منشور.');
  const {verifyPublishCatalogAssignments,assertPublishCatalogLinePlatforms,verifyPendingCampaignLink}=await import('../_publish-campaign-catalog.js');
  const pendingLink = pendingCreative ? (await (await import('../_campaign-pending-link.js')).requirePendingCreativeReady(sql), await verifyPendingCampaignLink(sql,platform,accountId,campaignId,rawAssignments.map(row=>row.adGroupId))) : null;
  const {campaignName,assignments:verifiedAssignments}=pendingCreative ? {campaignName:pendingLink!.campaignName,assignments:[] as any[]} : await verifyPublishCatalogAssignments(sql,platform,accountId,campaignId,rawAssignments);
  const assignmentByLine=new Map(verifiedAssignments.map(row=>[row.lineId,row]));
  const today = saudiCalendarDay();
  return sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    const [plan] = await tx<any[]>`select p.id,p.kind,p.review_status,p.is_deleted
      from marketing.work_plans p where p.id=${planId}::uuid for update of p`;
    if (!plan || plan.is_deleted || plan.kind !== 'campaign') throw new Error(W.notFound);
    if (!['publishing', 'published'].includes(plan.review_status)) throw new Error('لا يمكن ربط الحملة بالنشر المباشر قبل اعتمادها');
    const valid = await tx<{id:string;platform_code:string;platform_name:string}[]>`select l.id::text,pf.code as platform_code,pf.name as platform_name
      from marketing.work_plan_items l left join marketing.platform_post_types pt on pt.id=l.post_type_id
      left join marketing.platforms pf on pf.id=pt.platform_id
      where l.plan_id=${planId}::uuid and l.is_deleted=false and l.id=any(${lineIds}::uuid[])`;
    if (valid.length !== lineIds.length) throw new Error(W.invalid);
    assertPublishCatalogLinePlatforms(platform,valid);
    if (pendingCreative) {
      const {savePendingCampaignLinks}=await import('../_campaign-pending-link.js');
      const saved=await savePendingCampaignLinks(tx,user,today,{platform,accountId,campaignId,campaignName},lineIds,new Map(rawAssignments.filter(row=>row.adGroupId).map(row=>[row.lineId,{id:row.adGroupId,name:pendingLink!.groupNames.get(row.adGroupId)||row.adGroupId}])));
      await tx`update marketing.work_plan_items set updated_at=now() where id=any(${saved}::uuid[])`;
      return { ok: true, excusedLineIds: [] as string[], pendingLineIds: saved, message: 'تم الربط المبدئي بالحملة؛ يلزم استكمال المجموعة والإعلان لاحقًا' };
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
    if (await (await import('../_marketing-workflow-schema.js')).marketingStrategyCampaignPendingCreativeReady(sql)) await (await import('../_campaign-pending-link.js')).clearPendingFlag(tx,lineIds);
    const excusedLineIds=await recordCampaignLinkExceptions(tx,user,exceptionReason,planId,{platform,accountId,campaignId},lineIds,false);
    await tx`update marketing.work_plan_items set updated_at=now() where id=any(${lineIds}::uuid[])`;
    return { ok: true, excusedLineIds, message: 'تم ربط الحملة بالنشر المباشر' };
  });
}

/** Repair a legacy record where a past revision cleared the URL but retained
 * the original first-published date. Do not fabricate a new date or overwrite
 * a live manual/provider URL. Restricted to configured reviewers/admins. */
async function restorePlanPostUrl(sql: Sql, user: SessionUser, body: Row) {
  const lineId = id(body.lineId), url = publishedLink(body.url);
  if (!url) throw new Error('أدخل رابط المنشور الأصلي الصحيح.');
  if (!(await canReviewPlan(sql,user)) && !canManagePublishControls(user)) throw new Error(W.denied);
  return sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    const [line] = await tx<any[]>`select l.id,l.plan_id,l.manual_post_url,l.manual_published_on::text as original_on,p.review_status
      from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
      where l.id=${lineId}::uuid and l.is_deleted=false and p.is_deleted=false for update of l`;
    if (!line || !['publishing','published'].includes(line.review_status) ||
      !line.original_on || String(line.manual_post_url || '').trim()) {
      throw new Error('استعادة الرابط متاحة فقط لسجل قديم فيه تاريخ نشر ثابت ورابط مفقود.');
    }
    const [provider] = await tx<any[]>`select 1 from marketing.work_publish_targets target
      join marketing.publish_schedule s on s.id=target.schedule_id
      where target.line_id=${lineId}::uuid and s.status='published' and nullif(s.publish_result->>'url','') is not null limit 1`;
    if (provider) throw new Error('يوجد رابط نشر أصلي بالفعل في سجل المنصة.');
    const [saved] = await tx<any[]>`update marketing.work_plan_items
      set manual_post_url=${url},updated_at=now(),version=version+1
      where id=${lineId}::uuid and coalesce(manual_post_url,'')='' and manual_published_on is not null returning id`;
    if (!saved) throw new Error('تغير سجل المنشور؛ حدّث الصفحة ثم أعد المحاولة.');
    await tx`insert into audit.activity_log(user_id,system_code,action,entity_type,entity_id,after_data)
      values(${user.id}::uuid,'marketing','work_restore_plan_post_url','marketing_workflow',${lineId},
        ${tx.json({lineId,url,publishedOn:line.original_on,recovered:true})})`;
    return {ok:true,publishedOn:line.original_on,message:'تمت استعادة الرابط الأصلي مع الاحتفاظ بتاريخ النشر المسجل سابقًا.'};
  });
}

/** Correct an ALREADY SAVED manual publication date. The first URL is immutable;
 * only the explicitly configured Marketing plan reviewers may correct the date.
 * Preserve the previous value and the reason in the central audit log atomically. */
async function correctPlanPublicationDate(sql: Sql, user: SessionUser, body: Row) {
  const lineId = id(body.lineId);
  const publishedOn = text(body.publishedOn, 10);
  const reason = text(body.reason, 500);
  if (!isWorkDate(publishedOn)) throw new Error('حدد تاريخ النشر الفعلي الصحيح.');
  if (reason.length < 5) throw new Error('اكتب سبب التصحيح بوضوح (5 أحرف على الأقل).');
  return sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    if (!(await canReviewPlan(tx as unknown as Sql, user))) throw new Error(W.denied);
    const [line] = await tx<any[]>`select l.id,l.plan_id,l.manual_post_url,l.manual_published_on::text as previous_on,p.review_status
      from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
      where l.id=${lineId}::uuid and l.is_deleted=false and p.is_deleted=false for update of l`;
    if (!line) throw new Error(W.notFound);
    if (!['publishing','published'].includes(line.review_status) || !String(line.manual_post_url || '').trim() || !line.previous_on)
      throw new Error('لا يمكن تصحيح التاريخ قبل حفظ رابط المنشور لأول مرة واعتماد الحملة أو الأجندة.');
    const previousOn = workDate(line.previous_on);
    if (previousOn === publishedOn) throw new Error('التاريخ الجديد مطابق لتاريخ النشر المسجل.');
    const [changed] = await tx<any[]>`update marketing.work_plan_items
      set manual_published_on=${publishedOn}::date,updated_at=now(),version=version+1
      where id=${lineId}::uuid and manual_published_on=${previousOn}::date
      returning manual_published_on::text as published_on`;
    if (!changed || workDate(changed.published_on) !== publishedOn) throw new Error('لم يتم تأكيد حفظ التاريخ المصحح؛ أعد تحميل البيانات.');
    await tx`insert into audit.activity_log(user_id,system_code,action,entity_type,entity_id,before_data,after_data)
      values(${user.id}::uuid,'marketing','work_correct_plan_published_on','marketing_work_plan_item',${lineId},
        ${tx.json({ planId:String(line.plan_id), publishedOn:previousOn })},
        ${tx.json({ planId:String(line.plan_id), publishedOn, reason, correctedBy:user.id })})`;
    return { ok:true, id:lineId, publishedOn, message:'تم تصحيح تاريخ النشر الفعلي وتسجيل سبب التعديل' };
  });
}

/** Change only the campaign funding window; leave publication scheduling,
 * budgets untouched. A creator correcting a revision resubmits for approval. */
async function updatePlanFunding(sql: Sql, user: SessionUser, body: Row) {
  const planId = id(body.planId);
  const fundingFrom = text(body.fundingFrom, 10), fundingTo = text(body.fundingTo, 10);
  if (!validFundingWindow(fundingFrom, fundingTo))
    throw new Error('حدد تاريخ التمويل من، ويجب ألا تكون النهاية قبل البداية.');
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    const [plan] = await tx<any[]>`select p.id,p.created_by,p.kind,p.name,p.review_status,p.activated_at,p.is_deleted from marketing.work_plans p
      where p.id=${planId}::uuid for update`;
    if (!plan || plan.kind !== 'campaign' || plan.is_deleted) throw new Error(W.notFound);
    if (plan.created_by !== user.id) throw new Error(W.denied);
    if (plan.activated_at && plan.review_status === 'revision') throw new Error(W.denied);
    await persistPlanFundingWindow(tx as unknown as Sql, planId, fundingFrom, fundingTo);
    if (plan.review_status === 'revision') {
      await tx`update marketing.work_plans set review_status='submitted',reviewed_by=${user.id}::uuid,
        reviewed_at=now(),updated_at=now() where id=${planId}::uuid`;
      await tx`insert into marketing.work_plan_reviews(plan_id,action,note,actor_id,actor_name)
        values(${planId}::uuid,'submitted','',${user.id}::uuid,${user.fullName})`;
    } else await tx`update marketing.work_plans set updated_at=now() where id=${planId}::uuid`;
    return { ok:true, fundingFrom, fundingTo, message:W.saved,
      resubmitted:plan.review_status==='revision', planName:String(plan.name) };
  });
  if (result.resubmitted) await notifyPlanDecision(sql,user,planId,'submitted',user.id,result.planName).catch(error => console.error('Marketing plan notification lookup failed',error));
  return { ok:true, fundingFrom, fundingTo, message:result.message, resubmitted:result.resubmitted };
}

/** Agenda publication period is independent of the dates of individual posts.
 * Only its creator can edit it; a requested revision is re-submitted automatically. */
async function updatePlanAgendaWindow(sql: Sql, user: SessionUser, body: Row) {
  const planId = id(body.planId);
  const agendaFrom = text(body.agendaFrom, 10), agendaTo = text(body.agendaTo, 10);
  if (!isWorkDate(agendaFrom) || !isWorkDate(agendaTo) || agendaFrom > agendaTo)
    throw new Error('حدد تاريخ نشر الأجندة من وإلى بشكل صحيح.');
  const result = await sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    const [plan] = await tx<any[]>`select id,created_by,kind,name,review_status,activated_at,is_deleted
      from marketing.work_plans where id=${planId}::uuid for update`;
    if (!plan || plan.kind !== 'agenda' || plan.is_deleted) throw new Error(W.notFound);
    if (plan.created_by !== user.id) throw new Error(W.denied);
    if (plan.activated_at) throw new Error('لا يمكن تغيير فترة الأجندة بعد تفعيل النشر.');
    // The distinct per-post dates remain intact, even if the creator plans
    // to move those dates in a following table revision.
    const [saved] = await tx<any[]>`update marketing.agendas set
      payload=jsonb_set(jsonb_set(coalesce(payload,'{}'::jsonb),'{agendaFrom}',to_jsonb(${agendaFrom}::text)),'{agendaTo}',to_jsonb(${agendaTo}::text)),
      publish_start=${agendaFrom}::date,publish_end=${agendaTo}::date,
      month_key=${agendaFrom.slice(0,7)},updated_at=now() where id=${planId}::uuid returning id`;
    if (!saved) throw new Error(W.notFound);
    if (plan.review_status === 'revision') {
      await tx`update marketing.work_plans set review_status='submitted',reviewed_by=${user.id}::uuid,
        reviewed_at=now(),updated_at=now() where id=${planId}::uuid`;
      await tx`insert into marketing.work_plan_reviews(plan_id,action,note,actor_id,actor_name)
        values(${planId}::uuid,'submitted','تم تحديث فترة نشر الأجندة وإعادة إرسالها للمراجعة',${user.id}::uuid,${user.fullName})`;
    } else await tx`update marketing.work_plans set updated_at=now() where id=${planId}::uuid`;
    return { ok:true, agendaFrom, agendaTo, resubmitted:plan.review_status==='revision', planName:String(plan.name) };
  });
  if (result.resubmitted) await notifyPlanDecision(sql,user,planId,'submitted',user.id,result.planName).catch(error => console.error('Marketing agenda window notification failed',error));
  return { ok:true, agendaFrom, agendaTo, resubmitted:result.resubmitted, message:W.saved };
}

/** `reserved` is used only by the strategy draft flow: the draft shows its
 * AGD-/CMP- code from creation, and the resulting plan keeps the same code.
 * Native callers omit it and keep the original numbering loop unchanged. */
async function createPlan(sql: Sql, body: Row, user: SessionUser, reserved?: { planNumber: string; planNo: string }) {
  const kind = body.kind === 'agenda' || body.kind === 'campaign' ? body.kind : null;
  if (!kind) throw new Error(W.invalid);
  requirePermission(user, kind === 'agenda' ? 'marketing.agenda.create' : 'marketing.campaign.create');
  requirePermission(user, 'marketing.products.view');
  const requestKey = id(body.requestKey), entries = list(body.entries);
  const fundingFrom = text(body.fundingFrom, 10), fundingTo = text(body.fundingTo, 10);
  const agendaFrom = text(body.agendaFrom, 10), agendaTo = text(body.agendaTo, 10);
  const hasAgendaWindow = body.agendaFrom !== undefined || body.agendaTo !== undefined;
  if (kind === 'agenda' && hasAgendaWindow && (!isWorkDate(agendaFrom) || !isWorkDate(agendaTo) || agendaFrom > agendaTo))
    throw new Error('حدد تاريخ نشر الأجندة من وإلى، ويجب ألا تكون النهاية قبل البداية.');
  // New composer always sends both dates. Historical API consumers which
  // predate this field remain supported and produce an intentionally open-ended
  // funding window; no artificial end date is created for old campaigns.
  const hasFundingPeriod = body.fundingFrom !== undefined || body.fundingTo !== undefined;
  if (kind === 'campaign' && hasFundingPeriod && (!isWorkDate(fundingFrom) || !isWorkDate(fundingTo) || fundingFrom > fundingTo))
    throw new Error('حدد تاريخ التمويل من وإلى، ويجب أن تكون النهاية بعد البداية أو مساوية لها.');
  if (!entries.length || entries.length > 500) throw new Error(W.requiredFields);
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    await tx`select pg_advisory_xact_lock(hashtext(${`work-plan:${user.id}:${requestKey}`}))`;
    const [existing] = await tx<any[]>`select id from marketing.work_plans where created_by=${user.id}::uuid and request_key=${requestKey}::uuid`;
    if (existing) return { ok: true, id: existing.id, message: W.saved };
    const normalized: { productId: string; date: string; postTypeId: string; budget: number; platformId: string }[] = [];
    const seen = new Set<string>(), usedProducts = new Set<string>();
    // New composers submit exactly one product per row with several selected
    // platforms. Old clients may still send the original flat plan entries.
    // Both paths persist ordinary work_plan_items (one per publish platform),
    // without migrations or changes to existing publication/CRM adapters.
    const grouped = entries.every(entry => Array.isArray(entry?.platforms));
    if (!grouped && entries.some(entry => Array.isArray(entry?.platforms))) throw new Error(W.invalid);
    for (const entry of entries) {
      const productId = id(entry.productId), date = text(entry.date, 10);
      if (!isWorkDate(date)) throw new Error(W.dateInvalid);
      if (kind === 'agenda' && hasAgendaWindow && (date < agendaFrom || date > agendaTo))
        throw new Error('موعد المنشور خارج فترة نشر الأجندة.');
      if (grouped && usedProducts.has(productId)) {
        throw new Error('المطلوب / المنتج مكرر داخل نفس الحملة أو الأجندة. اختر مطلوبًا مختلفًا لكل يوم.');
      }
      usedProducts.add(productId);
      const product = await planProduct(tx, user, productId);
      if (grouped) {
        const platforms = list(entry.platforms);
        if (!platforms.length || platforms.length > 50) throw new Error(W.requiredFields);
        const requested = platforms.flatMap(platform => {
          // Current clients send an explicit amount per (platform, post type).
          // Legacy grouped clients can still send their first-type-only budget.
          const explicitPostTypes = Array.isArray(platform.postTypes) ? list(platform.postTypes) : null;
          const types = explicitPostTypes ?? (list(platform.postTypeIds).length ? list(platform.postTypeIds) : [platform.postTypeId]);
          if (!types.length) throw new Error(W.selectFormats);
          return types.map((selected: any, index: number) => ({
            platformId: id(platform.platformId),
            postTypeId: id(explicitPostTypes ? selected.postTypeId : selected),
            rawBudget: explicitPostTypes ? selected.budget : index === 0 ? platform.budget : 0,
            firstOfPlatform: index === 0,
          }));
        });
        const ids = requested.map(platform => platform.postTypeId);
        const formats = await validateFormats(tx, product.media_kind, ids);
        const formatById = new Map(formats.map(format => [format.id, format]));
        const selectedPlatforms = new Set<string>();
        for (const platform of requested) {
          if (platform.firstOfPlatform && selectedPlatforms.has(platform.platformId)) throw new Error('لا يمكن تكرار نفس المنصة للمطلوب الواحد.');
          if (platform.firstOfPlatform) selectedPlatforms.add(platform.platformId);
          if (formatById.get(platform.postTypeId)?.platform_id !== platform.platformId) throw new Error(W.selectFormats);
          if (kind === 'campaign' && (platform.rawBudget === '' || platform.rawBudget == null)) throw new Error('أدخل ميزانية مستقلة لكل نوع نشر داخل المنصة.');
          const budget = kind === 'campaign' ? Number(platform.rawBudget) : 0;
          if (!Number.isFinite(budget) || budget < 0 || budget > 100000000 || Math.abs(budget * 100 - Math.round(budget * 100)) > 0.000001) throw new Error(W.invalid);
          const key = `${date}:${productId}:${platform.postTypeId}`;
          if (seen.has(key)) throw new Error('نفس المنتج والمنصة ونوع النشر والتاريخ مكرر في الجدول');
          seen.add(key);
          normalized.push({ productId, date, postTypeId: platform.postTypeId, budget, platformId:platform.platformId });
        }
      } else {
        // Backward-compatible single-post-type payload from older deployments.
        const postTypeId = id(entry.postTypeId);
        const budget = kind === 'campaign' ? Number(entry.budget) : 0;
        if (!Number.isFinite(budget) || budget < 0 || budget > 100000000 || Math.round(budget * 100) / 100 !== budget) throw new Error(W.invalid);
        const verified = await validateFormats(tx, product.media_kind, [postTypeId]);
        const key = `${date}:${productId}:${postTypeId}`;
        if (seen.has(key)) throw new Error('نفس المنتج والمنصة ونوع النشر والتاريخ مكرر في الجدول');
        seen.add(key);
        normalized.push({ productId, date, postTypeId, budget, platformId:String(verified[0].platform_id) });
      }
      if (normalized.length > 500) throw new Error('الحد الأقصى 500 موعد نشر داخل الحملة أو الأجندة.');
    }
    const platformGoals = kind==='campaign'
      ? await validateCampaignPlatformGoals(tx,body.platformGoals,[...new Set(normalized.map(entry=>entry.platformId))]) : [];
    let seq: any, planNo = '';
    if (reserved) {
      if (!reserved.planNo.startsWith(kind === 'agenda' ? 'AGD-' : 'CMP-')) throw new Error(W.invalid);
      seq = { value: reserved.planNumber }; planNo = reserved.planNo;
      const [collision] = await tx<any[]>`select 1 from marketing.work_plans where plan_no=${planNo} limit 1`;
      if (collision) throw new Error(W.conflict);
    } else do {
      [seq] = await tx<any[]>`select nextval('marketing.work_plan_number_seq')::text as value`;
      planNo = `${kind === 'agenda' ? 'AGD' : 'CMP'}-${String(seq.value).padStart(6, '0')}`;
      const [collision] = await tx<any[]>`select 1 from marketing.campaigns where campaign_code=${planNo} union all select 1 from marketing.work_plans where plan_no=${planNo} limit 1`;
      if (!collision) break;
    } while (true);
    const planId = randomUUID();
    const name = text(body.name, 250) || `${kind === 'agenda' ? W.agenda : W.campaign} ${planNo}`;
    const dates = normalized.map(e => e.date).sort(), start = dates[0], end = dates.at(-1)!;
    const agendaStart = kind === 'agenda' && hasAgendaWindow ? agendaFrom : start;
    const agendaEnd = kind === 'agenda' && hasAgendaWindow ? agendaTo : end;
    await tx`insert into marketing.work_plans(id,request_key,plan_number,plan_no,kind,name,created_by)
      values(${planId}::uuid,${requestKey}::uuid,${seq.value},${planNo},${kind},${name},${user.id}::uuid)`;
    // Native records are publication adapters, not the old creation workflow.
    // They preserve existing post -> engagement -> CRM relationships.
    const payload = tx.json({ workflowVersion: 2, workflowPlanId: planId,
      ...(kind === 'campaign' ? { platformGoals, ...(hasFundingPeriod ? { fundingFrom, fundingTo } : {}) } : {}),
      ...(kind === 'agenda' && hasAgendaWindow ? { agendaFrom, agendaTo } : {}) });
    if (kind === 'agenda') await tx`insert into marketing.agendas(id,name,month_key,publish_start,publish_end,status,payload,progress,created_by)
      values(${planId}::uuid,${name},${agendaStart.slice(0, 7)},${agendaStart}::date,${agendaEnd}::date,'publishing',${payload},100,${user.id}::uuid)`;
    else await tx`insert into marketing.campaigns(id,campaign_code,name,campaign_date,publish_start,publish_end,status,payload,progress,created_by)
      values(${planId}::uuid,${planNo},${name},current_date,${start}::date,${end}::date,'publishing',${payload},100,${user.id}::uuid)`;
    for (const entry of normalized) await tx`insert into marketing.work_plan_items(plan_id,product_id,scheduled_on,post_type_id,budget_amount,caption,hashtags)
      select ${planId}::uuid,${entry.productId}::uuid,${entry.date}::date,${entry.postTypeId}::uuid,${entry.budget},
        case when coalesce(draft.caption,'')<>'' then draft.caption else coalesce(item.caption,'') end,
        case when coalesce(draft.hashtags,'')<>'' then draft.hashtags else coalesce(item.hashtags,'') end
      from marketing.work_items item left join marketing.work_product_drafts draft
        on draft.product_id=item.id where item.id=${entry.productId}::uuid`;
    return { ok: true, id: planId, planNo, message: W.saved };
  });
}
/**
 * Strategy agenda candidates are real approved Marketing products. Historical
 * strategy task assignments establish an immutable ideaCode -> clientKey link.
 * No independent "publication draft" database and no unapproved files.
 */
export async function listStrategyApprovedProducts(sql: Sql, user: SessionUser) {
  requirePermission(user, 'marketing.products.view');
  const approved=await products(sql,user);
  const ownIds=[...new Set(approved.map(product=>String(product.task_id)))];
  const owned=ownIds.length?await sql<any[]>`select id::text from marketing.work_tasks where id=any(${ownIds}::uuid[]) and created_by=${user.id}::uuid`:[];
  const ownedTasks=new Set(owned.map(row=>String(row.id)));
  const identities=await strategyProductIdentities(sql,ownIds);
  const sourceByProduct=new Map(approved.filter(product=>ownedTasks.has(String(product.task_id))&&identities.has(String(product.id)))
    .map(product=>[String(product.id),identities.get(String(product.id))!]));
  if (!sourceByProduct.size) return {ok:true,products:[] as any[]};
  // Native products() enforces approval status, final format coverage and scope.
  const sourceProducts=approved.filter(product=>sourceByProduct.has(String(product.id)));
  const ids=sourceProducts.map(product=>String(product.id));
  const planned=ids.length ? await sql<any[]>`
    select line.product_id::text as product_id,line.scheduled_on::text as scheduled_on,
      line.post_type_id::text as post_type_id,post_type.platform_id::text as platform_id,
      plan.id::text as agenda_id,plan.plan_no,plan.kind
    from marketing.work_plan_items line
    join marketing.work_plans plan on plan.id=line.plan_id
    join marketing.platform_post_types post_type on post_type.id=line.post_type_id
    where line.product_id=any(${ids}::uuid[])
      and line.is_deleted=false and plan.is_deleted=false
    order by line.scheduled_on,plan.id` : [];
  const scheduleByProduct=new Map<string,any[]>();
  for(const row of planned){
    scheduleByProduct.set(row.product_id,[...(scheduleByProduct.get(row.product_id)||[]),{
      date:row.scheduled_on,postTypeId:row.post_type_id,platformId:row.platform_id,
      agendaId:row.agenda_id,agendaNo:row.plan_no,kind:row.kind
    }]);
  }
  return {ok:true,products:sourceProducts.map(product=>{
    const source=sourceByProduct.get(String(product.id))!;
    const formats=Array.isArray(product.formats)?product.formats:[];
    return {
      productId:String(product.id),ideaCode:source.ideaCode,sourcePlanId:source.sourcePlanId,
      taskNo:String(product.task_no||''),taskName:String(product.task_name||''),
      ideaName:String(product.idea_name||''),assigneeName:String(product.assignee_name||''),
      mediaKind:product.media_kind,dueOn:String(product.due_on||'').slice(0,10),
      approvedAt:product.approved_at||product.released_at||null,
      formats:formats.map((format:WorkFormat)=>({
        id:String(format.id),platformId:String(format.platform_id),platformName:String(format.platform_name||''),
        platformCode:String(format.platform_code||''),name:String(format.name||''),
        width:format.width??null,height:format.height??null
      })),
      captionReady:Boolean(String(product.caption||'').trim()),
      hashtagsReady:Boolean(String(product.hashtags||'').trim()),
      scheduled:scheduleByProduct.get(String(product.id))||[]
    };
  })};
}

export type StrategyAgendaInput = {
  requestKey:string; sourcePlanId:string; name:string; agendaFrom:string; agendaTo:string;
  entries:Array<{ideaCode:string;productId:string;date:string;
    platforms:Array<{platformId:string;postTypes:Array<{postTypeId:string;budget:number}>}>}>;
};
/**
 * Always use native createPlan() and changePlanReview() so that all existing
 * agenda permissions, notifications, approvals and publication hooks apply.
 * A repeated request key recovers the same agenda and review submission.
 */
export async function createStrategyWorkflowAgenda(sql:Sql,input:StrategyAgendaInput,user:SessionUser) {
  requirePermission(user,'marketing.agenda.create');
  requirePermission(user,'marketing.products.view');
  const [existing]=await sql<any[]>`
    select id::text,plan_no,review_status,name from marketing.work_plans
    where created_by=${user.id}::uuid and request_key=${input.requestKey}::uuid
      and kind='agenda' and is_deleted=false`;
  if (existing) {
    if (existing.review_status==='in_progress' || existing.review_status==='revision')
      await changePlanReview(sql,user,{planId:existing.id,decision:'submitted',note:''});
    return {ok:true,id:existing.id,planNo:existing.plan_no,
      reviewStatus:existing.review_status==='in_progress'||existing.review_status==='revision'?'submitted':existing.review_status,
      name:existing.name,existed:true};
  }
  if (!isWorkDate(input.agendaFrom)||!isWorkDate(input.agendaTo)||input.agendaFrom>input.agendaTo ||
      input.agendaFrom<saudiCalendarDay()) throw Error('حدد فترة نشر تبدأ من اليوم أو بعده');
  if (!input.entries.length||input.entries.length>80) throw Error('حدد من 1 إلى 80 منتجًا معتمدًا');
  const productsResult=await listStrategyApprovedProducts(sql,user);
  const byId=new Map(productsResult.products.map((item:any)=>[item.productId,item]));
  const selected=new Set<string>();
  for(const entry of input.entries) {
    const product:any=byId.get(entry.productId);
    if(!product||product.sourcePlanId!==input.sourcePlanId||product.ideaCode!==entry.ideaCode)
      throw Error('المنتج غير معتمد أو لا يتبع استراتيجية المحتوى الحالية');
    if(selected.has(entry.productId))throw Error('لا يمكن تكرار المنتج في نفس الأجندة');
    selected.add(entry.productId);
    const released=product.approvedAt?new Intl.DateTimeFormat('en-CA',{
      timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'
    }).format(new Date(product.approvedAt)):'';
    if (!isWorkDate(entry.date)||entry.date<input.agendaFrom||entry.date>input.agendaTo ||
       entry.date<product.dueOn||(released&&entry.date<released))
       throw Error('تاريخ نشر غير مناسب لجاهزية المنتج: '+product.ideaName);
    if(product.scheduled.length)throw Error('المنتج مرتبط بالفعل بأجندة أو حملة قائمة: '+product.ideaName);
    if(!entry.platforms.length||entry.platforms.length>15)throw Error('اختر منصة نشر واحدة على الأقل');
    const uniquePlatforms=new Set<string>();
    for(const platform of entry.platforms){
      if(uniquePlatforms.has(platform.platformId))throw Error('لا تكرر نفس المنصة للمنتج الواحد');
      uniquePlatforms.add(platform.platformId);
      if(!platform.postTypes.length)throw Error('اختر نوع نشر مناسبًا لكل منصة');
      const selectedTypes=new Set<string>();
      for(const type of platform.postTypes) {
        if(selectedTypes.has(type.postTypeId))throw Error('نوع النشر مكرر');
        selectedTypes.add(type.postTypeId);
        if(!product.formats.some((format:any)=>format.id===type.postTypeId&&format.platformId===platform.platformId))
          throw Error('نوع النشر غير مطابق للمقاسات النهائية المعتمدة: '+product.ideaName);
      }
    }
  }
  const result=await createPlan(sql,{
    requestKey:input.requestKey,kind:'agenda',name:input.name,
    agendaFrom:input.agendaFrom,agendaTo:input.agendaTo,
    entries:input.entries.map(entry=>({
      date:entry.date,productId:entry.productId,platforms:entry.platforms
    }))
  },user);
  // Native createPlan uses an in_progress review state; submit automatically.
  // No separate Strategy publishing draft is written or left in Firestore.
  await changePlanReview(sql,user,{planId:result.id,decision:'submitted',note:''});
  return {...result,reviewStatus:'submitted',name:input.name,existed:false};
}

/** Same save as the «حفظ الكابشن والهاشتاج» button (strategy plans, before files are delivered); used by the manager's caption approval. */
export async function saveAgentLineCopy(sql: Sql, user: SessionUser, body: Record<string, unknown>) {
  return saveStrategyLineCopy(sql, user, body, planLines);
}
/** Same saves as «حفظ رابط المنشور نهائيًا» and the reset after a verified non-publication; used by the manager's approved publish fixes. */
export async function saveAgentPostUrl(sql: Sql, user: SessionUser, body: Record<string, unknown>) {
  return savePlanPostUrl(sql, user, body);
}
export async function resetAgentStuckPublication(sql: Sql, user: SessionUser, body: Record<string, unknown>) {
  return resetPublicationAfterCheck(sql, user, { ...body, confirmedNotPublished: true });
}
async function planLines(sql: Sql, user: SessionUser, planId = '', lineId = '') {
  const scopes = departmentScope(user);
  const planReviewer = await canReviewPlan(sql,user);
  const rows = await sql<any[]>`select l.*,l.scheduled_on::text,p.plan_no,p.kind,p.name,p.created_at,p.created_at as plan_created_at,p.created_by,coalesce(creator.full_name,'') as creator_name,p.activated_at,p.review_status,p.review_note,p.review_revision,
    approval.actor_name as approved_by_name,approval.created_at as approved_at,
    pt.name as post_type_name,pf.id::text as platform_id,pf.name as platform_name,pf.code as platform_code,
    camp.payload->'platformGoals' as campaign_platform_goals,
    i.idea_name,i.idea as product_idea,i.media_kind,t.task_no,t.name as task_name,
    coalesce(assignee.full_name,'') as assignee_name,requirement.requirement_number,
    (select a.after_data->>'url' from audit.activity_log a where a.system_code='marketing'
       and a.action in ('work_save_plan_post_url','work_restore_plan_post_url')
       and a.entity_id=l.id::text and coalesce(l.manual_post_url,'')='' and l.manual_published_on is not null
       and nullif(a.after_data->>'url','') is not null
       order by a.created_at desc,a.id desc limit 1) as audited_manual_post_url,
    nullif(camp.payload->>'fundingFrom','') as funding_from,nullif(camp.payload->>'fundingTo','') as funding_to,
    coalesce(nullif(ag.payload->>'agendaFrom',''),ag.publish_start::text) as agenda_from,
    coalesce(nullif(ag.payload->>'agendaTo',''),ag.publish_end::text) as agenda_to,
    (select count(*)::int from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status<>'cancelled') as prepared_count,
    -- A post is content-prepared when its source product has any persisted
    -- READY final file, plus saved caption and hashtags (checked in the shared
    -- checklist). An approved product may have a few final output sizes while
    -- its agenda contains many platform/post-type rows. Do not mistake this
    -- many-to-one mapping for a missing final file. Exact format/media checks
    -- remain in the actual publishing/asset-selection path, not this badge.
    exists(select 1 from marketing.work_item_files final_attachment
      join marketing.files media on media.id=final_attachment.file_id
      where final_attachment.item_id=l.product_id
        and final_attachment.category='final' and media.status='ready'
    ) as final_file_ready,
    (select count(*)::int from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status='published') as published_count,
    (select count(*)::int from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status='scheduled') as scheduled_count,
    (select s.publish_result->>'url' from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id
      where target.line_id=l.id and s.status='published' and nullif(s.publish_result->>'url','') is not null order by s.published_at desc nulls last limit 1) as provider_post_url,
    (select (s.published_at at time zone 'Asia/Riyadh')::date::text from marketing.work_publish_targets target
      join marketing.publish_schedule s on s.id=target.schedule_id
      where target.line_id=l.id and s.status='published' and s.published_at is not null
        and nullif(s.publish_result->>'url','') is not null order by s.published_at desc limit 1) as provider_published_on,
    (select count(*)::int from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status in('failed','verification_required')) as failed_count,
    (select coalesce(s.publish_options->>'autoPublish','')='true' from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status<>'cancelled' order by s.created_at limit 1) as auto_publish_on,
    (select coalesce(s.publish_options->>'manualOnly','')='true' from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status<>'cancelled' order by s.created_at limit 1) as auto_manual_only,
    (select s.publish_options->>'publishTime' from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status<>'cancelled' order by s.created_at limit 1) as auto_publish_time,
    (select s.status from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status<>'cancelled' order by s.created_at limit 1) as target_status,
    (select s.id::text from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status<>'cancelled' order by s.created_at limit 1) as target_schedule_id
    from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
    left join core.users creator on creator.id=p.created_by
    left join lateral (select r.actor_name,r.created_at from marketing.work_plan_reviews r
      where r.plan_id=p.id and r.action='approved' order by r.created_at desc,r.id desc limit 1) approval on true
    join marketing.work_items i on i.id=l.product_id join marketing.work_tasks t on t.id=i.task_id
    left join core.users assignee on assignee.id=i.assigned_to
    left join lateral (select numbered.requirement_number from (
      select candidate.id,row_number() over(order by candidate.sort_order,candidate.created_at,candidate.id)::int as requirement_number
      from marketing.work_items candidate where candidate.task_id=i.task_id
    ) numbered where numbered.id=i.id) requirement on true
    left join core.departments d on d.id=i.department_id
    left join marketing.platform_post_types pt on pt.id=l.post_type_id
    left join marketing.platforms pf on pf.id=pt.platform_id
    left join marketing.campaigns camp on camp.id=p.id and p.kind='campaign' and camp.is_deleted=false
    left join marketing.agendas ag on ag.id=p.id and p.kind='agenda'
    where t.is_deleted=false and p.is_deleted=false and l.is_deleted=false and (${planId}='' or p.id=nullif(${planId},'')::uuid)
      and (${lineId}='' or l.id=nullif(${lineId},'')::uuid)
      and (p.kind<>'campaign' or exists (
        select 1 from marketing.campaigns campaign
        where campaign.id=p.id and campaign.is_deleted=false
      )) and (
      ${productManager(user)} or ${isManager(user)} or ${planReviewer} or p.created_by=${user.id}::uuid or i.assigned_to=${user.id}::uuid or d.code=any(${scopes}::text[]))
    order by l.scheduled_on,p.created_at desc,l.id`;
  const todayInSaudiArabia = saudiCalendarDay();
  // Strategy-flow campaign lines add funding-date timing; native lines unchanged.
  const decorated = await decorateStrategyPlanLines(sql, rows.map(row => {
    const manual_post_url = String(row.manual_post_url || row.audited_manual_post_url || '').trim();
    const effective_post_url = String(manual_post_url || row.provider_post_url || '').trim();
    // Publication requires only a persisted post URL, never caption/hashtags.
    const published_ready = !!effective_post_url;
    // A manual post link takes precedence over an automatic URL. Its actual
    // date is fixed on the FIRST manual URL save, using the Saudi date.
    const published_on = manual_post_url ? (row.manual_published_on ? workDate(row.manual_published_on) : null) : row.provider_published_on;
    const publication_timing = classifyWorkPublicationTiming(
      workDate(row.scheduled_on), published_ready, published_on, todayInSaudiArabia);
    return { ...row, can_reschedule_agenda_ideas: canRescheduleAgendaIdeas(row, user, planReviewer), manual_post_url, effective_post_url, published_ready, published_on, publication_timing,
      missing_persisted_url: !String(row.manual_post_url || '').trim() && !!row.manual_published_on,
      manual_published_on: row.manual_published_on ? workDate(row.manual_published_on) : null,
      status: row.review_status === 'publishing' && published_ready ? 'published' :
        row.review_status !== 'publishing' ? row.review_status :
        row.failed_count ? 'failed' : row.scheduled_count ? 'scheduled' : 'publishing' };
  }));
  return decorateNativeCampaignLinks(sql, decorated, todayInSaudiArabia);
}

/** Attach the campaign-report link + on-time timing to NATIVE campaign lines
 * (those not produced by the strategy flow, which decorateStrategyPlanLines
 * leaves untouched). The link lives in the shared strategy_campaign_links
 * table keyed by line_id, so it applies to every campaign. On-time is decided
 * by comparing the link day with the planned publish date (scheduled_on). */
async function decorateNativeCampaignLinks(sql: Sql, rows: any[], today: string) {
  const nativeIds = rows.filter(row => row.kind === 'campaign' && !row.strategy_draft_id).map(row => String(row.id));
  // The strategy_campaign_links table ships with the strategy schema, so probe
  // readiness before querying it — on an un-migrated install it does not exist.
  if (!nativeIds.length || !(await marketingStrategyDraftsReady(sql))) return rows;
  const groupsReady=await marketingStrategyCampaignAdGroupLinksReady(sql);
  const creativeReady=await marketingStrategyCampaignCreativeLinksReady(sql);
  const links = creativeReady
    ? await sql<any[]>`select line_id::text,platform,account_id,campaign_id,campaign_name,ad_group_id,ad_group_name,ad_id,ad_name,creative_id,linked_on::text,
        coalesce(to_jsonb(strategy_campaign_links)->>'creative_pending','false')='true' as creative_pending
        from marketing.strategy_campaign_links where line_id=any(${nativeIds}::uuid[])`
    : groupsReady
      ? await sql<any[]>`select line_id::text,platform,account_id,campaign_id,campaign_name,ad_group_id,ad_group_name,null::text as ad_id,null::text as ad_name,null::text as creative_id,linked_on::text
          from marketing.strategy_campaign_links where line_id=any(${nativeIds}::uuid[])`
      : await sql<any[]>`select line_id::text,platform,account_id,campaign_id,campaign_name,null::text as ad_group_id,null::text as ad_group_name,null::text as ad_id,null::text as ad_name,null::text as creative_id,linked_on::text
          from marketing.strategy_campaign_links where line_id=any(${nativeIds}::uuid[])`;
  if (!links.length) return rows;
  const exceptions=await campaignLinkExceptions(sql,links.map(row=>row.line_id));
  const byLine = new Map(links.map(row => [row.line_id, row]));
  const pendingNative=links.filter(row=>row.creative_pending).map(row=>row.line_id);
  const readyWithAds=pendingNative.length ? await (await import('../_publish-campaign-catalog.js')).pendingLinksWithAds(sql,pendingNative) : new Set<string>();
  return rows.map(row => {
    const link = byLine.get(String(row.id));
    if (!link) return row;
    const pendingCreative = Boolean(link.creative_pending);
    const linkedOn = String(link.linked_on || '').slice(0, 10) || null;
    const timing=classifyWorkPublicationTiming(workDate(row.scheduled_on),true,linkedOn,today);
    const exceptionReason=timing==='late'?exceptions.get(String(row.id)):undefined;
    return { ...row,
      strategy_campaign_link: { platform: link.platform, accountId: link.account_id,
        campaignId: link.campaign_id, campaignName: link.campaign_name,
        adGroupId: link.ad_group_id || null, adGroupName: link.ad_group_name || null, adId:link.ad_id||null, adName:link.ad_name||null, creativeId:link.creative_id||null, linkedOn, ...(pendingCreative ? { pendingCreative: true, catalogHasAds: readyWithAds.has(String(row.id)) } : {}) },
      published_ready: !pendingCreative,
      published_on: linkedOn,
      publication_timing: exceptionReason ? 'excused' : timing,campaign_link_exception_reason:exceptionReason||null,
      status: row.review_status === 'publishing' && !pendingCreative ? 'published' : row.status };
  });
}

/** Remove a single agenda/campaign, never its source products or task. When
 * a provider publication exists, retain the audit/FK graph and soft-delete
 * only the plan; for a draft with no provider targets remove plan rows fully. */
async function deleteWorkflowPlan(sql: Sql, user: SessionUser, planId: string) {
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const [plan] = await tx<any[]>`select id,kind,name,created_by,plan_no,review_status from marketing.work_plans
      where id=${planId}::uuid and is_deleted=false for update`;
    if (!plan || !['campaign','agenda'].includes(plan.kind)) throw new Error(W.notFound);
    if (!canDeletePlan(user,plan.kind)) throw new Error(W.denied);
    // Logged first, inside the same transaction: a hard delete removes the plan and its draft, the log stays.
    const [planDraft] = (await tx<any[]>`select to_regclass('marketing.strategy_plan_drafts') is not null as ready`)[0]?.ready
      ? await tx<any[]>`select id::text from marketing.strategy_plan_drafts where work_plan_id=${planId}::uuid limit 1` : [];
    await logPlanLifecycle(tx, user, { event: 'plan_deleted', kind: String(plan.kind), planName: String(plan.name), planNo: plan.plan_no, planId, draftId: planDraft?.id,
      data: { statusBefore: String(plan.review_status || '') } });
    const [inFlight] = await tx<any[]>`select 1 from marketing.work_plan_items l
      join marketing.work_publish_targets target on target.line_id=l.id
      join marketing.publish_schedule s on s.id=target.schedule_id
      where l.plan_id=${planId}::uuid and s.status in ('processing','verification_required') limit 1`;
    if (inFlight) throw new Error('هناك نشر جارٍ أو يحتاج للتحقق؛ انتظر انتهاء العملية قبل حذف الجدول');
    const [hasTargets] = await tx<any[]>`select 1 from marketing.work_publish_targets target
      join marketing.work_plan_items l on l.id=target.line_id where l.plan_id=${planId}::uuid limit 1`;
    const [hasAdapterReferences] = await tx<any[]>`select 1 where
      exists(select 1 from marketing.tasks where (campaign_id=${planId}::uuid or agenda_id=${planId}::uuid))
      or exists(select 1 from marketing.creatives where (campaign_id=${planId}::uuid or agenda_id=${planId}::uuid))
      or exists(select 1 from marketing.publish_schedule where source_id=${planId}::uuid) limit 1`;
    if (hasTargets || hasAdapterReferences) {
      // Provider-linked records are immutable evidence for reporting and CRM.
      await tx`update marketing.publish_schedule s set status='cancelled',updated_at=now()
        where s.id in (select target.schedule_id from marketing.work_publish_targets target
          join marketing.work_plan_items l on l.id=target.line_id where l.plan_id=${planId}::uuid)
          and s.status in ('waiting','failed')`;
      await tx`update marketing.work_plan_items set is_deleted=true,updated_at=now()
        where plan_id=${planId}::uuid and is_deleted=false`;
      await tx`update marketing.work_plans set is_deleted=true,deleted_at=now(),
        deleted_by=${user.id}::uuid,activated_at=null,updated_at=now() where id=${planId}::uuid`;
      if (plan.kind === 'campaign') await tx`update marketing.campaigns set is_deleted=true,updated_at=now() where id=${planId}::uuid`;
      else await tx`update marketing.agendas set status='archived',archived_at=coalesce(archived_at,now()),
        archived_by=${user.id}::uuid,updated_at=now() where id=${planId}::uuid`;
      return { ok:true,id:planId,message:'تم حذف الجدول من النظام، مع الاحتفاظ بسجل النشر المرتبط بالمنصات' };
    }
    // Trial plans with no provider targets can be deleted completely, including
    // review notes and manually entered post URLs. Source products remain.
    await tx`delete from marketing.work_plan_reviews where plan_id=${planId}::uuid`;
    await tx`delete from marketing.work_plan_items where plan_id=${planId}::uuid`;
    // The strategy draft that became this plan points at it (strategy_plan_drafts.work_plan_id has no cascade): remove it with its entries,
    // otherwise deleting a plan that was created from a draft fails on that foreign key. Its ideas stay untouched.
    await tx`delete from marketing.strategy_plan_drafts where work_plan_id=${planId}::uuid`;
    if (plan.kind === 'campaign') await tx`delete from marketing.campaigns where id=${planId}::uuid`;
    else await tx`delete from marketing.agendas where id=${planId}::uuid`;
    await tx`delete from marketing.work_plans where id=${planId}::uuid`;
    return { ok:true,id:planId,message:'تم حذف الحملة أو الأجندة التجريبية نهائيًا دون حذف المنتجات والتاسكات' };
  });
}
async function publisherRatingTableReady(sql: Sql) {
  const [row] = await sql<{ present: boolean }[]>`select to_regclass('marketing.plan_publisher_ratings') is not null as present`;
  return Boolean(row?.present);
}
async function publisherRatingFor(sql: Sql, planId: string) {
  if (!(await publisherRatingTableReady(sql))) return { migrationRequired: true, rating: null };
  const [rating] = await sql<any[]>`select scores,percentage::float8 as percentage,rated_by_name,updated_at from marketing.plan_publisher_ratings where plan_id=${planId}::uuid`;
  return { migrationRequired: false, rating: rating || null };
}
/** «تقييم منفذ النشر»: only a plan reviewer, only after the agenda/campaign is approved (publishing or published). */
async function savePlanPublisherRating(sql: Sql, user: SessionUser, body: Row) {
  const planId = id(body.planId);
  if (!(await canReviewPlan(sql, user))) throw new Error(W.denied);
  if (!(await publisherRatingTableReady(sql))) throw new Error('يلزم تشغيل ملف تحديث تقييم منفذ النشر أولًا');
  const [plan] = await sql<any[]>`select kind,review_status from marketing.work_plans where id=${planId}::uuid`;
  if (!plan) throw new Error(W.notFound);
  if (!['publishing', 'published'].includes(plan.review_status)) throw new Error('التقييم متاح بعد اعتماد الحملة أو الأجندة');
  const kind = plan.kind === 'campaign' ? 'campaign' : 'agenda';
  const input = body.scores && typeof body.scores === 'object' ? body.scores as Record<string, unknown> : {};
  const allowed = new Set<string>(publisherCriteria(kind).map(criterion => criterion.key));
  if (Object.keys(input).some(key => !allowed.has(key))) throw new Error('بند تقييم غير صالح');
  const scores: PublisherScores = {};
  for (const criterion of publisherCriteria(kind)) {
    const value = input[criterion.key];
    if (value === null || value === undefined || value === '') continue;
    if (!isPublisherScore(value)) throw new Error('درجة كل بند يجب أن تكون من 0 إلى 3');
    scores[criterion.key] = value;
  }
  const result = publisherRatingResult(kind, scores);
  await sql`insert into marketing.plan_publisher_ratings(plan_id,scores,percentage,rated_by,rated_by_name)
    values(${planId}::uuid,${sql.json(scores as any)},${result.percentage},${user.id}::uuid,${user.fullName || ''})
    on conflict(plan_id) do update set scores=excluded.scores,percentage=excluded.percentage,
      rated_by=excluded.rated_by,rated_by_name=excluded.rated_by_name,updated_at=now()`;
  return { ok: true, percentage: result.percentage, message: W.saved };
}
async function planDetails(sql: Sql, user: SessionUser, planId: string) {
  const lines = await planLines(sql, user, planId);
  if (!lines.length) throw new Error(W.notFound);
  const [plan] = await sql<any[]>`select p.id::text,p.plan_no,p.name,p.kind,p.created_by::text,p.created_at,p.review_status,p.review_note,p.review_note_category_id,p.review_revision,p.activated_at,
    camp.payload->'platformGoals' as platform_goals,
    nullif(camp.payload->>'fundingFrom','') as funding_from,
    nullif(camp.payload->>'fundingTo','') as funding_to,
    coalesce(nullif(ag.payload->>'agendaFrom',''),ag.publish_start::text) as agenda_from,
    coalesce(nullif(ag.payload->>'agendaTo',''),ag.publish_end::text) as agenda_to,
    coalesce(creator.full_name,'') as creator_name from marketing.work_plans p
    left join core.users creator on creator.id=p.created_by
    left join marketing.campaigns camp on camp.id=p.id and p.kind='campaign'
    left join marketing.agendas ag on ag.id=p.id and p.kind='agenda'
    where p.id=${planId}::uuid`;
  const historyRecords = await sql<any[]>`select r.action,r.note,r.actor_name,r.created_at,coalesce(c.name,'') as category_name from marketing.work_plan_reviews r left join marketing.work_review_categories c on c.id=r.category_id where r.plan_id=${planId}::uuid order by r.created_at desc, r.id desc`;
  const history = historyRecords.map(entry => {
    // Free-text category types use the leading note line and appear as normal named categories in history.
    const customType = /^نوع الملاحظة: ([^\n]+)\n/.exec(String(entry.note || ''));
    return customType ? { ...entry, category_name: entry.category_name || customType[1], note: String(entry.note).slice(customType[0].length) } : entry;
  });
  const complete = lines.every(line => line.published_ready);
  const platforms = await sql<{ name: string; code: string }[]>`select name,code from marketing.platforms order by name`;
  const publisherRating = await publisherRatingFor(sql, planId);
  return { ok:true, platforms, publisherRating, plan: { ...plan, status:plan.review_status === 'publishing' && complete ? 'published' : plan.review_status,
    readiness: Math.round(lines.filter(line => line.published_ready).length * 100 / lines.length), canReview:await canReviewPlan(sql,user),
    canEditGoals: plan.kind === 'campaign' && await canReviewPlan(sql,user),
    // Funding metadata may be corrected for legacy, already approved campaigns,
    // without changing their publication rows or approval history.
    canEditFunding: plan.kind === 'campaign' && plan.created_by === user.id,
    canEditAgendaWindow: plan.kind === 'agenda' && plan.created_by === user.id,
    // «إرجاع كمسودة»: a plan sent back for changes that was built from a strategy draft.
    canReopenDraft: plan.review_status === 'revision' && !plan.activated_at
      && hasPermission(user, plan.kind === 'agenda' ? 'marketing.agenda.create' : 'marketing.campaign.create') && hasPermission(user, 'marketing.products.view')
      && (await strategyDraftForPlan(sql, planId))?.status === 'submitted',
    canRescheduleIdeas: canRescheduleAgendaIdeas(plan, user, await canReviewPlan(sql,user)),
    funding_from: plan.funding_from || (plan.kind === 'campaign' ? lines.map(l => workDate(l.scheduled_on)).sort()[0] : null),
    funding_to: plan.funding_to || null,
    canEdit:plan.created_by === user.id && ['in_progress','revision','submitted'].includes(plan.review_status) && !plan.activated_at,
    canSaveLinks: ['publishing','published'].includes(plan.review_status) && (plan.created_by === user.id || await canReviewPlan(sql,user) || hasPermission(user,'marketing.publish.now')) }, lines, history,
    timeline: await planLifecycleTimeline(sql, { planId }) };
}
/** «بيانات المنتجات» for ANY agenda or campaign — whether it was created from
 * the content-strategy flow or directly in marketing. One row per product
 * (work item) in the plan, ordered by its first planned date:
 *   رقم التاسك · رقم الطلب (task-requirement) · رقم الحملة/الأجندة · التصنيف ·
 *   المطلوب · المنفذ · الفكرة · تاريخ التنفيذ · الجاهزية.
 * Readiness uses workItemReadiness over the fully loaded item, i.e. exactly
 * the requirement readiness shown in the execution section. Visibility is the
 * same permission-scoped planLines() used by the plan report. */
async function planProductRows(sql: Sql, user: SessionUser, planId: string) {
  const lines = await planLines(sql, user, planId);
  if (!lines.length) throw new Error(W.notFound);
  const first = lines[0];
  const order: string[] = [];
  const lineByProduct = new Map<string, any>();
  for (const line of [...lines].sort((a, b) => workDate(a.scheduled_on).localeCompare(workDate(b.scheduled_on)))) {
    const productId = String(line.product_id);
    if (lineByProduct.has(productId)) continue;
    lineByProduct.set(productId, line);
    order.push(productId);
  }
  const info = await sql<any[]>`select i.id::text,i.task_id::text,coalesce(ct.name,'') as type_name
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
    left join marketing.campaign_types ct on ct.id=t.type_id
    where i.id=any(${order}::uuid[])`;
  const infoById = new Map(info.map(row => [row.id, row]));
  const loaded = new Map<string, { item: WorkItem; requirement: number }>();
  for (const taskId of [...new Set(info.map(row => String(row.task_id)))]) {
    (await loadItems(sql, taskId)).forEach((item, index) => loaded.set(String(item.id), { item, requirement: index + 1 }));
  }
  // Strategy category and idea code, preferring this plan's own draft entry.
  const strategy = new Map<string, { category: string; ideaCode: string }>();
  if (await marketingStrategyDraftsReady(sql)) {
    const entries = await sql<any[]>`select e.item_id::text,coalesce(e.marketing_category,'') as category,coalesce(e.idea_code,'') as idea_code
      from marketing.strategy_plan_draft_entries e join marketing.strategy_plan_drafts d on d.id=e.draft_id
      where e.item_id=any(${order}::uuid[]) order by (d.work_plan_id=${planId}::uuid) desc nulls last,e.added_at`;
    for (const row of entries) if (!strategy.has(row.item_id)) strategy.set(row.item_id, { category: row.category, ideaCode: row.idea_code });
  }
  const rows = order.map((productId, index) => {
    const line = lineByProduct.get(productId);
    const entry = loaded.get(productId);
    const item = entry?.item;
    const taskNo = String(line.task_no || '');
    const reqNo = Number(line.requirement_number || entry?.requirement || 0);
    // The internal keywords product has no files to deliver; it is created approved.
    const keywords = taskNo === 'MANUAL-KEYWORDS';
    const approvedOn = item?.approved_at ? saudiCalendarDay(new Date(item.approved_at)) : null;
    return {
      serial: index + 1, productId, taskNo,
      requestNo: taskNo && reqNo && !keywords ? `${taskNo}-${String(reqNo).padStart(2, '0')}` : taskNo,
      planNo: String(first.plan_no || ''), kind: first.kind,
      category: strategy.get(productId)?.category || infoById.get(productId)?.type_name || '',
      mediaKind: item?.media_kind || line.media_kind,
      assigneeName: item?.assignee_name || line.assignee_name || '',
      ideaName: item?.idea_name || line.idea_name || '',
      ideaCode: strategy.get(productId)?.ideaCode || '',
      approvedOn,
      executionOn: approvedOn || (item?.due_on ? workDate(item.due_on) : null),
      readiness: keywords ? (item?.status === 'approved' ? 100 : 0) : item ? workItemReadiness(item) : 0,
    };
  });
  return { ok: true, planNo: String(first.plan_no || ''), kind: first.kind, rows };
}

/** One confirmed task deletion removes every linked campaign/agenda plan and all its
 * future publication rows, even if that plan also references a product from another
 * task. Those other source tasks and their files remain intact. Published posts and
 * history stay as historical evidence and are never remotely deleted. */
async function deleteWorkflowTask(sql: Sql, user: SessionUser, taskId: string) {
  requirePermission(user, 'marketing.task.delete');
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const [task] = await tx<any[]>`select id,name,task_no,is_deleted,created_by from marketing.work_tasks
      where id=${taskId}::uuid and task_no<>'MANUAL-KEYWORDS' for update`;
    if (!task || task.is_deleted) throw new Error(W.notFound);
    if (!isManager(user) && task.created_by !== user.id) throw new Error(W.denied);
    const referencedPlans = await tx<any[]>`select distinct l.plan_id::text from marketing.work_plan_items l
      join marketing.work_items item on item.id=l.product_id
      where item.task_id=${taskId}::uuid and l.is_deleted=false`;
    const planIds = referencedPlans.map(plan => plan.plan_id);
    if (planIds.length) await tx`select id from marketing.work_plans
      where id=any(${planIds}::uuid[]) for update`;
    const lines = planIds.length ? await tx<any[]>`select id::text from marketing.work_plan_items
      where plan_id=any(${planIds}::uuid[]) and is_deleted=false for update` : [];
    const lineIds = lines.map(line => line.id);
    const [sending] = await tx<any[]>`select 1 from marketing.work_publish_targets target
      join marketing.publish_schedule s on s.id=target.schedule_id
      where target.line_id=any(${lineIds}::uuid[]) and s.status in('processing','verification_required') limit 1`;
    if (sending) throw new Error('هناك نشر جارٍ أو يحتاج للتحقق؛ لا يمكن حذف التاسك أثناء تنفيذ النشر');
    const [pending] = await tx<any[]>`select 1 from marketing.work_uploads upload
      join marketing.work_items item on item.id=upload.item_id
      join marketing.files file on file.id=upload.file_id
      where item.task_id=${taskId}::uuid and upload.cancelled_at is null
        and upload.committed_at is null and file.status='uploading' limit 1`;
    if (pending) throw new Error(W.taskHasUploads);
    // Cancel only unpublished provider work. Historic published outputs must
    // retain immutable records and never cause a delete on Meta/TikTok/etc.
    if (lineIds.length) {
      await tx`update marketing.publish_schedule s set status='cancelled',updated_at=now()
        where s.id in (select target.schedule_id from marketing.work_publish_targets target
          where target.line_id=any(${lineIds}::uuid[])) and s.status in('waiting','failed')`;
      await tx`update marketing.work_plan_items set is_deleted=true,updated_at=now()
        where id=any(${lineIds}::uuid[]) and is_deleted=false`;
    }
    if (planIds.length) {
      await tx`update marketing.work_plans set is_deleted=true,activated_at=null,
        deleted_at=now(),deleted_by=${user.id}::uuid,updated_at=now()
        where id=any(${planIds}::uuid[]) and is_deleted=false`;
      await tx`update marketing.campaigns set is_deleted=true,updated_at=now()
        where id=any(${planIds}::uuid[]) and is_deleted=false`;
      await tx`update marketing.agendas set status='archived',archived_at=coalesce(archived_at,now()),
        archived_by=${user.id}::uuid,updated_at=now() where id=any(${planIds}::uuid[])`;
    }
    await tx`update marketing.work_tasks set is_deleted=true,deleted_at=now(),
      deleted_by=${user.id}::uuid,updated_at=now(),version=version+1
      where id=${taskId}::uuid and is_deleted=false`;
    await history(tx, user, taskId, null, 'task_deleted', '', { removedPlanLines: lineIds.length, deletedPlans: planIds.length });
    return { ok: true, id: taskId, affectedLines: lineIds.length, deletedPlans: planIds.length, message: W.saved };
  });
}

async function database(sql: Sql, user: SessionUser, services: WorkflowServices) {
  requirePermission(user, 'marketing.database.view');
  const [tasks, lines, historical] = await Promise.all([taskList(sql, user), planLines(sql, user), services.legacyDatabase(sql, user)]);
  const planMap = new Map<string, any>();
  for (const line of lines) {
    const existing = planMap.get(line.plan_id);
    if (!existing) planMap.set(line.plan_id, { id: line.plan_id, kind: line.kind, code: line.plan_no, name: line.name,
      created_at: line.created_at, date_from: line.scheduled_on, date_to: line.scheduled_on, product_count: 1, status: line.status, readiness: null });
    else { existing.product_count++; existing.date_to = line.scheduled_on; if (line.status !== existing.status) existing.status = 'waiting'; }
  }
  const nativePlanIds = new Set((await sql<any[]>`select id::text from marketing.work_plans`).map(p => p.id));
  const oldRows = list(historical.rows).filter(row => !nativePlanIds.has(row.id)).map(row => ({
    id: row.id, kind: row.source_type, code: row.code, name: row.name, created_at: row.created_at,
    date_from: workDate(row.publish_start), date_to: workDate(row.publish_end), product_count: Number(row.tasks_count || 0),
    status: row.status, readiness: Number(row.progress || 0), legacy: true,
  }));
  const rows = [...tasks.map(t => ({ id: t.id, kind: 'task', code: t.task_no, name: t.name, created_at: t.created_at,
    date_from: t.due_from, date_to: t.due_to, product_count: t.product_count, readiness: t.readiness, status: t.status })), ...planMap.values(), ...oldRows];
  rows.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  return { ok: true, rows };
}
/** Reviewable campaigns appear on funding start/end only. Agendas appear
 * on each DISTINCT scheduled publication day. Apply the normal line visibility
 * scope before returning any plan name or event. */
async function planCalendarEvents(sql: Sql, user: SessionUser, from: string, to: string) {
  const scopes = departmentScope(user);
  const allPlans = productManager(user) || isManager(user);
  const rows = await sql<CalendarPlanRow[]>`select distinct p.id::text as plan_id,p.plan_no,p.name,p.kind,p.review_status,
    coalesce(creator.full_name,'') as creator_name,
    case when p.kind='agenda' then l.scheduled_on::text else earliest.first_day end as scheduled_on,
    nullif(camp.payload->>'fundingFrom','') as funding_from,
    nullif(camp.payload->>'fundingTo','') as funding_to,
    nullif(ag.payload->>'agendaFrom','') as agenda_from,
    nullif(ag.payload->>'agendaTo','') as agenda_to
    from marketing.work_plans p
    join marketing.work_plan_items l on l.plan_id=p.id and l.is_deleted=false
    join marketing.work_items i on i.id=l.product_id
    join marketing.work_tasks t on t.id=i.task_id and t.is_deleted=false
    left join core.departments d on d.id=i.department_id
    left join core.users creator on creator.id=p.created_by
    left join marketing.campaigns camp on camp.id=p.id and p.kind='campaign' and camp.is_deleted=false
    left join marketing.agendas ag on ag.id=p.id and p.kind='agenda'
    left join lateral (select min(first_line.scheduled_on)::text as first_day
      from marketing.work_plan_items first_line where first_line.plan_id=p.id and first_line.is_deleted=false) earliest on true
    where p.is_deleted=false and (p.kind='agenda' or (p.kind='campaign' and camp.id is not null))
      and (${allPlans} or p.created_by=${user.id}::uuid or i.assigned_to=${user.id}::uuid or d.code=any(${scopes}::text[]))
      and ( (p.kind='agenda' and (
             ((nullif(ag.payload->>'agendaFrom','') is null or nullif(ag.payload->>'agendaTo','') is null)
               and l.scheduled_on between ${from}::date and ${to}::date)
             or (nullif(ag.payload->>'agendaFrom','') between ${from} and ${to}
               or nullif(ag.payload->>'agendaTo','') between ${from} and ${to})))
        or (p.kind='campaign' and
          (coalesce(nullif(camp.payload->>'fundingFrom',''),earliest.first_day) between ${from} and ${to}
            or nullif(camp.payload->>'fundingTo','') between ${from} and ${to})))
    order by plan_id,scheduled_on`;
  return buildCalendarPlanEvents(rows, from, to);
}
async function calendar(sql: Sql, user: SessionUser, request: VercelRequest) {
  requirePermission(user, 'marketing.receipt_calendar.view');
  const from = text(request.query.from, 10), to = text(request.query.to, 10);
  if (!isWorkDate(from) || !isWorkDate(to) || from > to) throw new Error(W.dateInvalid);
  if ((new Date(to).getTime() - new Date(from).getTime()) / 86400000 > 62) throw new Error(W.dateInvalid);
  const seeAll = isManager(user) || await canGradeWorkItem(sql,user);
  const planEvents = await planCalendarEvents(sql, user, from, to);
  const rows = await sql<any[]>`select i.id,i.task_id,i.due_on::text,i.media_kind,i.idea_name,i.status,t.name as task_name,t.task_no,
    coalesce(u.full_name,'') as assignee_name
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
    left join core.users u on u.id=i.assigned_to
    where t.is_deleted=false and t.task_no<>'MANUAL-KEYWORDS' and (${seeAll} or i.assigned_to=${user.id}::uuid)
      and i.due_on between ${from}::date and ${to}::date
    order by i.due_on,t.created_at desc,i.sort_order`;
  // Every calendar card represents a requirement due on the chosen date.
  // Ratings, however, are summarized for the ENTIRE visible task, even when
  // its other requirements have different due dates (e.g. 3 of 6 graded).
  const taskIds = [...new Set(rows.map(row => String(row.task_id)))];
  if (!taskIds.length) return { ok: true, rows, ratingSummaries: {}, planEvents };
  const readinessItems = await sql<any[]>`select i.id::text as id,i.task_id::text as task_id,i.status,i.media_kind,i.formats,i.delivery_mode,i.capture_url,
    i.idea_name,coalesce(u.full_name,'') as assignee_name,
    (select rating.percentage::float8 from marketing.work_item_ratings rating where rating.item_id=i.id) as percentage,
    exists(select 1 from marketing.work_item_ratings rating where rating.item_id=i.id) as is_rated,
    coalesce((select jsonb_agg(jsonb_build_object(
      'category',j.category,'format_id',j.format_id,'status',f.status,
      'name',f.original_name,'mime_type',f.mime_type))
      from marketing.work_item_files j join marketing.files f on f.id=j.file_id
      where j.item_id=i.id and f.status='ready'),'[]'::jsonb) as files,
    coalesce((select jsonb_agg(jsonb_build_object('format_id',fr.format_id,'status',fr.status))
      from marketing.work_format_reviews fr where fr.item_id=i.id),'[]'::jsonb) as format_reviews
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
    left join core.users u on u.id=i.assigned_to
    where t.is_deleted=false and i.task_id=any(${taskIds}::uuid[])
      and (${seeAll} or i.assigned_to=${user.id}::uuid)`;
  const readinessByItem = new Map(readinessItems.map(item => [String(item.id), workItemReadiness(item as WorkItem)]));
  // Legacy rejected requirements were archived in a separate table; include
  // them in rating counts without exposing another executor's requirements.
  let archivedRejected: any[] = [];
  try {
    archivedRejected = await sql<any[]>`select r.item_id::text as id,r.task_id::text as task_id,
      r.idea_name,'rejected'::text as status,coalesce(u.full_name,'') as assignee_name,
      (r.percentage is not null) as is_rated,r.percentage::float8 as percentage
      from marketing.work_rejected_items r
      left join core.users u on u.id=r.assigned_to
      where r.task_id=any(${taskIds}::uuid[]) and (${seeAll} or r.assigned_to=${user.id}::uuid)`;
  } catch (error) {
    if (String((error as {code?:string})?.code || '') !== '42P01') throw error;
  }
  const ratingSummaries: Record<string, {total: number; rated: number; missing: number; items: Array<{
    id: string; idea_name: string; assignee_name: string; status: string; rated: boolean; percentage: number | null
  }>}> = {};
  for (const taskId of taskIds) ratingSummaries[taskId] = { total: 0, rated: 0, missing: 0, items: [] };
  const seen = new Set<string>();
  for (const item of [...readinessItems, ...archivedRejected]) {
    const taskId = String(item.task_id), itemId = String(item.id);
    if (!ratingSummaries[taskId] || seen.has(itemId)) continue;
    seen.add(itemId);
    const rated = item.is_rated === true;
    ratingSummaries[taskId].items.push({ id: itemId, idea_name: String(item.idea_name || ''),
      assignee_name: String(item.assignee_name || ''), status: String(item.status || ''), rated,
      percentage: item.percentage == null ? null : Number(item.percentage) });
    ratingSummaries[taskId].total++;
    if (rated) ratingSummaries[taskId].rated++;
    else ratingSummaries[taskId].missing++;
  }
  return { ok: true, rows: rows.map(row => ({ ...row, item_readiness: readinessByItem.get(String(row.id)) ?? 0 })), ratingSummaries, planEvents };
}

async function preparationDetail(sql: Sql, user: SessionUser, lineId: string, services: WorkflowServices) {
  const planReviewer = await canReviewPlan(sql,user);
  if (!hasPermission(user, 'marketing.publish_prep.view') && !planReviewer) throw new Error(W.denied);
  const [line] = await planLines(sql, user, '', lineId);
  if (!line) throw new Error(W.notFound);
  if (line.strategy_product_pending) throw new Error('بانتظار تسليم الملفات النهائية واعتمادها — لا يمكن تجهيز النشر قبل تنفيذ المنتج');
  const product = await productVisible(sql, user, line.product_id, planReviewer);
  const targets = await sql<any[]>`select target.id,target.post_type_id,target.schedule_id,s.status,s.publish_result,s.published_at,
    s.caption,s.hashtags,s.publish_options,s.updated_at,p.code as platform_code,p.name as platform_name,pt.name as post_type_name
    from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id
    join marketing.platforms p on p.id=s.platform_id join marketing.platform_post_types pt on pt.id=s.post_type_id
    where target.line_id=${lineId}::uuid order by p.name,pt.name`;
  // The hour in the marketing settings is the single source of truth: a post still waiting under an older hour follows it,
  // so what this page shows is exactly when the post publishes.
  const settingsNow = await getBulkPublishSettings(sql);
  for (const target of targets) {
    if (target.status !== 'waiting' || !publishSettingFor(settingsNow, target.platform_code)) continue;
    const hour = defaultPublishTimeFor(settingsNow, target.platform_code, target.post_type_name);
    if (hour === text(target.publish_options?.publishTime)) continue;
    // A GET work_prep request runs inside SET TRANSACTION READ ONLY.
    // Present the current configured hour without mutating a schedule while reading.
    // saveBulkPublishSettings synchronizes waiting schedules on the write path.
    target.publish_options = { ...(target.publish_options || {}), publishTime: hour };
  }
  const [draft] = await sql<any[]>`select format_ids from marketing.work_product_drafts where product_id=${product.id}::uuid`;
  const [plannedFormat] = line.post_type_id ? await sql<any[]>`select pt.id::text,pt.platform_id::text,pt.name,pt.width,pt.height,p.name as platform_name,p.code as platform_code
    from marketing.platform_post_types pt join marketing.platforms p on p.id=pt.platform_id where pt.id=${line.post_type_id}::uuid` : [];
  return { ok: true, line: { ...line }, product, targets, plannedFormat: plannedFormat || null, draftFormatIds: list(draft?.format_ids),
    youtubeDefaults: await services.youtubeDefaults(sql), capabilities: workflowCapabilities(user),
    autoPublish: { enabled: (await publishControlSettings(sql)).enabled === true, canActivate: hasPermission(user, 'marketing.publish.now'),
      platforms: [...WORK_AUTO_PUBLISH_PLATFORMS, ...WORK_BULKPUBLISH_PLATFORM_CODES] },
    // BulkPublish platforms publish by the marketing settings (mode + hour per platform): the preparation page only displays them.
    bulkSchedule: await (async () => {
      const settings = settingsNow;
      const entry = publishSettingFor(settings, line.platform_code);
      if (!entry) return null;
      const bulk = workPlatformUsesBulkPublish(line.platform_code);
      return { mode: bulk ? entry.mode : 'direct', time: defaultPublishTimeFor(settings, line.platform_code, plannedFormat?.name || line.post_type_name) };
    })(),
    canSaveLinks: ['publishing', 'published'].includes(line.review_status) &&
      (line.created_by === user.id || await canReviewPlan(sql,user) || hasPermission(user, 'marketing.publish.now')),
    canCorrectPublishedDate: ['publishing', 'published'].includes(line.review_status) &&
      !!String(line.manual_post_url || '').trim() && !!line.manual_published_on && !line.missing_persisted_url && planReviewer,
    canRestoreOriginalUrl: ['publishing','published'].includes(line.review_status) &&
      !!line.manual_published_on && !!line.missing_persisted_url && (planReviewer || canManagePublishControls(user)) };
}

async function savePreparation(sql: Sql, user: SessionUser, body: Row, services: WorkflowServices) {
  requirePermission(user, 'marketing.publish_prep.manage');
  const lineId = id(body.lineId);
  const [visible] = (await planLines(sql, user)).filter(row => row.id === lineId);
  if (!visible) throw new Error(W.notFound);
  if (visible.strategy_product_pending) throw new Error('بانتظار تسليم الملفات النهائية واعتمادها — لا يمكن تجهيز النشر قبل تنفيذ المنتج');
  const product = await productVisible(sql, user, visible.product_id, false, true);
  const selected = [...new Set(list(body.formatIds).map(value => id(value)))];
  const taskFormats = await withDimensionProfiles(sql, list(product.formats) as WorkFormat[]);
  const plannedFormats = visible.post_type_id ? await validateFormats(sql, product.media_kind, [visible.post_type_id]) : [];
  const formats = [...taskFormats, ...plannedFormats.filter(format => !taskFormats.some(original => original.id === format.id))];
  if (!selected.length || selected.some(formatId => !formats.some(format => format.id === formatId))) throw new Error(W.selectFormats);
  if (visible.post_type_id && (selected.length !== 1 || selected[0] !== visible.post_type_id)) throw new Error('نوع النشر يجب أن يطابق جدول النشر المحفوظ');
  const caption = text(body.caption, 10000), hashtags = text(body.hashtags, 3000);
  // Text is optional for manual publication. The immutable URL marks a post as
  // published; automatic providers still validate their mandatory copy later.
  // Without an explicit time each format uses its approved publishing hour (Asia/Riyadh).
  const requestedTime = body.publishTime ? text(body.publishTime, 5) : '';
  if (requestedTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(requestedTime)) throw new Error('وقت النشر يجب أن يكون بصيغة ساعة ودقيقة بتوقيت السعودية');
  const defaults = await services.youtubeDefaults(sql);
  const youtube = normalizeYouTubePublishOptions(body.youtubeOptions, defaults, { title: caption, description: [caption, hashtags].join('\n\n') });
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const [line] = await tx<any[]>`select l.*,p.kind,p.created_by from marketing.work_plan_items l
      join marketing.work_plans p on p.id=l.plan_id where l.id=${lineId}::uuid and p.is_deleted=false and l.is_deleted=false for update of l`;
    if (!line || Number(body.version) !== Number(line.version)) throw new Error(W.conflict);
    // Recheck approval in the same transaction. A prepared file is never a draft upload.
    const [released] = await tx<any[]>`select i.id from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
      where i.id=${line.product_id}::uuid and t.is_deleted=false for share of i,t`;
    if (!released) throw new Error(W.productUnavailable);
    const existing = await tx<any[]>`select target.*,s.status,s.caption,s.hashtags,s.publish_options from marketing.work_publish_targets target
      join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=${lineId}::uuid for update of s`;
    for (const target of existing) {
      if (['published', 'scheduled', 'processing', 'verification_required'].includes(target.status)) {
        if (!selected.includes(target.post_type_id) || target.caption !== caption || target.hashtags !== hashtags || (target.status === 'scheduled' && requestedTime && text(target.publish_options?.publishTime || '20:00') !== requestedTime)) throw new Error('المنشور مجدول فعليًا في BulkPublish؛ لا يمكن تعديل محتواه أو موعده من تجهيز النشر بعد إرساله للجدولة.');
      }
    }
    let adapter: any;
    [adapter] = await tx<any[]>`select id,creative_id from marketing.tasks where source_id=${line.plan_id}::uuid
      and workflow_product_id=${line.product_id}::uuid and approved_template_data->>'workflowLineId'=${lineId} limit 1`;
    if (!adapter) {
      const creativeId = randomUUID(), taskId = randomUUID();
      const campaignId = line.kind === 'campaign' ? line.plan_id : null, agendaId = line.kind === 'agenda' ? line.plan_id : null;
      await tx`insert into marketing.creatives(id,campaign_id,agenda_id,creative_type,name,quantity,status,instance_code,schedule_day,notes)
        values(${creativeId}::uuid,${campaignId}::uuid,${agendaId}::uuid,${product.media_kind},${product.idea_name},1,'completed',
          ${product.task_no},${workDate(line.scheduled_on)}::date,${tx.json({ workflowProductId: line.product_id, workflowLineId: lineId })})`;
      await tx`insert into marketing.tasks(id,campaign_id,agenda_id,source_type,source_id,creative_id,department_code,department_id,
        assigned_to,task_kind,title,status,progress,completed_at,completed_by,workflow_product_id,approved_template_data)
        values(${taskId}::uuid,${campaignId}::uuid,${agendaId}::uuid,${line.kind},${line.plan_id}::uuid,${creativeId}::uuid,'marketing_publication',
          ${product.department_id}::uuid,${user.id}::uuid,'manual_publish',${product.idea_name},'completed',100,now(),${user.id}::uuid,
          ${line.product_id}::uuid,${tx.json({ workflowLineId: lineId })})`;
      adapter = { id: taskId, creative_id: creativeId };
    }
    for (const formatId of selected) {
      const format = formats.find(f => f.id === formatId)!;
      // Manual publishing is proved by the posted URL, not by an identical
      // output size. Preparation remains editable when an approved product has
      // no file matching this platform's configured dimensions. Only STRICTLY
      // compatible approved outputs may be attached for automatic publishing.
      let files = matchingWorkflowPublishFiles(product.files, taskFormats, format, product.media_kind);
      // Approved files in other sizes are still accepted (closest ratio) for every platform the system publishes (Meta, YouTube, BulkPublish).
      const sizeFallback = !files.length && workPlatformPublishable(format.platform_code);
      if (sizeFallback) files = fallbackWorkPublishFiles(product.files, taskFormats, format, product.media_kind);
      // Google Business accepts ONE file per post; a multi-image requirement publishes its first image there (Snapchat sends each image as its own Story).
      if (SINGLE_FILE_PUBLISH_PLATFORMS.has(String(format.platform_code || '')) && files.length > 1) files = files.slice(0, 1);
      const autoPublishReady = files.length > 0 &&
        (product.media_kind !== 'video' || files.length === 1) &&
        (normalizeMarketingPublishFormat(format.name) !== 'carousel' || files.length >= 2);
      const automaticFiles = autoPublishReady ? files : [];
      const [currentFormat] = await tx<any[]>`select pt.id from marketing.platform_post_types pt join marketing.platforms p on p.id=pt.platform_id
        where pt.id=${formatId}::uuid and pt.platform_id=${format.platform_id}::uuid and pt.is_active=true and p.is_active=true`;
      if (!currentFormat) throw new Error(W.selectFormats);
      const old = existing.find(t => t.post_type_id === formatId);
      if (old && ['published', 'scheduled', 'processing', 'verification_required'].includes(old.status)) continue;
      const publishTime = requestedTime || defaultPublishTimeFor(await getBulkPublishSettings(sql), format.platform_code, format.name);
      const options = { workflowProductId: line.product_id, workflowLineId: lineId, workflowKind: line.kind,
        format: normalizeMarketingPublishFormat(format.name), youtube, publishTime, manualOnly: !autoPublishReady, sizeFallback,
        aspectRatio: workTargetAspectRatio(format, product.media_kind), platformCode: format.platform_code,
        // A per-line activation survives caption edits until the post is published.
        ...(old?.publish_options?.autoPublish === true ? { autoPublish: true, activatedBy: old.publish_options.activatedBy, activatedAt: old.publish_options.activatedAt, ...(old.publish_options.autoActivated === true ? { autoActivated: true } : {}) } : {}),
        // A post a person stopped stays out of the automatic activation after its copy is edited.
        ...(old?.publish_options?.autoActivationOff === true ? { autoActivationOff: true } : {}) };
      let scheduleId: string;
      if (old) {
        scheduleId = old.schedule_id;
        await tx`update marketing.publish_schedule set caption=${caption},hashtags=${hashtags},publish_date=${workDate(line.scheduled_on)}::date,
          publish_options=${tx.json(json(options))},status='waiting',publish_result='{}'::jsonb,updated_at=now() where id=${scheduleId}::uuid`;
      } else {
        scheduleId = randomUUID();
        await tx`insert into marketing.publish_schedule(id,group_id,source_type,source_id,creative_id,task_id,publish_date,platform_id,post_type_id,caption,hashtags,publish_options)
          values(${scheduleId}::uuid,${lineId}::uuid,${line.kind},${line.plan_id}::uuid,${adapter.creative_id}::uuid,${adapter.id}::uuid,
            ${workDate(line.scheduled_on)}::date,${format.platform_id}::uuid,${formatId}::uuid,${caption},${hashtags},${tx.json(json(options))})`;
        await tx`insert into marketing.work_publish_targets(line_id,post_type_id,schedule_id) values(${lineId}::uuid,${formatId}::uuid,${scheduleId}::uuid)`;
      }
      // Only unpublished attachment links are replaced; schedules/posts/logs remain intact.
      await tx`delete from marketing.work_publish_files where schedule_id=${scheduleId}::uuid`;
      for (let order = 0; order < automaticFiles.length; order++) await tx`insert into marketing.work_publish_files(schedule_id,file_id,sort_order)
        values(${scheduleId}::uuid,${automaticFiles[order].id}::uuid,${order}) on conflict do nothing`;
    }
    for (const old of existing.filter(t => !selected.includes(t.post_type_id))) {
      await tx`update marketing.publish_schedule set status='cancelled',updated_at=now() where id=${old.schedule_id}::uuid
        and status not in('published','scheduled','processing','verification_required')`;
    }
    await tx`update marketing.work_plan_items set caption=${caption},hashtags=${hashtags},version=version+1,updated_at=now() where id=${lineId}::uuid`;
    return { ok: true, message: W.saved };
  });
}

/** Item formats are stored as {id,name,width,height}; typed size profiles are completed from
 * production_dimensions at read time so old tasks keep their saved sizes untouched. */
async function withDimensionProfiles(db: any, formats: WorkFormat[]): Promise<WorkFormat[]> {
  const ids = [...new Set(formats.map(format => format.id).filter(value => uuidPattern.test(String(value))))];
  if (!ids.length) return formats;
  const rows = await db`select id::text,media_type,aspect_ratio,orientation,platform_codes from marketing.production_dimensions where id=any(${ids}::uuid[])`;
  const byId = new Map<string, any>(rows.map((row: any) => [row.id, row]));
  return formats.map(format => {
    const row = byId.get(format.id);
    return row ? { ...format, media_type: row.media_type, aspect_ratio: row.aspect_ratio, orientation: row.orientation,
      platform_codes: Array.isArray(row.platform_codes) ? row.platform_codes : [] } : format;
  });
}

/** Publication adapter: the existing provider engines consume approved files only. */
/** Platforms whose BulkPublish post carries exactly one file (matched through the platform-code aliases).
 *  Snapchat is not here: an image carousel publishes every image as its own Story, all at the same time. */
const SINGLE_FILE_KEYS = new Set<string>(['google_my_business']);
const SINGLE_FILE_PUBLISH_PLATFORMS = { has: (code: string) => SINGLE_FILE_KEYS.has(String(workBulkPublishKey(code) || '')) };

export async function workflowScheduleFiles(sql: Sql, schedule: Row): Promise<any[] | null> {
  if (!schedule.publish_options?.workflowProductId) return null;
  const platformCode = String(schedule.publish_options?.platformCode || '');
  // Publishing uses the final files that exist in the system at whatever size they were delivered (no approval or exact-size gate):
  // the files linked at preparation first, then the product's own ready final files.
  const [item] = await sql<any[]>`select i.id::text as item_id,i.media_kind from marketing.work_publish_targets target
    join marketing.work_plan_items l on l.id=target.line_id join marketing.work_items i on i.id=l.product_id
    join marketing.work_tasks t on t.id=i.task_id
    where target.schedule_id=${schedule.id}::uuid and t.is_deleted=false`;
  if (!item) throw new Error(W.productUnavailable);
  let rows: any[] = await sql<any[]>`select f.* from marketing.work_publish_files link join marketing.files f on f.id=link.file_id
    where link.schedule_id=${schedule.id}::uuid and f.status='ready' order by link.sort_order,f.created_at,f.id`;
  if (!rows.length) {
    const own = await sql<any[]>`select f.* from marketing.work_item_files jf join marketing.files f on f.id=jf.file_id
      where jf.item_id=${item.item_id}::uuid and jf.category='final' and f.status='ready' order by jf.order_index,f.created_at,f.id`;
    const kind = item.media_kind === 'image' ? 'image' : 'video';
    rows = own.filter(file => workFileMatches(kind, String(file.original_name || file.name || ''), String(file.mime_type || '')));
    if (kind === 'video') rows = rows.slice(0, 1);
  }
  if (!rows.length) throw new Error(W.productUnavailable);
  // Same rule for targets prepared before it existed: they may already link several files.
  return SINGLE_FILE_PUBLISH_PLATFORMS.has(platformCode) && rows.length > 1 ? rows.slice(0, 1) : rows;
}

async function publishTarget(sql: Sql, user: SessionUser, body: Row, services: WorkflowServices, immediate = false) {
  requirePermission(user, 'marketing.publish.now');
  requirePermission(user, 'marketing.publish_prep.view');
  const scheduleId = id(body.scheduleId);
  const [target] = await sql<any[]>`select target.line_id,p.kind from marketing.work_publish_targets target
    join marketing.work_plan_items l on l.id=target.line_id join marketing.work_plans p on p.id=l.plan_id
    where target.schedule_id=${scheduleId}::uuid`;
  if (!target || !(await planLines(sql, user)).some(line => line.id === target.line_id)) throw new Error(W.notFound);
  // Publishing a campaign posts organically on supported connected accounts;
  // the campaign budget is a plan only and NEVER triggers paid ad spending.
  // No session advisory lock here: a serverless invocation killed at the function limit leaves such a lock held
  // on a dead connection, which then blocks every later attempt. The row lock + 'processing' claim below is the
  // atomic guard against concurrent or duplicate publishing.
  return await (async () => {
    // The snapshot and claim are atomic with the preparation editor. A save
    // cannot change caption/files between the read and the provider request.
    const claimed = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
      const [schedule] = await tx<any[]>`select s.*,p.code as platform_code,p.name as platform_name,pt.name as post_type_name
        from marketing.publish_schedule s join marketing.platforms p on p.id=s.platform_id
        join marketing.platform_post_types pt on pt.id=s.post_type_id
        where s.id=${scheduleId}::uuid for update of s`;
      if (!schedule || schedule.status === 'cancelled') throw new Error(W.notFound);
      if (schedule.status === 'published' || schedule.status === 'scheduled') return { alreadyPublished: schedule.status === 'published', alreadyScheduled: schedule.status === 'scheduled', schedule };
      if (['processing', 'verification_required'].includes(schedule.status)) throw new Error(W.unpublishedOnly);
      if (!['waiting','failed'].includes(schedule.status)) throw new Error(W.immutable);
      if (schedule.publish_options?.manualOnly === true)
        throw new Error('تم حفظ التجهيز للنشر اليدوي؛ الملفات المعتمدة لا تطابق متطلبات النشر التلقائي. احفظ رابط المنشور بدلًا من النشر التلقائي.');
      const [activePlan] = await tx<any[]>`select 1 from marketing.work_publish_targets target
        join marketing.work_plan_items line on line.id=target.line_id
        join marketing.work_plans plan on plan.id=line.plan_id
        join marketing.work_items item on item.id=line.product_id
        join marketing.work_tasks task on task.id=item.task_id
        where target.schedule_id=${scheduleId}::uuid
          and (plan.activated_at is not null or ${schedule.publish_options?.autoPublish === true})
          and coalesce(line.manual_post_url,'')=''
          and plan.is_deleted=false and line.is_deleted=false and task.is_deleted=false`;
      if (!activePlan) throw new Error('النشر غير مفعل أو تم إلغاء جدول النشر');
      if (!workPlatformPublishable(schedule.platform_code)) throw new Error(W.invalid);
      if ((!text(schedule.caption) || !text(schedule.hashtags)) && !publishCopyOptional(schedule.platform_code, schedule.post_type_name)) throw new Error(W.requiredFields);
      if (workPlatformUsesBulkPublish(schedule.platform_code)) {
        // «at_time» posts reach this point only when their hour has come; BulkPublish then publishes within a few minutes.
        if (bulkPublishSettingFor(await getBulkPublishSettings(sql), schedule.platform_code)?.mode === 'at_time') {
          const riyadhNow = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Riyadh' }).slice(0, 16).replace(' ', 'T');
          if (!immediate && `${workDate(schedule.publish_date)}T${text(schedule.publish_options?.publishTime) || '00:00'}` > riyadhNow) throw new Error('موعد النشر لم يحن بعد');
        } else if (!immediate) riyadhPublishIso(workDate(schedule.publish_date), text(schedule.publish_options?.publishTime || '20:00')); }
      else {
        const riyadhNow = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Riyadh' }).slice(0, 16).replace(' ', 'T');
        const publishDate = workDate(schedule.publish_date);
        const due = `${publishDate}T${text(schedule.publish_options?.publishTime) || '00:00'}`;
        // `immediate` is passed only by the explicit «نشر الآن» action, never read from a request body or the cron.
        if (!immediate && publishDate && due > riyadhNow) throw new Error('موعد النشر لم يحن بعد');
      }
      await services.validatePublishItem(tx as any, schedule);
      await tx`update marketing.publish_schedule set status='processing',updated_at=now()
        where id=${scheduleId}::uuid and status in('waiting','failed')`;
      return { alreadyPublished: false, schedule };
    });
    console.info('work-publish claimed', { scheduleId, platform: claimed.schedule?.platform_code });
    if (claimed.alreadyPublished || claimed.alreadyScheduled) return { ok: true, alreadyPublished: claimed.alreadyPublished, alreadyScheduled: claimed.alreadyScheduled, result: claimed.schedule.publish_result };
    try {
      const result = await services.publishItem(sql, claimed.schedule, user);
      return { ok: true, result, message: W.published };
    } catch (error: any) {
      // A provider may accept content before a connection fails. Never
      // automatically retry an ambiguous public write or downgrade success.
      const message = text(error?.message, 3000) || W.failed;
      // Posts a multi-post publication had already scheduled stay on record, so a retry never duplicates them.
      const partialPosts = Array.isArray(error?.posts) ? error.posts : [];
      await sql`update marketing.publish_schedule set status='verification_required',publish_result=${sql.json({ error: message, verificationRequired: true, ...(partialPosts.length ? { partialPosts } : {}) })},
        updated_at=now() where id=${scheduleId}::uuid and status<>'published'`;
      await sql`insert into marketing.publish_logs(schedule_id,platform,status,error,published_by)
        values(${scheduleId}::uuid,${claimed.schedule.platform_code},'verification_required',${message},${user.id}::uuid)`;
      throw new Error(message);
    }
  })();
}

async function resetPublicationAfterCheck(sql: Sql, user: SessionUser, body: Row) {
  requirePermission(user, 'marketing.publish.now');
  requirePermission(user, 'marketing.publish_prep.manage');
  if (body.confirmedNotPublished !== true) throw new Error(W.invalid);
  const scheduleId = id(body.scheduleId);
  return (async () => {
    const [target] = await sql<any[]>`select line_id from marketing.work_publish_targets where schedule_id=${scheduleId}::uuid`;
    if (!target || !(await planLines(sql, user)).some(line => line.id === target.line_id)) throw new Error(W.notFound);
    const [changed] = await sql<any[]>`update marketing.publish_schedule set status='waiting',updated_at=now(),
      publish_result=jsonb_build_object('verifiedNotPublishedBy',${user.id}::text,'verifiedAt',now())
      where id=${scheduleId}::uuid and (status='verification_required' or (status='processing' and updated_at<now()-interval '15 minutes'))
      returning platform_id`;
    if (!changed) throw new Error(W.unpublishedOnly);
    await sql`insert into marketing.publish_logs(schedule_id,platform,status,error,published_by)
      select ${scheduleId}::uuid,code,'reset_after_verification',${W.resetAfterCheck},${user.id}::uuid
      from marketing.platforms where id=${changed.platform_id}::uuid`;
    return { ok: true, message: W.saved };
  })();
}


/** A BulkPublish post that was published wrongly and then deleted on the platform: put it back to «waiting» so it can be published again.
 * Auto-publish flags are cleared, so nothing goes out until a person presses «نشر الآن» again. */
async function resetPublishedBulkForRepost(sql: Sql, user: SessionUser, body: Row) {
  requirePermission(user, 'marketing.publish.now');
  requirePermission(user, 'marketing.publish_prep.manage');
  if (body.confirmedDeletedFromPlatform !== true) throw new Error(W.invalid);
  const scheduleId = id(body.scheduleId);
  const [target] = await sql<any[]>`select target.line_id,s.status,s.publish_result,p.code as platform_code
    from marketing.work_publish_targets target
    join marketing.publish_schedule s on s.id=target.schedule_id
    join marketing.platforms p on p.id=s.platform_id
    where target.schedule_id=${scheduleId}::uuid`;
  if (!target || !(await planLines(sql, user)).some(line => line.id === target.line_id)) throw new Error(W.notFound);
  if (!workPlatformUsesBulkPublish(target.platform_code) || target.status !== 'published' || target.publish_result?.provider !== 'bulkpublish') {
    throw new Error('إعادة النشر بعد الحذف متاحة لمنشورات BulkPublish المنشورة فقط');
  }
  const [changed] = await sql<any[]>`update marketing.publish_schedule set status='waiting',published_at=null,updated_at=now(),
    publish_options=publish_options-'autoPublish'-'activatedBy'-'activatedAt'-'publishNow',
    publish_result=${sql.json({ previousPublish: target.publish_result, resetForRepostBy: user.id, resetForRepostAt: new Date().toISOString() })}
    where id=${scheduleId}::uuid and status='published' returning id`;
  if (!changed) throw new Error(W.immutable);
  await sql`insert into marketing.publish_logs(schedule_id,platform,status,result,published_by)
    values(${scheduleId}::uuid,${target.platform_code},'reset_for_repost',${sql.json({ previousPostId: target.publish_result?.postId ?? null, previousPostIds: bulkPublishPostsOf(target.publish_result).map(post => post.postId), url: target.publish_result?.url ?? null })},${user.id}::uuid)`;
  return { ok: true, message: W.saved };
}

/** Read provider status only when a user explicitly requests verification. */
async function checkScheduledBulkPublish(sql: Sql, user: SessionUser, body: Row) {
  requirePermission(user, 'marketing.publish_prep.view');
  const scheduleId = id(body.scheduleId);
  const [target] = await sql<any[]>`select target.line_id,s.status,s.publish_result,p.code as platform_code
    from marketing.work_publish_targets target
    join marketing.publish_schedule s on s.id=target.schedule_id
    join marketing.platforms p on p.id=s.platform_id
    where target.schedule_id=${scheduleId}::uuid`;
  if (!target || !workPlatformUsesBulkPublish(target.platform_code) || !(await planLines(sql, user)).some(line => line.id === target.line_id)) throw new Error(W.notFound);
  if (target.status === 'published') return { ok: true, status: 'published', result: target.publish_result };
  if (target.status !== 'scheduled' || target.publish_result?.provider !== 'bulkpublish') throw new Error('لا يوجد منشور مجدول عبر BulkPublish للتحقق منه');
  const posts = bulkPublishPostsOf(target.publish_result);
  if (!posts.length) throw new Error('رقم المنشور في BulkPublish غير موجود في سجل النشر');
  // One BulkPublish post per media set (a Snapchat image carousel has one Story per image): the target is done only when ALL of them are.
  const statuses = [];
  for (const post of posts) statuses.push(await bulkPublishStatus(target.platform_code, post.postId));
  const postId = posts[0].postId;
  const failed = statuses.find(item => ['failed','error','rejected'].includes(item.status) || ['failed','error','rejected'].includes(item.providerStatus));
  const latest = failed || statuses.find(item => item.status !== 'published') || statuses[statuses.length - 1];
  if (!failed && statuses.every(item => item.status === 'published')) {
    const url = statuses.map(item => item.url).find(Boolean) || '';
    const publishedAt = statuses.map(item => item.publishedAt).filter(Boolean).sort().pop() || '';
    const [changed] = await sql<any[]>`update marketing.publish_schedule
      set status='published', published_at=coalesce(${publishedAt || null}::timestamptz,now()), publish_result=coalesce(publish_result,'{}'::jsonb) || ${sql.json({ providerStatus:'published', verifiedAt:new Date().toISOString(), url, ...(url ? { provider_post_url: url } : {}) })}::jsonb, updated_at=now()
      where id=${scheduleId}::uuid and status='scheduled' and publish_result->>'postId'=${String(postId)} returning id`;
    if (changed) await sql`insert into marketing.publish_logs(schedule_id,platform,status,result,published_by)
      values(${scheduleId}::uuid,${target.platform_code},'published',${sql.json({ postId, postIds: posts.map(post => post.postId), url })},${user.id}::uuid)`;
    return { ok: true, status: 'published', result: { ...latest, url, publishedAt }, message: `أكد BulkPublish نشر المنشور على ${bulkPublishLabel(target.platform_code)}` };
  }
  if (failed) {
    await sql`update marketing.publish_schedule set status='verification_required',
      publish_result=coalesce(publish_result,'{}'::jsonb) || ${sql.json({ providerStatus:failed.status, error:`أبلغ BulkPublish بفشل النشر${posts.length > 1 ? ` (المنشور ${failed.postId})` : ''}، يلزم التأكد قبل إعادة المحاولة` })}::jsonb,
      updated_at=now() where id=${scheduleId}::uuid and status='scheduled'`;
    return { ok: true, status:'verification_required', result:failed, message:'أبلغ BulkPublish بفشل النشر. تحقق من الحالة قبل إعادة المحاولة.' };
  }
  return { ok: true, status:'scheduled', result:latest, message:latest.status ? `حالة BulkPublish الحالية: ${latest.status}` : 'لم يرجع BulkPublish حالة نهائية؛ يظل المنشور مجدولًا' };
}

type ScheduledPostMove = { postId: number; mediaIds: number[]; scheduledAt: string };

/** Reschedule an already queued BulkPublish post in place: never create a second post. */
async function rescheduleWorkflowBulkPublish(sql: Sql, user: SessionUser, body: Row) {
  requirePermission(user, 'marketing.publish.now');
  requirePermission(user, 'marketing.publish_prep.manage');
  const scheduleId = id(body.scheduleId);
  const newDate = text(body.date, 10), newTime = text(body.time, 5);
  const newInstant = riyadhPublishIso(newDate, newTime);
  return withDatabaseAdvisoryLock(`mzj:marketing:work-publish:${scheduleId}`, async () => {
    const [target] = await sql<any[]>`select s.id,s.status,s.publish_date::text,s.publish_options,s.publish_result,s.caption,s.hashtags,s.creative_id,
      target.line_id,l.scheduled_on::text,p.activated_at,platform.code as platform_code,
      (select count(*)::int from marketing.work_publish_targets sibling join marketing.publish_schedule other on other.id=sibling.schedule_id
       where sibling.line_id=target.line_id and other.status<>'cancelled') as active_targets
      from marketing.work_publish_targets target
      join marketing.work_plan_items l on l.id=target.line_id
      join marketing.work_plans p on p.id=l.plan_id
      join marketing.publish_schedule s on s.id=target.schedule_id
      join marketing.platforms platform on platform.id=s.platform_id
      where target.schedule_id=${scheduleId}::uuid and p.is_deleted=false and l.is_deleted=false`;
    if (!target || !(await planLines(sql, user)).some(line => line.id === target.line_id)) throw new Error(W.notFound);
    if (!workPlatformUsesBulkPublish(target.platform_code) || target.status !== 'scheduled' || target.publish_result?.provider !== 'bulkpublish') {
      throw new Error('يمكن تعديل موعد منشور مجدول عبر BulkPublish فقط، قبل اكتمال النشر');
    }
    if (newDate !== target.publish_date && Number(target.active_targets) !== 1) {
      throw new Error('هذا المنتج له أكثر من منصة نشر؛ لتغيير التاريخ عدّل موعد الجدول المشترك أولًا. يمكنك تغيير الوقت فقط هنا.');
    }
    const result = target.publish_result;
    const posts = bulkPublishPostsOf(result);
    if (!posts.length) throw new Error('بيانات المنشور المجدول غير مكتملة؛ لا يمكن إعادة الجدولة بشكل آمن');
    const postId = posts[0].postId;
    let providerResult: { postId: number; status: 'scheduled'; scheduledAt: string } | undefined;
    const moved: ScheduledPostMove[] = [];
    try {
      // Every post of a multi-post publication (one Story per Snapchat image) moves together, keeping its minute offset.
      for (const [index, post] of posts.entries()) {
        const slot = riyadhMinutesAfter(newDate, newTime, index * (SNAPCHAT_STORY_SPACING_MS / 60_000));
        const rescheduled = await rescheduleBulkPublish({ platform: target.platform_code, postId: post.postId, channelId: Number(result.channelId), mediaIds: post.mediaIds,
          date: slot.date, time: slot.time, caption: [text(target.caption), text(target.hashtags)].filter(Boolean).join('\n\n') });
        moved.push({ postId: post.postId, mediaIds: post.mediaIds, scheduledAt: rescheduled.scheduledAt });
        if (!providerResult) providerResult = rescheduled;
      }
    } catch (error) {
      // PUT may have succeeded despite a network timeout. Never retry blindly.
      const message = error instanceof Error ? error.message : W.failed;
      await sql`update marketing.publish_schedule set status='verification_required',updated_at=now(),
        publish_result=coalesce(publish_result,'{}'::jsonb) || ${sql.json({ error: `تعديل الموعد يحتاج مراجعة BulkPublish: ${message}`, verificationRequired: true })}::jsonb
        where id=${scheduleId}::uuid and status='scheduled'`;
      throw new Error(`تعذر تأكيد تغيير الموعد. راجع ${posts.length > 1 ? `المنشورات ${posts.map(post => post.postId).join('، ')}` : `المنشور رقم ${postId}`} في BulkPublish قبل إعادة المحاولة: ${message}`);
    }
    if (!providerResult) throw new Error('بيانات المنشور المجدول غير مكتملة؛ لا يمكن إعادة الجدولة بشكل آمن');
    await sql.begin(async tx => {
      await tx`update marketing.publish_schedule set publish_date=${newDate}::date,
        publish_options=coalesce(publish_options,'{}'::jsonb) || ${tx.json({ publishTime: newTime })}::jsonb,
        publish_result=coalesce(publish_result,'{}'::jsonb) || ${tx.json({ scheduledAt: providerResult.scheduledAt, status: 'scheduled', ...(moved.length > 1 ? { posts: moved } : {}) })}::jsonb,
        updated_at=now() where id=${scheduleId}::uuid and status='scheduled'`;
      if (newDate !== target.publish_date) {
        await tx`update marketing.work_plan_items set scheduled_on=${newDate}::date,version=version+1,updated_at=now() where id=${target.line_id}::uuid`;
        await tx`update marketing.creatives set schedule_day=${newDate}::date where id=${target.creative_id}::uuid`;
      }
      await tx`insert into marketing.publish_logs(schedule_id,platform,status,result,published_by)
        values(${scheduleId}::uuid,${target.platform_code},'rescheduled',${tx.json({ postId, postIds: moved.map(post => post.postId), scheduledAt: providerResult.scheduledAt })},${user.id}::uuid)`;
    });
    return { ok: true, id: scheduleId, status: 'scheduled', scheduledAt: newInstant, message: `تم تغيير موعد ${bulkPublishLabel(target.platform_code)} المجدول دون إنشاء منشور جديد` };
  });
}

/** Per-post activation inside «تجهيز النشر»: only Meta + YouTube auto-publish, only with approved
 * compatible files, saved copy, and the publish-button setting on. The cron publishes at the approved hour. */
async function setLineAutoPublish(sql: Sql, user: SessionUser, body: Row, on: boolean, publishNow = false) {
  requirePermission(user, 'marketing.publish.now');
  requirePermission(user, 'marketing.publish_prep.view');
  const settings = await publishControlSettings(sql);
  if (!settings.enabled) throw new Error('زر النشر التلقائي متوقف من إعدادات التسويق');
  const lineId = id(body.lineId);
  const [visible] = (await planLines(sql, user)).filter(row => row.id === lineId);
  if (!visible) throw new Error(W.notFound);
  return sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const [plan] = await tx<any[]>`select p.id,p.review_status,p.is_deleted from marketing.work_plans p
      join marketing.work_plan_items l on l.plan_id=p.id where l.id=${lineId}::uuid for update of p`;
    if (!plan || plan.is_deleted) throw new Error(W.notFound);
    if (plan.review_status !== 'publishing') throw new Error('يجب اعتماد الحملة أو الأجندة قبل تفعيل النشر');
    const [row] = await tx<any[]>`select s.id,s.status,s.caption,s.hashtags,s.publish_options,s.publish_date::text,platform.code as platform_code,(select pt.name from marketing.platform_post_types pt where pt.id=s.post_type_id) as post_type_name,
      l.manual_post_url,
      exists(select 1 from marketing.work_publish_files f where f.schedule_id=s.id) as has_files
      from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id
      join marketing.platforms platform on platform.id=s.platform_id
      join marketing.work_plan_items l on l.id=target.line_id
      where target.line_id=${lineId}::uuid and s.status<>'cancelled' for update of s`;
    if (!row) throw new Error('احفظ تجهيز النشر أولًا');
    if (!on) {
      if (row.status !== 'waiting') throw new Error('لا يمكن إيقاف منشور بدأ نشره أو جُدول فعليًا');
      // A person stopped this post: the automatic activation must not switch it back on.
      await tx`update marketing.publish_schedule set publish_options=publish_options-'autoPublish'-'activatedBy'-'activatedAt'-'publishNow'-'autoActivated' || ${tx.json({ autoActivationOff: true })}::jsonb,updated_at=now() where id=${row.id}::uuid`;
      return { ok: true, message: 'تم إيقاف النشر التلقائي لهذا المنشور' };
    }
    if (!workPlatformPublishable(row.platform_code)) throw new Error('هذه المنصة تُنشر خارج المنصة (يدويًا)؛ احفظ رابط المنشور بعد نشره.');
    if (workPlatformUsesBulkPublish(row.platform_code) && !bulkPublishConfigured()) throw new Error('أضف BULKPUBLISH_API_KEY إلى Vercel للنشر عبر BulkPublish');
    if (row.status !== 'waiting') throw new Error('المنشور ليس في حالة انتظار');
    if (coalesce(row.manual_post_url)) throw new Error('تم تسجيل رابط هذا المنشور بالفعل');
    if (row.publish_options?.manualOnly === true || !row.has_files) throw new Error('لا توجد ملفات معتمدة بمقاس متوافق مع هذه المنصة ونوع النشر؛ لا يمكن النشر التلقائي.');
    if ((!text(row.caption) || !text(row.hashtags)) && !publishCopyOptional(row.platform_code, row.post_type_name)) throw new Error('احفظ الكابشن والهاشتاج أولًا');
    await tx`update marketing.publish_schedule set publish_options=(publish_options-'autoActivationOff') || ${tx.json({ autoPublish: true, activatedBy: user.id, activatedAt: new Date().toISOString(), ...(publishNow ? { publishNow: true } : {}), ...(body.automatic === true ? { autoActivated: true } : {}) })}::jsonb,
      updated_at=now() where id=${row.id}::uuid`;
    return { ok: true, scheduleId: String(row.id), message: `تم تفعيل النشر التلقائي: ${row.publish_date} الساعة ${text(row.publish_options?.publishTime) || '—'} بتوقيت السعودية` };
  });
}
function coalesce(value: unknown) { return String(value ?? '').trim(); }

/** «نشر الآن» inside «تجهيز النشر»: same checks as activation (approved plan, saved copy, compatible files,
 * publish-button setting, Meta/YouTube only) but publishes immediately instead of waiting for the approved hour.
 * If the provider call is never made (validation fails), the activation is rolled back so the cron cannot publish it later. */
async function publishLineNow(sql: Sql, user: SessionUser, body: Row, services: WorkflowServices) {
  const activated: any = await setLineAutoPublish(sql, user, body, true, true);
  try {
    return await publishTarget(sql, user, { scheduleId: activated.scheduleId }, services, true);
  } catch (error) {
    await sql`update marketing.publish_schedule set publish_options=publish_options-'autoPublish'-'activatedBy'-'activatedAt'-'publishNow',updated_at=now()
      where id=${activated.scheduleId}::uuid and status='waiting'`;
    throw error;
  }
}

async function activateWorkflowPlan(sql: Sql, user: SessionUser, body: Row, services: WorkflowServices) {
  requirePermission(user, 'marketing.publish.now');
  requirePermission(user, 'marketing.publish_prep.view');
  const planId = id(body.planId);
  const activated = await sql.begin(async tx => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    const [plan] = await tx<any[]>`select id,created_by,activated_at,review_status from marketing.work_plans
      where id=${planId}::uuid and is_deleted=false for update`;
    if (!plan) throw new Error(W.notFound);
    if (plan.review_status !== 'publishing') throw new Error('يجب اعتماد الحملة أو الأجندة قبل تفعيل النشر');
    const visible = await planLines(tx as unknown as Sql, user, planId);
    if (!visible.length) throw new Error(W.notFound);
    const unfinished = visible.find(line => !line.prepared_count || line.failed_count || line.prepared_count !== 1);
    if (unfinished) throw new Error('أكمل تجهيز النشر وحفظ الكابشن والهاشتاج لكل صف في جدول النشر أولًا');
    // Do not activate a schedule that has no usable, approved media. Such
    // preparation is valid for manual URL tracking, but never for providers.
    const [manualOnlyPending] = await tx<any[]>`select 1 from marketing.work_publish_targets target
      join marketing.work_plan_items line on line.id=target.line_id
      join marketing.publish_schedule s on s.id=target.schedule_id
      where line.plan_id=${planId}::uuid and line.is_deleted=false and s.status='waiting'
        and coalesce(line.manual_post_url,'')=''
        and (s.publish_options->>'manualOnly'='true' or not exists (
          select 1 from marketing.work_publish_files attached where attached.schedule_id=s.id
        )) limit 1`;
    if (manualOnlyPending) throw new Error('يوجد تجهيز للنشر اليدوي بدون ملفات بمقاس متوافق؛ احفظ رابط المنشور، أو جهّز ملفات متوافقة قبل تفعيل النشر التلقائي.');
    const [unsupported] = await tx<any[]>`select 1 from marketing.work_publish_targets target
      join marketing.work_plan_items line on line.id=target.line_id
      join marketing.publish_schedule s on s.id=target.schedule_id
      join marketing.platforms p on p.id=s.platform_id
      where line.plan_id=${planId}::uuid and line.is_deleted=false
        and (p.code <> all(${['facebook','instagram','youtube',...WORK_BULKPUBLISH_PLATFORM_CODES]}) or s.status='cancelled') limit 1`;
    if (unsupported) throw new Error('المنصة المحددة لا تدعم النشر التلقائي عبر الربط الحالي');
    const [hasTikTok] = await tx<any[]>`select 1 from marketing.work_publish_targets target join marketing.work_plan_items line on line.id=target.line_id join marketing.publish_schedule s on s.id=target.schedule_id join marketing.platforms p on p.id=s.platform_id where line.plan_id=${planId}::uuid and s.status='waiting' and p.code=any(${WORK_BULKPUBLISH_PLATFORM_CODES})
      and coalesce(line.manual_post_url,'')='' limit 1`;
    if (hasTikTok && !bulkPublishConfigured()) throw new Error('أضف BULKPUBLISH_API_KEY إلى Vercel لتفعيل الجدولة عبر BulkPublish (TikTok وLinkedIn وSnapchat)');
    await tx`update marketing.work_plans set activated_at=coalesce(activated_at,now()),
      activated_by=${user.id}::uuid,updated_at=now() where id=${planId}::uuid`;
    const bulkTargets = await tx<any[]>`select target.schedule_id::text from marketing.work_publish_targets target join marketing.work_plan_items line on line.id=target.line_id join marketing.publish_schedule s on s.id=target.schedule_id join marketing.platforms platform on platform.id=s.platform_id where line.plan_id=${planId}::uuid and s.status='waiting' and platform.code=any(${WORK_BULKPUBLISH_PLATFORM_CODES})
      and coalesce(line.manual_post_url,'')='' order by s.publish_date,s.id`;
    return { ok: true, id: planId, bulkTargets, message: 'تم تفعيل النشر حسب تواريخ جدول النشر' };
  });
  const outcomes: string[] = [];
  for (const target of activated.bulkTargets) {
    try { await publishTarget(sql, user, { scheduleId: target.schedule_id }, services); }
    catch (error) { outcomes.push(error instanceof Error ? error.message : W.failed); }
  }
  return { ok: true, id: planId, scheduledBulkPublish: activated.bulkTargets.length - outcomes.length, errors: outcomes,
    message: outcomes.length ? `تم تفعيل الخطة وجدولة ${activated.bulkTargets.length - outcomes.length} منشور عبر BulkPublish، وتعذر جدولة ${outcomes.length}؛ راجع التفاصيل قبل إعادة المحاولة.` : activated.bulkTargets.length ? `تم تفعيل الخطة وجدولة ${activated.bulkTargets.length} منشور عبر BulkPublish في مواعيدها المحددة.` : activated.message };
}

/** Invoked by protected cron only. A pending scheduled post is attempted once;
 * ambiguous provider responses must remain verification_required, not retried. */
/** Prepares and activates every complete post of an approved agenda (approved final file + saved caption and hashtags) whose
 *  publishing day is within the next 7 days (Asia/Riyadh), so nobody has to press «تفعيل النشر» post by post.
 *  It reuses the interactive path (savePreparation + setLineAutoPublish) as the person who switched the feature on, so every
 *  gate is the same: approved plan, compatible files, publish-button setting, permissions. Never touches past days, posts with a
 *  recorded link, manual-only formats (Google Business video), posts a person stopped, or posts whose hour passed more than an hour ago. */
export async function runAutoActivation(sql: Sql, services: WorkflowServices) {
  const result = { enabled: false, activated: 0, skipped: 0, failed: 0, errors: [] as string[] };
  const settings = await getAutoActivationSettings(sql);
  if (!settings.enabled || !settings.enabledBy) return result;
  result.enabled = true;
  if (!(await publishControlSettings(sql)).enabled) return result;
  const owner = await loadUserProfile(settings.enabledBy);
  if (!owner) { result.failed = 1; result.errors.push('مستخدم التفعيل التلقائي غير نشط'); return result; }
  const [clock] = await sql<{ today: string; minutes: number }[]>`select (now() at time zone 'Asia/Riyadh')::date::text as today,
    (extract(hour from now() at time zone 'Asia/Riyadh')*60+extract(minute from now() at time zone 'Asia/Riyadh'))::int as minutes`;
  const candidates = await sql<any[]>`select l.id::text as line_id,l.version,l.scheduled_on::text as scheduled_on,l.post_type_id::text as post_type_id,
      l.caption,l.hashtags,pt.name as post_type_name,lower(pf.code) as platform_code,i.media_kind,target.schedule_id::text as schedule_id,
      coalesce(target.publish_options->>'manualOnly','')='true' as was_manual
    from marketing.work_plan_items l
    join marketing.work_plans pl on pl.id=l.plan_id
    join marketing.work_items i on i.id=l.product_id
    join marketing.work_tasks t on t.id=i.task_id
    join marketing.platform_post_types pt on pt.id=l.post_type_id
    join marketing.platforms pf on pf.id=pt.platform_id
    left join lateral (select tg.schedule_id,s.status,s.publish_options from marketing.work_publish_targets tg
      join marketing.publish_schedule s on s.id=tg.schedule_id where tg.line_id=l.id and s.status<>'cancelled'
      order by s.created_at desc limit 1) target on true
    where pl.kind='agenda' and pl.review_status='publishing' and pl.is_deleted=false and l.is_deleted=false and t.is_deleted=false
      and l.post_type_id is not null
      and l.scheduled_on between (now() at time zone 'Asia/Riyadh')::date and (now() at time zone 'Asia/Riyadh')::date + 7
      and coalesce(l.manual_post_url,'')='' and ((btrim(coalesce(l.caption,''))<>'' and btrim(coalesce(l.hashtags,''))<>'') or (lower(pf.code) like '%snap%' and pt.name ~* 'spotlight|سبوت[[:space:]]*لايت'))
      and exists(select 1 from marketing.work_item_files jf join marketing.files f on f.id=jf.file_id
        where jf.item_id=i.id and jf.category='final' and f.status='ready')
      and not exists(select 1 from marketing.work_publish_targets stopped join marketing.publish_schedule ss on ss.id=stopped.schedule_id
        where stopped.line_id=l.id and ss.status='cancelled' and ss.publish_options->>'autoActivationOff'='true')
      and (target.schedule_id is null or (target.status='waiting' and target.publish_options->>'autoPublish' is distinct from 'true'
        and target.publish_options->>'autoActivationOff' is distinct from 'true'))
    order by l.scheduled_on,l.id limit 20`;
  if (!candidates.length) return result;
  const hours = await getBulkPublishSettings(sql);
  for (const row of candidates) {
    const code = String(row.platform_code || ''), name = String(row.post_type_name || '');
    // Only Google Business video is published by hand (no scheduler can).
    if (!workPlatformPublishable(code) || workManualOnlyPublish(code, name, row.media_kind)) { result.skipped++; continue; }
    const [hour, minute] = defaultPublishTimeFor(hours, code, name).split(':').map(Number);
    // A post whose hour has already passed today is published now (never after 21:00).
    void hour; void minute;
    if (row.scheduled_on === clock.today && clock.minutes > 21 * 60) { result.skipped++; continue; }
    try {
      // A post saved as manual-only (no size-matching file at that time) is prepared again: any ready final file is now accepted.
      if (!row.schedule_id || row.was_manual) await savePreparation(sql, owner, { lineId: row.line_id, version: row.version, formatIds: [row.post_type_id], caption: row.caption, hashtags: row.hashtags }, services);
      await setLineAutoPublish(sql, owner, { lineId: row.line_id, automatic: true }, true);
      result.activated++;
    } catch (failure) {
      result.failed++;
      if (result.errors.length < 5) result.errors.push(`${row.line_id}: ${failure instanceof Error ? failure.message : W.failed}`);
    }
  }
  return result;
}

/** A post claimed as «processing» that never finished (the serverless call was cut off before it could record a result) is put back to
 * «waiting» after 30 minutes so the next tick publishes it. It happens once per post: a post that gets stuck a second time is left
 * for a person, so a post that really is on the platform can never be re-sent in a loop. Only the auto-published platforms are touched. */
export const STUCK_PROCESSING_MINUTES = 30;
export async function resetStuckProcessingPublications(sql: Sql) {
  const reset = await sql<any[]>`update marketing.publish_schedule s
    set status='waiting',updated_at=now(),
      publish_result=jsonb_build_object('autoResetAt',now(),'autoResetFrom','processing','autoResetAfterMinutes',${STUCK_PROCESSING_MINUTES}::int)
    from marketing.platforms pl
    where pl.id=s.platform_id and pl.code in ${sql(['facebook','instagram','youtube',...WORK_BULKPUBLISH_PLATFORM_CODES])}
      and s.status='processing' and s.updated_at<now()-make_interval(mins=>${STUCK_PROCESSING_MINUTES}::int)
      and s.publish_result->>'autoResetAt' is null
      and exists(select 1 from marketing.work_publish_targets target where target.schedule_id=s.id)
    returning s.id::text as schedule_id,pl.code as platform_code`;
  for (const row of reset) {
    await sql`insert into marketing.publish_logs(schedule_id,platform,status,error)
      values(${row.schedule_id}::uuid,${row.platform_code},'auto_reset_stuck',${`أُعيد النشر تلقائيًا بعد ${STUCK_PROCESSING_MINUTES} دقيقة بلا نتيجة`})`.catch(() => undefined);
  }
  return reset.length;
}

export async function runDueWorkflowPublications(sql: Sql, services: WorkflowServices) {
  await assertMarketingWorkflowReady(sql);
  await resetStuckProcessingPublications(sql).catch(() => 0);
  // Complete posts are activated first, so the due-publication query below sees them in the same tick.
  const autoActivation = await runAutoActivation(sql, services).catch(failure => ({ enabled: true, activated: 0, skipped: 0, failed: 1, errors: [failure instanceof Error ? failure.message : W.failed] }));
  const atTimeCodes = bulkPublishAtTimeCodes(await getBulkPublishSettings(sql));
  const heldCodes = atTimeCodes.length ? atTimeCodes : ['__none__'];
  const due = await sql<any[]>`select target.schedule_id::text,coalesce(nullif(s.publish_options->>'activatedBy','')::uuid,p.activated_by,p.created_by)::text as publisher_id
    from marketing.work_publish_targets target
    join marketing.work_plan_items line on line.id=target.line_id
    join marketing.work_plans p on p.id=line.plan_id
    join marketing.work_items item on item.id=line.product_id
    join marketing.work_tasks task on task.id=item.task_id
    join marketing.publish_schedule s on s.id=target.schedule_id
    join marketing.platforms publish_platform on publish_platform.id=s.platform_id
    where publish_platform.code in ${sql(['facebook','instagram','youtube',...WORK_BULKPUBLISH_PLATFORM_CODES])}
      and (p.activated_at is not null or s.publish_options->>'autoPublish'='true')
      and p.is_deleted=false and line.is_deleted=false
      and task.is_deleted=false and s.status='waiting'
      and coalesce(line.manual_post_url,'')='' and s.publish_options->>'manualOnly' is distinct from 'true'
      -- Meta/YouTube: date AND the approved hour (Asia/Riyadh): nothing goes out before its time.
      -- BulkPublish platforms are queued at the provider ahead of time, so they are not time-gated here.
      and ((publish_platform.code in ${sql(WORK_BULKPUBLISH_PLATFORM_CODES)} and publish_platform.code not in ${sql(heldCodes)}) or (s.publish_date + coalesce(nullif(s.publish_options->>'publishTime','')::time,time '00:00')) <= (now() at time zone 'Asia/Riyadh'))
    order by s.publish_date,s.created_at,s.id limit 12`;
  const results: { scheduleId: string; ok: boolean; error?: string }[] = [];
  for (const target of due) {
    try {
      const owner = await loadUserProfile(target.publisher_id);
      if (!owner) throw new Error('مستخدم تفعيل النشر غير نشط');
      await publishTarget(sql, owner, { scheduleId: target.schedule_id }, services);
      results.push({ scheduleId: target.schedule_id, ok: true });
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : W.failed;
      results.push({ scheduleId: target.schedule_id, ok: false, error: message });
      // A post that could not even start stays «waiting»; keep the reason on it so the owner and the manager can see why (no status change, no retry storm).
      await sql`update marketing.publish_schedule set publish_result=coalesce(publish_result,'{}'::jsonb) || ${sql.json({ blockedError: message.slice(0, 300), blockedAt: new Date().toISOString() })}::jsonb
        where id=${target.schedule_id}::uuid and status='waiting'`.catch(() => undefined);
    }
  }
  // Confirm BulkPublish posts whose time has passed so «scheduled» becomes «published» and the link is recorded automatically.
  const pending = await sql<any[]>`select target.schedule_id::text,coalesce(p.activated_by,p.created_by)::text as publisher_id
    from marketing.work_publish_targets target
    join marketing.publish_schedule s on s.id=target.schedule_id
    join marketing.platforms pl on pl.id=s.platform_id
    join marketing.work_plan_items line on line.id=target.line_id
    join marketing.work_plans p on p.id=line.plan_id
    where s.status='scheduled' and s.publish_result->>'provider'='bulkpublish' and pl.code in ${sql(WORK_BULKPUBLISH_PLATFORM_CODES)}
      and nullif(s.publish_result->>'scheduledAt','')::timestamptz < now() - interval '3 minutes'
    order by s.updated_at limit 10`;
  let confirmed = 0;
  for (const target of pending) {
    try {
      const owner = await loadUserProfile(target.publisher_id);
      if (!owner) continue;
      const checked: any = await checkScheduledBulkPublish(sql, owner, { scheduleId: target.schedule_id });
      if (checked?.status === 'published') confirmed++;
    } catch { /* leave scheduled; a person can verify manually */ }
  }
  // Some platforms (TikTok especially) confirm the post before the public link exists. Keep asking for up to 48 hours until the link is stored.
  const missingLink = await sql<any[]>`select s.id::text as schedule_id,s.publish_result->>'postId' as post_id,pl.code as platform_code
    from marketing.work_publish_targets target
    join marketing.publish_schedule s on s.id=target.schedule_id
    join marketing.platforms pl on pl.id=s.platform_id
    where s.status='published' and s.publish_result->>'provider'='bulkpublish' and pl.code in ${sql(WORK_BULKPUBLISH_PLATFORM_CODES)}
      and coalesce(s.publish_result->>'url','')='' and s.published_at > now() - interval '48 hours'
    order by s.updated_at limit 10`;
  let linked = 0;
  for (const row of missingLink) {
    try {
      const latest = await bulkPublishStatus(row.platform_code, Number(row.post_id));
      if (!latest.url) continue;
      await sql`update marketing.publish_schedule set publish_result=coalesce(publish_result,'{}'::jsonb) || ${sql.json({ url: latest.url, provider_post_url: latest.url })}::jsonb,updated_at=now()
        where id=${row.schedule_id}::uuid and status='published' and coalesce(publish_result->>'url','')=''`;
      linked++;
    } catch { /* try again on the next tick */ }
  }
  return { ok: true, checked: due.length, published: results.filter(r => r.ok).length, errors: results.filter(r => !r.ok).length, bulkChecked: pending.length, bulkConfirmed: confirmed, bulkLinked: linked, autoActivation };
}

/** Old native endpoints must not mutate records owned by the rebuilt workflow. */
export async function assertLegacyMarketingTarget(sql: Sql, body: Row) {
  const actions = new Set(['save_entity_creative','delete_entity_creative','save_campaign_budgets','receive_task','upload_template',
    'review_template','toggle_task_action','reject_task','complete_task','move_to_publishing','attach_final_file','prepare_final_upload',
    'commit_final_file_upload','cancel_final_upload','attach_final_media_group','prepare_task_folder_upload','verify_task_folder_upload',
    'delete_task_folder_item','prepare_upload','mark_file_ready','cancel_file_upload','delete_first_file','save_publish_prep',
    'discard_manual_publish_entry','remove_publish_prep_entry','publish_now','save_links','archive_entity','delete_entity']);
  if (!actions.has(String(body.action))) return;
  const identifiers = new Set<string>();
  function collect(value: unknown, depth = 0) {
    if (depth > 8 || identifiers.size > 1500) throw new Error(W.invalid);
    if (typeof value === 'string' && uuidPattern.test(value)) identifiers.add(value);
    else if (Array.isArray(value)) value.forEach(item => collect(item, depth + 1));
    else if (value && typeof value === 'object') Object.values(value).forEach(item => collect(item, depth + 1));
  }
  collect(body);
  if (!identifiers.size) return;
  await assertMarketingWorkflowReady(sql);
  const ids = [...identifiers];
  const [owned] = await sql<any[]>`select 1 where
    exists(select 1 from marketing.work_tasks where id=any(${ids}::uuid[])) or
    exists(select 1 from marketing.work_items where id=any(${ids}::uuid[])) or
    exists(select 1 from marketing.work_plans where id=any(${ids}::uuid[])) or
    exists(select 1 from marketing.work_plan_items where id=any(${ids}::uuid[])) or
    exists(select 1 from marketing.tasks where id=any(${ids}::uuid[]) and workflow_product_id is not null) or
    exists(select 1 from marketing.creatives where id=any(${ids}::uuid[]) and notes ? 'workflowProductId') or
    exists(select 1 from marketing.publish_schedule where (id=any(${ids}::uuid[]) or group_id=any(${ids}::uuid[])) and publish_options ? 'workflowProductId') or
    exists(select 1 from marketing.files where id=any(${ids}::uuid[]) and category in('workflow-idea','workflow-final'))`;
  if (owned) throw new Error(W.immutable);
}

/** Native functions handed to the strategy draft flow (no duplicated rules). */
const strategyDraftDeps: StrategyDraftDeps = { createPlan, changePlanReview, revisePlan: revisePlanFromDraft, loadItems, canReviewPlan };

/** Same «إرسال للمراجعة» as the draft screen; used by the manager after the owner approved the month draft. */
export async function submitAgentAgendaDraft(sql: Sql, user: SessionUser, body: Record<string, unknown>) {
  return submitStrategyDraft(sql, user, body, strategyDraftDeps);
}

/** Dispatch only the rebuilt marketing workflow; unrelated systems/routes are untouched. */
export async function handleMarketingWorkflow(request: VercelRequest, response: VercelResponse, sql: Sql, user: SessionUser, services: WorkflowServices): Promise<boolean> {
  const resource = text(request.query.resource), body = request.method === 'POST' ? queryBody(request) : {};
  const action = text(body.action);
  if (!resource.startsWith('work_') && !action.startsWith('work_')) return false;
  // Catalog checks are read-only. The only DDL path is an explicit, protected
  // superadmin action, never a dashboard load or a normal publishing request.
  if (request.method === 'GET' && resource === 'work_schema_status') {
    // The dashboard upgrade control must also recognize NEW review states and
    // immutable revision/rater schema. A plan-only readiness check would report
    // "ready" on existing installations and hide the migration button forever.
    const status = await marketingPlanScheduleSchemaStatus(sql);
    const structure = await marketingWorkflowStructureStatus(sql);
    let reviewSchemaReady = false;
    if (status.baseReady) {
      const [review] = await sql<{ revision_policy: boolean; terminal_rejection: boolean;
        reviewers: boolean; revision_numbers: boolean; editing_state: boolean; rejected_state: boolean }[]>`
        select
          exists(select 1 from marketing.workflow_migrations where code='schema-8') as revision_policy,
          exists(select 1 from marketing.workflow_migrations where code='schema-9') as terminal_rejection,
          to_regclass('marketing.work_rating_reviewers') is not null as reviewers,
          exists(select 1 from information_schema.columns where table_schema='marketing'
            and table_name='work_item_review_notes' and column_name='revision_number') as revision_numbers,
          exists(select 1 from pg_constraint where conrelid=to_regclass('marketing.work_items')
            and conname='work_items_status_check' and pg_get_constraintdef(oid) like '%editing%') as editing_state,
          exists(select 1 from pg_constraint where conrelid=to_regclass('marketing.work_items')
            and conname='work_items_status_check' and pg_get_constraintdef(oid) like '%rejected%') as rejected_state`;
      reviewSchemaReady = Boolean(review?.revision_policy && review.terminal_rejection && review.reviewers &&
        review.revision_numbers && review.editing_state && review.rejected_state);
    }
    const [planReview] = status.baseReady
      ? await sql<{ ready:boolean }[]>`select exists(select 1 from marketing.workflow_migrations where code='schema-12') as ready`
      : [{ ready:false }];
    const [publicationDates] = status.baseReady
      ? await sql<{ ready:boolean }[]>`select exists(select 1 from marketing.workflow_migrations where code='schema-14')
        and exists(select 1 from information_schema.columns where table_schema='marketing'
          and table_name='work_plan_items' and column_name='manual_published_on') as ready`
      : [{ ready:false }];
    const [performance] = status.baseReady
      ? await sql<{ ready: boolean }[]>`select exists(select 1 from marketing.workflow_migrations where code='schema-11') as ready`
      : [{ ready: false }];
    // schema-21 can be missing even when the original workflow tables are ready.
    // Surface this separately so an authorized admin can complete the upgrade.
    const executorDatesReady = status.baseReady ? await planExecutorDatesSchemaReady(sql) : false;
    const [draftReviewNoteSchema] = status.baseReady
      ? await sql<{ ready: boolean }[]>`select exists(select 1 from information_schema.columns
        where table_schema='marketing' and table_name='strategy_plan_drafts' and column_name='submission_note') as ready`
      : [{ ready: false }];
    response.status(200).json({ ok: true, ...status,
      performanceReady: Boolean(performance?.ready), planReviewReady: Boolean(planReview?.ready),
      executorDatesReady, draftReviewNotesReady: Boolean(draftReviewNoteSchema?.ready),
      publicationDatesReady: Boolean(publicationDates?.ready),
      publishSettingsReady: !(await publishControlSettings(sql)).migrationRequired,
      planReviewersReady: await planReviewerTableReady(sql),
      campaignGoalsReady: Boolean((await sql<{ ready:boolean }[]>`select to_regclass('marketing.work_campaign_goals') is not null as ready`)[0]?.ready),
      strategyDraftsReady: status.baseReady ? await marketingStrategyDraftsReady(sql) : false,
      ready: Boolean(status.ready && structure.ready && reviewSchemaReady && planReview?.ready && publicationDates?.ready && await planReviewerTableReady(sql)),
      missing: [...status.missing, ...structure.missing],
      canUpgrade: hasPermission(user, 'platform.superadmin') });
    return true;
  }
  if (request.method === 'POST' && action === 'work_upgrade_schema') {
    requirePermission(user, 'platform.superadmin');
    await ensureMarketingWorkflowSchema();
    // A successful migration must also satisfy the SAME guard used by all
    // workflow reads. Never report success based on schedule columns alone.
    await assertMarketingWorkflowReady(sql);
    const upgraded = await marketingPlanScheduleSchemaStatus(sql);
    const structure = await marketingWorkflowStructureStatus(sql);
    response.status(200).json({ ok: true, ready: upgraded.ready && structure.ready && await planReviewerTableReady(sql), performanceReady: true,
      baseReady: upgraded.baseReady, missing: [...upgraded.missing, ...structure.missing],
      message: 'تم تحديث جداول التسويق بنجاح دون حذف البيانات' });
    return true;
  }
  await assertMarketingWorkflowReady(sql);
  let result: any;
  if (request.method === 'GET') {
    if (resource === 'work_version') {
      if (!['marketing.dashboard.view','marketing.database.view','marketing.products.view','marketing.publish_prep.view','marketing.receipt_calendar.view'].some(permission => hasPermission(user, permission))) throw new Error(W.denied);
      const [row] = await sql<any[]>`select md5(concat_ws('|',
        (select max(updated_at)::text from marketing.work_tasks),
        (select max(updated_at)::text from marketing.work_plans),
        (select max(updated_at)::text from marketing.work_plan_items),
        (select max(updated_at)::text from marketing.publish_schedule),
        (select max(updated_at)::text from marketing.campaigns),
        (select max(updated_at)::text from marketing.agendas))) as version`;
      result = { ok: true, version: row.version };
    } else if (resource === 'work_meta') {
      const meta = await services.meta(sql, user, false);
      const enabled = new Set((await sql<any[]>`select user_id::text from core.user_systems where system_code='marketing' and is_enabled=true`).map(row => row.user_id));
      result = { ...meta, users: [], departments: meta.departments.map((department: any) => ({ ...department, users: department.users.filter((member: any) => enabled.has(member.id)) })), capabilities: workflowCapabilities(user), userId: user.id };
    } else if (resource === 'work_campaign_goal_settings') {
      result = await campaignGoalSettings(sql,user);
    } else if (resource === 'work_plan_reviewers') {
      result = await planReviewersSettings(sql,user);
    } else if (resource === 'work_publish_button_settings') {
      if (!hasPermission(user, 'settings.marketing.view') && !hasPermission(user, 'settings.marketing.manage') && !hasPermission(user, 'marketing.dashboard.view')) throw new Error(W.denied);
      result = { ok: true, ...(await publishControlSettings(sql)), canManage: canManagePublishControls(user) };
    } else if (resource === 'work_dashboard') {
      if (!hasPermission(user,'marketing.dashboard.view') && !(await canReviewPlan(sql,user))) throw new Error(W.denied);
      result = { ok: true, tasks: await taskList(sql, user), lines: await planLines(sql, user), capabilities: workflowCapabilities(user), canReviewPlans:await canReviewPlan(sql,user), canExceptCampaignLinkTiming:isPlatformAdmin(user), userId:user.id };
    } else if (resource === 'work_publish_campaign_catalog') {
      // Same authorized dashboard/preparation audience; the catalog read stays
      // inside the existing read-only workflow transaction.
      if (!hasPermission(user,'marketing.dashboard.view') && !hasPermission(user,'marketing.publish_prep.view') && !(await canReviewPlan(sql,user))) throw new Error(W.denied);
      const {listPublishCatalog,publishCatalogDetails}=await import('../_publish-campaign-catalog.js');
      if (text(request.query.campaignId)) result = await publishCatalogDetails(sql,request.query.platform,request.query.accountId,request.query.campaignId);
      else {
        // Hidden campaigns, and campaigns merged into another approved campaign, are not offered for linking.
        const {listReportMerges}=await import('../_marketing-report-merges.js');
        const {listCampaignExclusions}=await import('../_marketing-campaign-exclusions.js');
        const {isCampaignExcluded}=await import('../../shared/campaign-exclusions.js');
        const planId=/^[0-9a-f-]{36}$/i.test(text(request.query.planId))?text(request.query.planId):'';
        const [listed,merges,exclusions]=await Promise.all([listPublishCatalog(sql,request.query.platform),listReportMerges(sql),listCampaignExclusions(sql)]);
        const taken=new Set(merges.filter(merge=>merge.planId&&merge.planId!==planId).flatMap(merge=>merge.memberKeys));
        // A campaign these posts are already linked to stays visible so the link can be completed or changed.
        const own=planId?await sql<{provider:string;account_id:string;campaign_id:string}[]>`select distinct a.platform as provider,a.account_id,a.campaign_id from marketing.strategy_campaign_links a join marketing.work_plan_items l on l.id=a.line_id where l.plan_id=${planId}::uuid and not l.is_deleted`:[];
        const linked=new Set(own.map(row=>JSON.stringify([row.provider,row.account_id,row.campaign_id])));
        result = {...listed,rows:listed.rows.filter(row=>linked.has(row.key)||(!taken.has(row.key)&&!isCampaignExcluded(exclusions,row.platform,row.accountId,row.campaignId)))};
      }
    } else if (resource === 'work_strategy_drafts') {
      if (!hasPermission(user,'marketing.dashboard.view') && !(await canReviewPlan(sql,user))) throw new Error(W.denied);
      result = await strategyDraftsForDashboard(sql, user);
    } else if (resource === 'work_strategy_draft') {
      result = await strategyDraftDetail(sql, user, id(request.query.id));
    } else if (resource === 'work_plan_executor_dates') {
      result = await getPlanExecutorDates(sql, user, request.query as Row, {
        canReviewPlan: () => canReviewPlan(sql, user),
        canViewPlan: async planId => (await planLines(sql, user, planId)).length > 0,
      });
    } else if (resource === 'work_agenda_idea_dates') {
      result = await getAgendaIdeaSchedule(sql, user, id(request.query.planId), await canReviewPlan(sql,user));
    } else if (resource === 'work_plan_products') {
      result = await planProductRows(sql, user, id(request.query.planId));
    } else if (resource === 'work_strategy_report') {
      result = await strategyPlanReport(sql, user, request.query as Row, loadItems);
    } else if (resource === 'work_strategy_plan_products') {
      result = await strategyPlanProducts(sql, user, { productManager: productManager(user), manager: isManager(user), departments: departmentScope(user) });
    } else if (resource === 'work_strategy_products') {
      result = await strategyProducts(sql, user, { productManager: productManager(user), manager: isManager(user), departments: departmentScope(user) }, loadItems);
    } else if (resource === 'work_marketing_tracking') {
      result = await marketingIdeaTracking(sql,user,request.query);
    } else if (resource === 'work_task') {
      if (!hasPermission(user, 'marketing.task.view_assigned') && !hasPermission(user, 'marketing.task.view_all') && !hasPermission(user, 'marketing.database.view') && !hasPermission(user, 'marketing.task.review') && !(await canGradeWorkItem(sql,user))) throw new Error(W.denied);
      result = await withCarouselCounts(sql, await taskSummary(sql, user, id(request.query.id)));
    } else if (resource === 'work_evaluation_settings') {
      result = await evaluationSettings(sql, user);
    } else if (resource === 'work_ratings') {
      result = await ratingsReport(sql, user, request.query);
    } else if (resource === 'work_products') {
      requirePermission(user, 'marketing.products.view'); result = { ok: true, rows: await products(sql, user), canCreateManual: canAddManualKeywordsProduct(user) };
    } else if (resource === 'work_product') {
      if (!hasPermission(user, 'marketing.products.view') && !hasPermission(user, 'marketing.publish_prep.view')) throw new Error(W.denied);
      result = { ok: true, product: await productVisible(sql, user, id(request.query.id)) };
    } else if (resource === 'work_database') result = await database(sql, user, services);
    else if (resource === 'work_calendar') result = await calendar(sql, user, request);
    else if (resource === 'work_plan') {
      if (!hasPermission(user, 'marketing.database.view') && !hasPermission(user, 'marketing.dashboard.view') && !(await canReviewPlan(sql,user))) throw new Error(W.denied);
      result = await planDetails(sql, user, id(request.query.id));
    }
    else if (resource === 'work_publishing') {
      requirePermission(user, 'marketing.publish_prep.view');
      const visibleProducts = await products(sql, user);
      const [lines, drafts] = await Promise.all([planLines(sql, user), productDrafts(sql, visibleProducts)]);
      result = { ok: true, products: visibleProducts, lines, drafts, capabilities: workflowCapabilities(user) };
    } else if (resource === 'work_prep') result = await preparationDetail(sql, user, id(request.query.id), services);
    else if (resource === 'work_file') {
      await services.streamFile(sql, id(request.query.id), user, response, text(request.query.download) === '1', mediaByteRange(request.headers.range)); return true;
    } else { response.status(404).json({ ok: false, error: W.notFound }); return true; }
  } else if (request.method === 'POST') {
    if (action === 'work_reserve') result = await reserveTask(sql, body, user);
    else if (action === 'work_create_task') result = await createTask(sql, body, user);
    else if (action === 'work_save_item') result = await saveItem(sql, body, user);
    else if (action === 'work_submit_capture_link') result = await submitCaptureLink(sql, body, user);
    else if (action === 'work_add_item_formats') result = await addItemFormats(sql, body, user);
    else if (action === 'work_remove_item_format') result = await removeItemFormat(sql, body, user);
    else if (action === 'work_submit') result = await submitItem(sql, body, user);
    else if (action === 'work_request_deadline_exception') result = await requestDeadlineException(sql, body, user);
    else if (action === 'work_approve_deadline_exception') result = await decideDeadlineException(sql, body, user, 'approved');
    else if (action === 'work_reject_deadline_exception') result = await decideDeadlineException(sql, body, user, 'rejected');
    else if (action === 'work_ask_inquiry') result = await askItemInquiry(sql, body, user);
    else if (action === 'work_answer_inquiry') result = await answerItemInquiry(sql, body, user);
    else if (action === 'work_review') result = await reviewItem(sql, body, user);
    else if (action === 'work_decline_revision') result = await respondToItemRevision(sql, body, user, false);
    else if (action === 'work_accept_revision') result = await respondToItemRevision(sql, body, user, true);
    else if (action === 'work_unapprove') result = await unapproveItem(sql, body, user);
    else if (action === 'work_reorder_final_files') result = await reorderFinalFiles(sql, body, user);
    else if (action === 'work_save_evaluation_setting') result = await manageEvaluationSetting(sql, user, body);
    else if (action === 'work_save_rating') {
      const item = await visibleItem(sql, user, id(body.itemId));
      if (!(await canGradeWorkItem(sql,user))) throw new Error(W.denied);
      result = await saveItemRating(sql, user, body, item);
    }
    else if (action === 'work_save_rejected_rating') {
      if (!(await canGradeWorkItem(sql,user))) throw new Error(W.denied);
      const rejectedId = id(body.itemId);
      const [rejected] = await sql<any[]>`select r.item_id,r.task_id,r.assigned_to
        from marketing.work_rejected_items r join marketing.work_tasks t on t.id=r.task_id
        where r.item_id=${rejectedId}::uuid and t.is_deleted=false`;
      if (!rejected) throw new Error(W.notFound);
      await taskVisible(sql,user,String(rejected.task_id));
      result = await saveRejectedItemRating(sql,user,body,rejected);
    }
    else if (action === 'work_manage_note') {
      // Immutable revision notes are created only by work_review/revise.
      throw new Error('ملاحظات التعديل لا يمكن تعديلها أو حذفها بعد الحفظ');
    }
    else if (action === 'work_action') result = await toggleAction(sql, body, user);
    else if (action === 'work_prepare_upload') result = await prepareUpload(sql, body, user);
    else if (action === 'work_commit_upload') result = await commitUpload(sql, body, user);
    else if (action === 'work_remove_upload') result = await removeUpload(sql, body, user);
    else if (action === 'work_create_manual_keywords_product') result = await createManualKeywordsProduct(sql, user);
    else if (action === 'work_create_plan') result = await createPlan(sql, body, user);
    else if (action === 'work_strategy_save_entry') result = await saveStrategyDraftEntry(sql, user, body);
    else if (action === 'work_save_plan_executor_dates') result = await savePlanExecutorDates(sql, user, body, {
      canReviewPlan: () => canReviewPlan(sql, user),
      canViewPlan: async planId => (await planLines(sql, user, planId)).length > 0,
    });
    else if (action === 'work_strategy_save_entry_dates') result = await saveStrategyDraftEntryDates(sql, user, body);
    else if (action === 'work_strategy_save_line_copy') result = await saveStrategyLineCopy(sql, user, body, planLines);
    else if (action === 'work_strategy_save_draft') result = await saveStrategyDraftSettings(sql, user, body);
    else if (action === 'work_strategy_delete_draft') result = await deleteStrategyDraft(sql, user, body);
    else if (action === 'work_strategy_submit_draft') result = await submitStrategyDraft(sql, user, body, strategyDraftDeps);
    else if (action === 'work_strategy_reopen_draft') result = await reopenStrategyDraft(sql, user, body);
    else if (action === 'work_refresh_snapchat_link_catalog') {
      if (!hasPermission(user,'marketing.publish_prep.manage') && !(await canReviewPlan(sql,user))) throw new Error(W.denied);
      const {refreshSnapchatLinkCatalog}=await import('./refresh-snapchat-link-catalog.js');
      result=await refreshSnapchatLinkCatalog(sql,body.accountId,body.campaignId);
    }
    else if (action === 'work_refresh_ads_catalog') {
      // X / LinkedIn identities are written here (a write request). The catalog GET above runs in a read-only
      // transaction and must never write.
      if (!hasPermission(user,'marketing.dashboard.view') && !hasPermission(user,'marketing.publish_prep.view') && !(await canReviewPlan(sql,user))) throw new Error(W.denied);
      const platform=text(body.platform);
      if (platform && platform!=='x' && platform!=='linkedin') throw new Error('منصة غير مدعومة');
      const {ensureWindsorAdsCatalog}=await import('../_direct-windsor-ads.js');
      const outcomes=await ensureWindsorAdsCatalog(sql,platform,body.force===true);
      result={ok:true,outcomes};
    }
    else if (action === 'work_strategy_link_campaign') result = await linkStrategyCampaign(sql, user, body, strategyDraftDeps);
    else if (action === 'work_save_item_copy') result = await saveItemCopy(sql, body, user);
    else if (action === 'work_approve_plan_executor_dates') result = await approvePlanExecutorDateChanges(sql, user, body);
    else if (action === 'work_plan_review') result = await changePlanReview(sql, user, body);
    else if (action === 'work_save_plan_publisher_rating') result = await savePlanPublisherRating(sql, user, body);
    else if (action === 'work_save_plan_reviewers') result = await savePlanReviewers(sql, user, body);
    else if (action === 'work_save_campaign_goal') result = await manageCampaignGoal(sql,user,body);
    else if (action === 'work_delete_campaign_goal') result = await manageCampaignGoal(sql,user,body,true);
    else if (action === 'work_save_campaign_platform_goals') result = await saveCampaignGoals(sql,user,body);
    else if (action === 'work_update_plan') result = await updatePlanRows(sql, user, body);
    else if (action === 'work_update_plan_funding') result = await updatePlanFunding(sql, user, body);
    else if (action === 'work_update_plan_agenda_window') result = await updatePlanAgendaWindow(sql, user, body);
    else if (action === 'work_reschedule_agenda_ideas') result = await saveAgendaIdeaSchedule(sql, user, id(body.planId), await canReviewPlan(sql,user), body.changes);
    else if (action === 'work_save_plan_post_url') result = await savePlanPostUrl(sql, user, body);
    else if (action === 'work_save_prep_campaign_link') result = await savePrepCampaignLink(sql, user, body);
    else if (action === 'work_restore_plan_post_url') result = await restorePlanPostUrl(sql, user, body);
    else if (action === 'work_correct_plan_published_on') result = await correctPlanPublicationDate(sql, user, body);
    else if (action === 'work_activate_line') result = await setLineAutoPublish(sql, user, body, true);
    else if (action === 'work_deactivate_line') result = await setLineAutoPublish(sql, user, body, false);
    else if (action === 'work_publish_line_now') result = await publishLineNow(sql, user, body, services);
    else if (action === 'work_activate_plan') {
      const settings = await publishControlSettings(sql);
      if (!settings.enabled) throw new Error('زر النشر التلقائي متوقف من إعدادات التسويق');
      result = await activateWorkflowPlan(sql, user, body, services);
    }
    else if (action === 'work_save_publish_button_settings') result = await savePublishControlSettings(sql, user, body);
    else if (action === 'work_delete_campaign' || action === 'work_delete_plan') result = await deleteWorkflowPlan(sql, user, id(body.id));
    else if (action === 'work_delete_task') result = await deleteWorkflowTask(sql, user, id(body.id));
    else if (action === 'work_save_product_draft') result = await saveProductDraft(sql, user, body);
    else if (action === 'work_sync_agenda_strategy') {
      if (!hasPermission(user,'marketing.publish_prep.manage') && !(await canReviewPlan(sql,user))) throw new Error(W.denied);
      const agendaId = id(body.planId);
      const visible = await planLines(sql,user,agendaId);
      if (!visible.length || visible[0].kind !== 'agenda') throw new Error(W.notFound);
      result = await sendAgendaPublicationSnapshot(sql,agendaId);
    }
    else if (action === 'work_save_prep') result = await savePreparation(sql, user, body, services);
    else if (action === 'work_reset_publication') result = await resetPublicationAfterCheck(sql, user, body);
    else if (action === 'work_reset_published_repost') result = await resetPublishedBulkForRepost(sql, user, body);
    else if (action === 'work_publish') result = await publishTarget(sql, user, body, services);
    else if (action === 'work_tiktok_status' || action === 'work_bulk_status') result = await checkScheduledBulkPublish(sql, user, body);
    else if (action === 'work_tiktok_reschedule' || action === 'work_bulk_reschedule') result = await rescheduleWorkflowBulkPublish(sql, user, body);
    else { response.status(404).json({ ok: false, error: W.notFound }); return true; }
    // Audit metadata, never inline attachment bytes or provider credentials.
    await sql`insert into audit.activity_log(user_id,system_code,action,entity_type,entity_id,after_data)
      values(${user.id}::uuid,'marketing',${action},'marketing_workflow',${text(result?.id || body.itemId || body.lineId || body.scheduleId)},
        ${sql.json({ action, itemId: text(body.itemId), lineId: text(body.lineId) })})`.catch(error => console.error('Marketing workflow audit failed', error));
  } else { response.status(405).json({ ok: false, error: W.invalid }); return true; }
  response.status(200).json(result);
  return true;
}
