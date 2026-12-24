import { normalizeMarketingPublishFormat, publishFormatRequiresImages, publishFormatRequiresVideo } from './marketing-publishing.js';

export type WorkMediaKind = 'image' | 'video';
export type WorkItemStatus = 'in_progress' | 'submitted' | 'revision' | 'editing' | 'approved' | 'rejected' | 'inquiry';
/** States an executor can ask a question from; after the answer the item returns to exactly this state. */
export const WORK_INQUIRY_RETURN_STATES = ['in_progress', 'editing', 'revision', 'submitted'] as const;
export type WorkItemInquiry = {
  id: string; question: string; asked_by_name: string; asked_at: string; status_before: string;
  answer: string | null; answered_by_name: string; answered_at: string | null;
};
/** Only the product acceptance/rejection criterion is binary; all others keep 0,1,2,3. */
export function isBinaryProductDecisionCriterion(name: unknown): boolean {
  const normalized = String(name ?? '').toLowerCase()
    .replace(/[\u064b-\u065f\u0670]/g,'').replace(/[\u0622\u0623\u0625]/g,'ا').replace(/\s+/g,' ').trim();
  return /قبول\s*(?:او|\/)\s*رفض\s*المنتج/.test(normalized);
}

export type WorkPlanKind = 'agenda' | 'campaign';
export type WorkFormat = { id: string; platform_id: string; platform_name: string; platform_code: string; name: string; width?: number | null; height?: number | null;
  /** Typed size profile (type + aspect ratio + orientation + platforms, no pixels). */
  media_type?: WorkMediaKind | null; aspect_ratio?: string | null; orientation?: string | null; platform_codes?: string[] | null };
export type WorkFile = { id: string; name: string; mime_type: string; file_size: number; category: 'idea' | 'final'; format_id: string; status: string; order_index?: number };
export type WorkItem = {
  id: string; task_id: string; department_id: string; department_name: string; assigned_to: string; assignee_name: string;
  media_kind: WorkMediaKind; delivery_mode?: 'files' | 'drive_link'; capture_url?: string | null; capture_submitted_at?: string | null; creative_treatment?: string;
  carousel_count?: number; idea_name: string; idea: string; explanation?: string; caption?: string; hashtags?: string; formats: WorkFormat[]; due_on: string | null; status: WorkItemStatus;
  files: WorkFile[]; review_note: string; review_note_type_id?: string | null; review_note_type_name?: string | null;
  review_notes?: WorkItemReviewNote[];
  inquiries?: WorkItemInquiry[];
  latest_review_event?: { action: string; note: string; actor_name: string; created_at: string } | null;
  format_reviews?: Array<{ format_id: string; status: 'submitted' | 'approved' | 'revision'; submitted_at?: string | null; approved_at?: string | null }>;
  rating?: WorkItemRating | null; version: number; approved_at?: string | null; submitted_at?: string | null;
  requirement_number?: number; // 1-based order of the requirement inside its original task.
  delivery_status?: 'on_time' | 'late' | 'exception_approved' | null;
  deadline_exception?: { id: string; status: 'pending' | 'approved' | 'rejected'; request_note: string; requested_at: string; decision_note?: string; decided_at?: string | null; decided_by_name?: string } | null;
  pending_uploads?: { id: string; name: string; category: string }[];
  sort_order: number; task_name?: string; task_no?: string; actions?: { id: string; name: string; completed: boolean; admin_only: boolean; is_final_approval: boolean }[];
};
export type WorkItemReviewNote = {
  id: string; category_id: string | null; category_name: string;
  note: string; created_at: string; updated_at: string; revision_number: number | null;
  author_name: string; responded_at: string | null; executor_response?: 'accepted' | 'declined' | null;
};
export type WorkItemRating = {
  percentage: number; scores: Array<{ criterionId: string; criterionName: string; score: number }>;
  created_at: string; updated_at: string; reviewer_name: string;
};
export type WorkEvaluationSetting = { id: string; name: string; sort_order: number; is_active: boolean };
export type WorkEvaluationSettings = { ok: true; categories: WorkEvaluationSetting[]; criteria: WorkEvaluationSetting[]; canManage: boolean;
  reviewers: Array<{slot: number; user_id: string; name: string}>;
  reviewerOptions: Array<{id: string; name: string}>; };

export type WorkTask = {
  id: string; task_no: string; name: string; type_id: string; type_name: string; created_at: string; created_by: string;
  status: 'active' | 'completed' | 'empty'; due_from: string | null; due_to: string | null; product_count: number;
  approved_count: number; readiness: number; version: number; completed_at?: string | null; items?: WorkItem[];
  submitted_on_time_count?: number; submitted_late_count?: number;
  capture_on_time_count?: number; capture_late_count?: number;
  /** Permission-scoped executor names, ideas and requirement dates for dashboard keyword search. */
  assignee_names?: string[]; search_ideas?: string[]; search_briefs?: string[]; due_dates?: string[];
};
export type WorkProduct = WorkItem & { task_no: string; task_name: string; released_at: string; statement: string; idea_code?: string; manual_product?: boolean; capture_product?: boolean;
  /** Earliest planned publication date in a linked active agenda (read-only). */
  publish_on?: string | null;
  /** Strategy flow: category and draft/plan code (رقم الطلب) when the product came from a strategy draft. */
  strategy_category?: string; strategy_order_no?: string; strategy_pending?: boolean };
export type WorkPlanLine = {
  id: string; plan_id: string; plan_no: string; kind: WorkPlanKind; name: string; scheduled_on: string;
  review_status?: 'in_progress' | 'revision' | 'submitted' | 'publishing' | 'published'; review_note?: string; review_revision?: number;
  caption?: string; hashtags?: string;
  manual_post_url?: string; manual_published_on?: string | null; effective_post_url?: string;
  published_on?: string | null; publication_timing?: 'on_time' | 'late' | 'overdue' | 'excused' | null;
  campaign_link_exception_reason?: string | null;
  published_ready?: boolean; created_by?: string; creator_name?: string; plan_created_at?: string; approved_by_name?: string | null; approved_at?: string | null;
  funding_from?: string | null; funding_to?: string | null; agenda_from?: string | null; agenda_to?: string | null;
  post_type_id?: string | null; platform_id?: string | null; platform_name?: string | null; post_type_name?: string | null; platform_code?: string | null; budget_amount?: number; activated_at?: string | null;
  campaign_platform_goals?: import('./marketing-campaign-goals.js').CampaignPlatformGoals[] | null;
  product_id: string; idea_name: string; product_idea?: string; task_no: string; task_name: string;
  requirement_number?: number; assignee_name?: string; media_kind: WorkMediaKind;
  prepared_count: number; published_count: number; scheduled_count?: number; failed_count: number; status: string; files?: WorkFile[];
  /** Server-derived permission for approved agenda dates; never inferred by the client. */
  can_reschedule_agenda_ideas?: boolean;
  /** Per-post automatic publishing set inside «تجهيز النشر» (Meta + YouTube only). */
  auto_publish_on?: boolean | null; auto_manual_only?: boolean | null; auto_publish_time?: string | null; target_status?: string | null; target_schedule_id?: string | null;
  /** Whether the source product has at least one persisted ready FINAL file; format compatibility is checked when publishing. */
  final_file_ready?: boolean;
  /** Strategy flow only: the draft this plan came from, the per-idea funding
   * date, and the «تقارير الحملات» campaign that marks the line as published. */
  strategy_draft_id?: string | null; strategy_funding_on?: string | null; strategy_product_pending?: boolean;
  strategy_campaign_link?: { platform: string; accountId: string; campaignId: string; campaignName: string; adGroupId?: string | null; adGroupName?: string | null; adId?: string | null; adName?: string | null; creativeId?: string | null; linkedOn: string | null; pendingCreative?: boolean; catalogHasAds?: boolean } | null;
};
export type WorkCapabilities = { createTask: boolean; editTask: boolean; review: boolean; manageFormats: boolean; createAgenda: boolean; createCampaign: boolean; products: boolean; prepare: boolean; publish: boolean; viewAll: boolean };

/** Whether the selected platform has an implemented automatic-publishing adapter.
 * Work plans created before platform selection may not contain platform_code.
 * Such plans remain editable but cannot be activated for automatic publishing. */
export function workPlatformSupportsAutoPublish(platformCode: WorkPlanLine['platform_code']): boolean {
  return typeof platformCode === 'string' && (WORK_AUTO_PUBLISH_PLATFORMS as readonly string[]).includes(platformCode);
}

/** Platforms the marketing platform publishes to itself (Meta + YouTube). TikTok, Snapchat,
 * LinkedIn and Google are handled outside (Zernio / manual) and never auto-publish here. */
export const WORK_AUTO_PUBLISH_PLATFORMS = ['facebook', 'instagram', 'youtube'] as const;

/** Platforms published through BulkPublish (scheduled there; never the direct Meta/YouTube APIs).
 * Keys are the BulkPublish provider keys; `aliases` are the marketing.platforms.code spellings that map to each. */
export const WORK_BULKPUBLISH_PLATFORM_ALIASES = {
  tiktok: ['tiktok'],
  linkedin: ['linkedin'],
  snapchat: ['snapchat', 'snap'],
  google_my_business: ['google', 'google-ads', 'google_business', 'google_my_business', 'gmb', 'googlebusiness'],
  x: ['x', 'twitter'],
} as const;
export type WorkBulkPublishKey = keyof typeof WORK_BULKPUBLISH_PLATFORM_ALIASES;
export const WORK_BULKPUBLISH_PLATFORM_CODES: string[] = Object.values(WORK_BULKPUBLISH_PLATFORM_ALIASES).flat();

/** Maps a platform code to its BulkPublish provider key, or null for platforms published directly (Meta, YouTube) or manually. */
export function workBulkPublishKey(platformCode: unknown): WorkBulkPublishKey | null {
  const code = typeof platformCode === 'string' ? platformCode : '';
  for (const [key, aliases] of Object.entries(WORK_BULKPUBLISH_PLATFORM_ALIASES)) if ((aliases as readonly string[]).includes(code)) return key as WorkBulkPublishKey;
  return null;
}
export function workPlatformUsesBulkPublish(platformCode: unknown): boolean { return workBulkPublishKey(platformCode) !== null; }
/** True when the platform can be published by the platform itself, directly or through BulkPublish. */
export function workPlatformPublishable(platformCode: unknown): boolean {
  return workPlatformSupportsAutoPublish(platformCode as string) || workPlatformUsesBulkPublish(platformCode);
}

/** Post types no scheduler can publish: Google Business video (BulkPublish Compose offers Google only under «Post»). It is published by hand, then the link is saved.
 * TikTok has no Story in BulkPublish: its «ستوري» type publishes the idea's file as a TikTok video (video file) or photo slideshow (images). */
export function workManualOnlyPublish(platformCode: unknown, formatName: unknown, mediaKind: unknown): string | null {
  const key = workBulkPublishKey(platformCode);
  if (key === 'google_my_business' && mediaKind === 'video') return 'Google Business لا يدعم منشورات الفيديو؛ أضف الفيديو يدويًا في قسم الصور في الملف التجاري ثم احفظ الرابط.';
  return null;
}

/** Approved publishing hours (Asia/Riyadh) per platform and format. */
export function defaultWorkPublishTime(platformCode: string | null | undefined, formatName: string | null | undefined): string {
  const format = normalizeMarketingPublishFormat(String(formatName || ''));
  if (platformCode === 'instagram') return format === 'story' ? '11:00' : format === 'photo_post' || format === 'carousel' || format === 'post' ? '12:00' : '19:00';
  if (platformCode === 'facebook') return format === 'story' ? '17:45' : format === 'photo_post' || format === 'carousel' || format === 'post' ? '12:30' : '17:00';
  if (platformCode === 'youtube') return '18:00';
  return '20:00';
}

/** Aspect ratio a platform post type needs: from its pixels when configured, else from its format. */
export function workTargetAspectRatio(target: Pick<WorkFormat, 'name' | 'width' | 'height'>, kind: WorkMediaKind): string | null {
  const width = Number(target.width), height = Number(target.height);
  if (width > 0 && height > 0) {
    if (width * 5 === height * 4) return '4:5';
    if (width * 16 === height * 9) return '9:16';
    if (width === height) return '1:1';
    if (width * 9 === height * 16) return '16:9';
  }
  const format = normalizeMarketingPublishFormat(String(target.name || ''));
  if (format === 'story' || format === 'reel' || format === 'short') return '9:16';
  if (format === 'photo_post' || format === 'carousel') return '4:5';
  if (format === 'video') return '16:9';
  if (format === 'post') return kind === 'video' ? '16:9' : '4:5';
  return null;
}

/** A typed (pixel-less) size profile serves a platform post type when media type, aspect ratio
 * and platform all agree. Legacy pixel formats never use this branch. */
export function workProfileMatchesTarget(source: WorkFormat, target: WorkFormat, kind: WorkMediaKind): boolean {
  if (source.width != null || source.height != null || !source.aspect_ratio) return false;
  if (source.media_type && source.media_type !== kind) return false;
  if (workTargetAspectRatio(target, kind) !== source.aspect_ratio) return false;
  const codes = Array.isArray(source.platform_codes) ? source.platform_codes : [];
  return !codes.length || codes.includes(String(target.platform_code));
}

export function supportsWorkMedia(kind: WorkMediaKind, postTypeName: string): boolean {
  const text = String(postTypeName || '').toLowerCase();
  const explicitVideo = /video|\u0641\u064a\u062f\u064a\u0648/.test(text);
  const explicitImage = /photo|image|\u0635\u0648\u0631|\u0635\u0648\u0631\u0629|\u0635\u0648\u0631\u0647/.test(text);
  if (explicitVideo && !explicitImage) return kind === 'video';
  if (explicitImage && !explicitVideo) return kind === 'image';
  const format = normalizeMarketingPublishFormat(text);
  if (publishFormatRequiresVideo(format)) return kind === 'video';
  if (publishFormatRequiresImages(format)) return kind === 'image';
  return true; // A generic Story/Post supports either medium; settings remain the source.
}

/** First publishing day governed by the stricter media-kind rules below.
 * Anything dated before it (the November agendas/campaigns) keeps the legacy rule. */
export const WORK_MEDIA_RULES_FROM = '2026-12-01';
const SPOTLIGHT_TYPE = /spotlight|\u0633\u0628\u0648\u062a\s*\u0644\u0627\u064a\u062a/i;

/** Date-aware variant of supportsWorkMedia.
 *  - date before 2026-12-01 (legacy plans): identical to supportsWorkMedia.
 *  - date on/after 2026-12-01, or no date yet (new selections): Spotlight is video only. */
/** TikTok «ستوري» publishes the same video as «ريل/فيديو», so a video gets only one of them (no duplicate post).
 *  Applies to new selections from this date; plans dated earlier keep their lines. */
export const TIKTOK_VIDEO_STORY_BLOCKED_FROM = '2026-12-17';
export function isDuplicateTikTokVideoStory(kind: WorkMediaKind, platformCode: unknown, postTypeName: string, date?: string | null): boolean {
  const day = String(date || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < TIKTOK_VIDEO_STORY_BLOCKED_FROM) return false;
  return kind === 'video' && /tik|\u062a\u064a\u0643/i.test(String(platformCode || '')) &&
    /story|\u0633\u062a\u0648\u0631\u064a/i.test(String(postTypeName || ''));
}
export function supportsWorkMediaOn(kind: WorkMediaKind, postTypeName: string, date?: string | null, platformCode?: unknown): boolean {
  if (platformCode !== undefined && isDuplicateTikTokVideoStory(kind, platformCode, postTypeName, date)) return false;
  const day = String(date || '').slice(0, 10);
  const legacy = /^\d{4}-\d{2}-\d{2}$/.test(day) && day < WORK_MEDIA_RULES_FROM;
  if (!legacy && SPOTLIGHT_TYPE.test(String(postTypeName || ''))) return kind === 'video';
  return supportsWorkMedia(kind, postTypeName);
}

export function finalCoverage(item: Pick<WorkItem, 'formats' | 'files'> & Partial<Pick<WorkItem, 'media_kind'>>): boolean {
  return item.formats.length > 0 && item.formats.every(format => {
    const files = item.files.filter(file => file.category === 'final' && file.format_id === format.id && file.status === 'ready');
    if (!files.length || (item.media_kind === 'video' && files.length !== 1)) return false;
    if (normalizeMarketingPublishFormat(format.name) === 'carousel' && files.length < 2) return false;
    return !item.media_kind || files.every(file => workFileMatches(item.media_kind!, file.name, file.mime_type));
  });
}
/** Only unfinished output formats can be sent for review.  When requireComplete
 * is true, wait until EVERY configured format is either already approved,
 * already awaiting review, or has a complete set of newly uploaded finals.
 * This prevents automatic submission after just the first size of a task. */
export function workFormatsReadyForReview(item: Pick<WorkItem, 'formats' | 'files' | 'format_reviews' | 'media_kind'>,
  requireComplete = false): WorkFormat[] {
  const reviewStatuses = new Map((item.format_reviews || []).map(row => [row.format_id, row.status]));
  const reviewable = item.formats.filter(format => !['approved', 'submitted', 'revision'].includes(reviewStatuses.get(format.id) || '')
    && finalCoverage({ formats: [format], files: item.files, media_kind: item.media_kind }));
  if (!requireComplete) return reviewable;
  if (!reviewable.length || item.formats.some(format => {
    const status = reviewStatuses.get(format.id);
    return status !== 'approved' && status !== 'submitted' && !reviewable.some(ready => ready.id === format.id);
  })) return [];
  return reviewable;
}

/** Reuse an approved final file for another platform only when its media
 * kind and exact configured output dimensions agree. Keep task files intact. */
export function matchingWorkflowPublishFiles(
  files: WorkFile[], taskFormats: WorkFormat[], target: WorkFormat, kind: WorkMediaKind,
): WorkFile[] {
  // Prefer precisely the requested type. When reusing from another platform,
  // select ONE compatible source format, never mix unrelated images/videos
  // from several task formats merely because their dimensions agree.
  const matchingFiles = (formatId: string) => files.filter(file => file.category === 'final' &&
    file.status === 'ready' && file.format_id === formatId &&
    workFileMatches(kind, file.name, file.mime_type));
  const exact = matchingFiles(target.id);
  if (exact.length) return exact;
  for (const source of taskFormats) {
    if (source.width != null && source.height != null && target.width != null && target.height != null &&
      Number(source.width) === Number(target.width) && Number(source.height) === Number(target.height)) {
      const compatible = matchingFiles(source.id);
      if (compatible.length) return compatible;
    }
    if (workProfileMatchesTarget(source, target, kind)) {
      const compatible = matchingFiles(source.id);
      if (compatible.length) return compatible;
    }
  }
  return [];
}

/** Existing tasks (December onwards) may carry sizes that differ from the new catalog. Such an
 * approved product is still accepted for automatic publishing: the ready final files of the
 * format whose aspect ratio is closest to what the post type needs are used. */
export function fallbackWorkPublishFiles(
  files: WorkFile[], taskFormats: WorkFormat[], target: WorkFormat, kind: WorkMediaKind,
): WorkFile[] {
  const wanted = workTargetAspectRatio(target, kind);
  const ratio = (value: string | null | undefined) => { const [w, h] = String(value || '').split(':').map(Number); return w > 0 && h > 0 ? w / h : null; };
  const want = ratio(wanted);
  let best: { files: WorkFile[]; distance: number } | null = null;
  for (const source of taskFormats) {
    const ready = files.filter(file => file.category === 'final' && file.status === 'ready' && file.format_id === source.id &&
      workFileMatches(kind, file.name, file.mime_type));
    if (!ready.length) continue;
    const have = Number(source.width) > 0 && Number(source.height) > 0 ? Number(source.width) / Number(source.height) : ratio(source.aspect_ratio);
    const distance = want != null && have != null ? Math.abs(Math.log(have / want)) : 5;
    if (!best || distance < best.distance) best = { files: ready, distance };
  }
  return best ? best.files : [];
}

/**
 * Each requirement contributes equally to the parent task: 0 before its
 * final outputs are complete, 50 after complete final uploads, and 100 once
 * the reviewer approves them. A rejected requirement is 100% ready
 * (terminal decision), but never becomes an approved product. Both screens
 * use these same milestones.
 */
export function workItemReadiness(item: Pick<WorkItem, 'status' | 'formats' | 'files'> & Partial<Pick<WorkItem, 'media_kind' | 'format_reviews' | 'delivery_mode' | 'capture_url'>>): number {
  // Photographer requirement: the Drive link is the delivery (50%), and the reviewer's approval completes it (100%).
  if (item.delivery_mode === 'drive_link') return item.status === 'approved' || item.status === 'rejected' ? 100 : item.capture_url ? 50 : 0;
  // Rejection closes the requirement without producing an approved product.
  // Retain its denominator and record the terminal decision as 100% readiness.
  if (item.status === 'rejected') return 100;
  if (!item.formats.length) return 0;
  const byFormat = new Map((item.format_reviews || []).map(format => [format.format_id, format.status]));
  const total = item.formats.reduce((sum, format) => {
    const uploaded = finalCoverage({ formats: [format], files: item.files, media_kind: item.media_kind });
    if (!uploaded) return sum;
    const approved = byFormat.get(format.id) === 'approved' ||
      (!item.format_reviews && item.status === 'approved');
    return sum + (approved ? 100 : 50);
  }, 0);
  return Math.round(total * 10 / item.formats.length) / 10;
}
/** A reviewer may act on uploaded final files without waiting for the executor
 * to press Submit. Approved formats stay locked; a format sent for revision
 * becomes reviewable again only after the executor uploads a NEW final file. */
export function workReviewableFormats(
  item: Pick<WorkItem, 'formats' | 'files' | 'media_kind'> & Partial<Pick<WorkItem, 'format_reviews'>>,
  decision: 'approve' | 'revise',
): WorkFormat[] {
  const states = new Map((item.format_reviews || []).map(row => [row.format_id, row.status]));
  return item.formats.filter(format => {
    const state = states.get(format.id);
    if (state === 'approved' || state === 'revision') return false;
    const uploaded = item.files.some(file => file.category === 'final' && file.status === 'ready' && file.format_id === format.id);
    if (!uploaded) return false;
    return decision === 'revise' || finalCoverage({ formats: [format], files: item.files, media_kind: item.media_kind });
  });
}

export function workReadiness(items: Array<Pick<WorkItem, 'status' | 'formats' | 'files'> & Partial<Pick<WorkItem, 'media_kind' | 'format_reviews' | 'delivery_mode' | 'capture_url'>>>) {
  const total = items.length;
  let approved = 0;
  let resolved = 0;
  let readinessPoints = 0;
  for (const item of items) {
    const itemPercent = workItemReadiness(item);
    readinessPoints += itemPercent;
    if (itemPercent === 100) {
      resolved += 1;
      if (item.status !== 'rejected') approved += 1;
    }
  }
  const requirementCount = items.length;
  return { total, approved, percent: requirementCount ? Math.round(readinessPoints * 10 / requirementCount) / 10 : 0,
    complete: requirementCount > 0 && resolved === requirementCount };
}
export function isWorkDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
export function isTerminalApproval(name: unknown): boolean {
  return String(name || '').replace(/[\s\-\u2013\u2014_]+/g, '').includes('\u0627\u0639\u062a\u0645\u0627\u062f\u0627\u0644\u0645\u0646\u062a\u062c100%');
}
/** The preview is intentionally NOT an inventory of uploaded final assets.
 * A normal image/video post displays only its first matching approved file;
 * a genuinely carousel-labelled work item can display its ordered image set.
 * Publishing itself still uses its full original approved file selection. */
export function selectWorkflowPreviewFiles(
  files: WorkFile[], kind: WorkMediaKind,
  labels: { postTypeName?: string | null; formatName?: string | null; ideaName?: string | null; taskName?: string | null },
): { files: WorkFile[]; carousel: boolean } {
  const labelled = kind === 'image' && Object.values(labels).some(value =>
    normalizeMarketingPublishFormat(value) === 'carousel');
  // More than one ready image in the same output format is a carousel on every platform, whatever the post type is called.
  const perFormat = new Map<string, number>();
  for (const file of files) if (file.category === 'final' && file.status === 'ready' && workFileMatches(kind, file.name, file.mime_type))
    perFormat.set(file.format_id, (perFormat.get(file.format_id) || 0) + 1);
  const carousel = kind === 'image' && (labelled || [...perFormat.values()].some(count => count > 1));
  const suitable = files.filter(file => file.category === 'final' && file.status === 'ready' &&
    workFileMatches(kind, file.name, file.mime_type));
  const ordered = suitable.map((file, position) => ({ file, position }))
    .sort((a, b) => (a.file.order_index ?? a.position) - (b.file.order_index ?? b.position) || a.position - b.position)
    .map(entry => entry.file);
  // When the stored plan has several final output formats, carousel frames must
  // come from ONE source format rather than duplicate every format's exports.
  const sets = new Map<string, WorkFile[]>();
  if (carousel) for (const file of ordered) sets.set(file.format_id, [...(sets.get(file.format_id) || []), file]);
  const carouselFiles = carousel ? [...sets.values()].sort((a, b) => b.length - a.length)[0] || [] : [];
  return { files: carousel ? carouselFiles : ordered.slice(0, 1), carousel: carouselFiles.length > 1 };
}

export function workFileMatches(kind: WorkMediaKind, name: string, mime: string): boolean {
  return kind === 'image'
    ? /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(name) && (!mime || mime === 'application/octet-stream' || mime.startsWith('image/'))
    : /\.(mp4|mov|m4v|webm)$/i.test(name) && (!mime || mime === 'application/octet-stream' || mime.startsWith('video/'));
}
export function ideaFileAllowed(name: string) { return /\.(docx?|xlsx?)$/i.test(name); }
export function workDate(value: unknown) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : '';
  return String(value || '').slice(0, 10);
}

export function workRatingLevel(value: number) {
  return value >= 100 ? { label: 'ممتاز', stars: 5, css: 'excellent' } :
    value >= 90 ? { label: 'جيد', stars: 4, css: 'good' } :
    value >= 60 ? { label: 'مقبول', stars: 3, css: 'acceptable' } :
    value >= 50 ? { label: 'ضعيف', stars: 2, css: 'weak' } :
    { label: 'غير مناسب', stars: 1, css: 'unsuitable' };
}

/** Photography requirements that belong to the ideas this user executes. Siblings are joined by the strategy
 * idea code when both have one, otherwise by the idea title. */
export function linkedCaptureItemIds(
  items: Array<{ id: string; assigned_to?: string | null; delivery_mode?: string | null; idea_name?: string | null }>,
  userId: string,
  ideaCodeOf: (itemId: string) => string = () => '',
): Set<string> {
  const own = items.filter(item => item.assigned_to === userId);
  const title = (item: { idea_name?: string | null }) => String(item.idea_name || '').trim();
  return new Set(items.filter(item => item.delivery_mode === 'drive_link' && own.some(mine => {
    const code = ideaCodeOf(item.id), ownCode = ideaCodeOf(mine.id);
    if (code && ownCode) return code === ownCode;
    return title(mine) !== '' && title(mine) === title(item);
  })).map(item => item.id));
}
