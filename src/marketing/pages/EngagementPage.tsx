import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Archive,
  ArrowClockwise,
  ArrowCounterClockwise,
  ChatCircleDots,
  CheckCircle,
  DotsThreeVertical,
  FacebookLogo,
  Heart,
  InstagramLogo,
  LinkSimple,
  MagnifyingGlass,
  ShareNetwork,
  TiktokLogo,
  Trash,
  UsersThree,
  YoutubeLogo,
  XCircle,
} from "@phosphor-icons/react";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { Modal } from "../../components/Modal";
import { marketingDate, marketingFetch, marketingQuery } from "../api";
import { EngagementResultDetail } from "../components/EngagementResultDetail";
import { CampaignReportPage } from "../components/CampaignReportPage";
import { TikTokAdsPanel } from "../components/TikTokAdsPanel";
import "../reporting/report.css";
import { ConnectedAccountsOverview } from "../components/ConnectedAccountsOverview";
import { CompactFollowerChart, TopEngagedSocialPost } from "../components/CompactFollowerChart";
import {
  marketingResultPlatformLabel,
  marketingResultSourceLabel,
  type EngagementResultGroup,
  type EngagementResultsPayload,
} from "../engagementResults";
import { MarketingAlert, MarketingPage } from "../components/MarketingPage";

type SubscriptionResult = {
  platform: "facebook" | "instagram";
  field?: string;
  ok: boolean;
  accountId?: string;
  accountName?: string;
  host?: string;
  endpoint?: string;
  linkedPageId?: string;
  activationMode?: string;
  note?: string;
  subscribedFields?: string[];
  grantedScopes?: string[];
  requiredScopes?: string[];
  missingScopes?: string[];
  error?: string;
  errorDetails?: { status?: number | null; type?: string; code?: number | null; subcode?: number | null; traceId?: string; host?: string; path?: string };
};

type EngagementSummary = {
  posts: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  views: number;
  reach: number;
  crmLeads: number;
  engagements: number;
  commentEvents: number;
  likeEvents: number;
  shareEvents: number;
};

type MetaAccount = {
  platform: 'facebook' | 'instagram';
  accountId: string;
  accountName: string;
  connected: boolean;
  followers: number | null;
  discoveredCount: number;
  fans: number | null;
  mediaCount: number | null;
  dailyChange: number | null;
  monthlyChange: number | null;
  likesTotal: number | null;
  likesMeasuredCount: number;
  topPost: {
    providerId: string; caption: string; permalink: string; publishedAt: string;
    likes: number | null; comments: number | null; shares: number | null; engagementTotal: number;
  } | null;
  snapshots: Array<{ date: string; followers: number }>;
  state: {
    backfill_complete: boolean;
    last_recent_at: string | null;
    last_backfill_at: string | null;
    last_success_at: string | null;
    last_error: string | null;
  } | null;
};

type Payload = {
  rows: any[];
  accounts: MetaAccount[];
  engagements: any[];
  comments: any[];
  summary: EngagementSummary;
  results: EngagementResultsPayload;
  webhook: { callbackUrl: string; verifyTokenConfigured: boolean; subscriptionResults?: SubscriptionResult[] };
};

type RecordStatus = "active" | "archived" | "all";
type ManageEntity = "post" | "engagement";
type ManageOperation = "archive" | "restore" | "delete" | "delete_customer";
type PageView = "engagement" | "accounts" | "report";
type PostOrigin = "all" | "system" | "meta";

const EMPTY_SUMMARY: EngagementSummary = {
  posts: 0,
  likes: 0,
  comments: 0,
  shares: 0,
  saves: 0,
  views: 0,
  reach: 0,
  crmLeads: 0,
  engagements: 0,
  commentEvents: 0,
  likeEvents: 0,
  shareEvents: 0,
};

function count(value: unknown) { return Number(value || 0).toLocaleString("ar-SA-u-nu-latn"); }
function optionalCount(value: unknown) { return value === null || value === undefined ? "—" : count(value); }
function followerChange(value: number | null) { return value === null ? "لا توجد مقارنة بعد" : `${value > 0 ? "+" : ""}${count(value)}`; }
function accountDates() {
  const fields = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const field = (name: string) => fields.find(x => x.type === name)?.value || '01';
  const dateTo = `${field('year')}-${field('month')}-${field('day')}`;
  const previous = new Date(`${dateTo}T12:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 13);
  return { dateFrom: previous.toISOString().slice(0,10), dateTo };
}
function platformLabel(platform: string) { return marketingResultPlatformLabel(platform); }
function sourceLabel(platform: string) {
  if (platform === "facebook") return "بوست فيس بوك";
  if (platform === "instagram") return "بوست انستجرام";
  if (platform === "youtube") return "فيديو YouTube";
  if (platform === "tiktok") return "منشور TikTok";
  if (platform === "snapchat") return "منشور Snapchat";
  return marketingResultSourceLabel(platform);
}
const VISIBLE_META_POSTS_PER_PLATFORM = 5;
const AUTO_META_RETRY_DELAY_MS = 12_000;
const POST_PAGE_SIZE = 40;
const ENGAGEMENT_PAGE_SIZE = 30;

type DirectMetaResult = {
  id?: string;
  platform: 'facebook' | 'instagram';
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  error?: string;
};

// Both the automatic and single-post refresh routes return the same Meta
// result records. Keep their platform and share fields in one contract so the
// page cannot pass an incomplete response type to applyDirectMetaResults.
type DirectMetaRefreshResponse = {
  updated: number;
  failed: number;
  skipped?: boolean;
  deferred?: boolean;
  results: DirectMetaResult[];
};

function visibleMetaPostIds(rows: any[]): string[] {
  const perPlatform: Record<'facebook' | 'instagram', number> = { facebook: 0, instagram: 0 };
  const ids: string[] = [];
  for (const row of rows) {
    if (row.publication_origin !== 'meta' || row.archived_at) continue;
    const platform = String(row.platform || '');
    if (platform !== 'facebook' && platform !== 'instagram') continue;
    if (perPlatform[platform] >= VISIBLE_META_POSTS_PER_PLATFORM) continue;
    const id = String(row.id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) continue;
    perPlatform[platform]++;
    ids.push(id);
  }
  return ids;
}

function platformIcon(platform: string, size: number) {
  if (platform === "facebook") return <FacebookLogo size={size} weight="fill" />;
  if (platform === "instagram") return <InstagramLogo size={size} weight="fill" />;
  if (platform === "youtube") return <YoutubeLogo size={size} weight="fill" />;
  if (platform === "tiktok") return <TiktokLogo size={size} weight="fill" />;
  return null;
}
function recordMatchesStatus(row: any, status: RecordStatus) {
  if (status === "all") return true;
  return status === "archived" ? Boolean(row.archived_at) : !row.archived_at;
}
function processingLabel(status: string) {
  if (status === "created") return "عميل جديد";
  if (status === "reused") return "عميل موجود";
  if (status === "failed") return "فشل التحويل";
  if (status === "ignored") return "تم التجاهل";
  return "قيد المعالجة";
}
function pageView(value: string | null): PageView {
  return value === "campaigns" || value === "meta_ads" || value === "report" ? "report" : value === "accounts" ? "accounts" : "engagement";
}

export function EngagementPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState<Payload | null>(null);
  const activeLoad = useRef<AbortController | null>(null);
  const loadSequence = useRef(0);
  const [loading, setLoading] = useState(false);
  const openedAutoRefresh = useRef(false);
  const mountedPage = useRef(false);
  const [autoRefreshStatus, setAutoRefreshStatus] = useState<"idle" | "loading" | "updated" | "pending" | "failed">("idle");
  const [autoRefreshDetail, setAutoRefreshDetail] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [subscriptionResults, setSubscriptionResults] = useState<SubscriptionResult[]>([]);
  const [subscriptionOpen, setSubscriptionOpen] = useState(false);
  const [webhookOpen, setWebhookOpen] = useState(false);
  const [selectedResult, setSelectedResult] = useState<EngagementResultGroup | null>(null);
  const [view, setView] = useState<PageView>(() => pageView(searchParams.get("view")));
  const [accountRange, setAccountRange] = useState(accountDates);
  const [organicRefresh, setOrganicRefresh] = useState(0);
  const [campaignRefreshToken, setCampaignRefreshToken] = useState(0);
  const [campaignReportLoading, setCampaignReportLoading] = useState(false);
  const [tiktokAdsImportOpen, setTiktokAdsImportOpen] = useState(false);
  const [platform, setPlatform] = useState("");
  const [search, setSearch] = useState("");
  const [postStatus, setPostStatus] = useState<RecordStatus>("active");
  const [postOrigin, setPostOrigin] = useState<PostOrigin>("all");
  const [engagementStatus, setEngagementStatus] = useState<RecordStatus>("active");
  const [postPage, setPostPage] = useState(1);
  const [eventPage, setEventPage] = useState(1);
  const canRefresh = hasPermission(user, "marketing.engagement.refresh");
  const canManage = hasPermission(user, "marketing.publish.now");
  const canSubscribeWebhook = hasPermission(user, "marketing.engagement.subscribe");
  const canViewWebhookStatus = hasPermission(user, "marketing.engagement.status.view");
  const canViewWebhookUrl = hasPermission(user, "marketing.engagement.webhook.view");
  const canDeleteCustomer = hasPermission(user, "crm.customer.delete");

  async function load(silent = false) {
    // Changing tabs cancels the old response. A silent poll must never queue
    // another expensive read behind a still-pending one.
    if (silent && activeLoad.current) return;
    const sequence = ++loadSequence.current;
    activeLoad.current?.abort();
    const controller = new AbortController();
    activeLoad.current = controller;
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 20_000);
    if (!silent) {
      setLoading(true);
      setData(null);
      setError("");
    }
    try {
      const linkedType = searchParams.get("sourceType");
      const reportView = searchParams.get("sourceId") && view === "engagement"
        ? (linkedType === "agenda" ? "agendas" : "campaigns") : view;
      const payload = await marketingFetch<Payload>(`/api/marketing${marketingQuery({ resource: "engagement", view: reportView })}`, { signal: controller.signal });
      if (sequence !== loadSequence.current) return;
      setData(payload);
      if (!subscriptionResults.length && payload.webhook.subscriptionResults?.length) setSubscriptionResults(payload.webhook.subscriptionResults);
    } catch (failure) {
      if (sequence !== loadSequence.current) return;
      if (!silent) setError(timedOut
        ? "تأخر الخادم أكثر من 20 ثانية. أعد المحاولة أو راجع سجلات Vercel؛ لن تبقى الصفحة معلقة."
        : failure instanceof Error ? failure.message : "تعذر تحميل تفاعل النشر");
    } finally {
      window.clearTimeout(timeout);
      if (sequence === loadSequence.current) {
        activeLoad.current = null;
        if (!silent) setLoading(false);
      }
    }
  }

  function applyDirectMetaResults(results: DirectMetaResult[]) {
    const updates = new Map(results.filter((result) => result.id && !result.error)
      .map((result): [string, DirectMetaResult] => [String(result.id), result]));
    if (!updates.size) return;
    setData((current) => {
      if (!current) return current;
      let likesDelta = 0;
      let commentsDelta = 0;
      let sharesDelta = 0;
      const refreshedAt = new Date().toISOString();
      const rows = current.rows.map((row: any) => {
        if (row.publication_origin !== 'meta') return row;
        const update = updates.get(String(row.id));
        if (!update) return row;
        const likes = update.likes ?? row.likes_count;
        const comments = update.comments ?? row.comments_count;
        const shares = update.shares ?? row.shares_count;
        if (!row.archived_at) {
          likesDelta += Number(likes ?? 0) - Number(row.likes_count ?? 0);
          commentsDelta += Number(comments ?? 0) - Number(row.comments_count ?? 0);
          sharesDelta += Number(shares ?? 0) - Number(row.shares_count ?? 0);
        }
        return { ...row, likes_count: likes, comments_count: comments,
          shares_count: shares, sync_status: 'synced', sync_error: null,
          last_synced_at: refreshedAt };
      });
      return { ...current, rows, summary: { ...current.summary,
        likes: current.summary.likes + likesDelta,
        comments: current.summary.comments + commentsDelta,
        shares: current.summary.shares + sharesDelta } };
    });
  }

  useEffect(() => {
    // Paid campaigns are independent and must not trigger organic report reads.
    if (view === "report") { setLoading(false); return; }
    void load();
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, 120_000);
    return () => {
      window.clearInterval(interval);
      activeLoad.current?.abort();
      activeLoad.current = null;
      ++loadSequence.current;
    };
  }, [view]);
  useEffect(() => {
    mountedPage.current = true;
    return () => { mountedPage.current = false; };
  }, []);
  const dataAvailable = data !== null;
  useEffect(() => {
    // Refresh the actual saved posts visible in this view by media ID, not by
    // re-reading a feed page or waiting for the archival Cron lock. A second
    // viewer may already be updating them; retry when the short-lived lock is
    // busy. The one-minute cached-data poll never makes requests to Meta.
    if (!dataAvailable || view !== "engagement" || !canRefresh || openedAutoRefresh.current) return;
    const ids = visibleMetaPostIds(data?.rows || []);
    if (!ids.length) return;
    openedAutoRefresh.current = true;
    let cancelled = false;
    let retryTimer: number | undefined;
    const run = async (attempt: number): Promise<void> => {
      if (cancelled || !mountedPage.current) return;
      setAutoRefreshStatus("loading");
      setAutoRefreshDetail("");
      try {
        const result = await marketingFetch<DirectMetaRefreshResponse>("/api/marketing", {
          method: "POST",
          body: JSON.stringify({ action: "refresh_meta_engagement_metrics", automatic: true, ids }),
        });
        if (cancelled || !mountedPage.current) return;
        if (result.skipped) {
          setAutoRefreshStatus("pending");
          setAutoRefreshDetail("هناك تحديث آخر جارٍ؛ سنعيد المحاولة تلقائيًا.");
          if (attempt < 2) retryTimer = window.setTimeout(() => void run(attempt + 1), AUTO_META_RETRY_DELAY_MS);
          await load(true);
          return;
        }
        const refreshed = result.results || [];
        applyDirectMetaResults(refreshed);
        await load(true);
        if (cancelled || !mountedPage.current) return;
        const errors = refreshed.filter((item) => item.error);
        if (result.failed || result.deferred || !result.updated) {
          setAutoRefreshStatus("failed");
          const detail = errors.slice(0, 2).map((item) => `${platformLabel(item.platform)}: ${item.error}`).join(" — ");
          setAutoRefreshDetail(detail || (result.deferred ? "اكتملت بعض القراءات؛ الباقي مؤجل لإعادة المحاولة." : "لم تكتمل قراءة أرقام Meta."));
          if (attempt < 2) retryTimer = window.setTimeout(() => void run(attempt + 1), AUTO_META_RETRY_DELAY_MS);
        } else {
          setAutoRefreshStatus("updated");
          setAutoRefreshDetail(`تمت قراءة ${count(result.updated)} منشورات مباشرة من Meta.`);
        }
      } catch (failure) {
        if (cancelled || !mountedPage.current) return;
        setAutoRefreshStatus("failed");
        setAutoRefreshDetail(failure instanceof Error ? failure.message : "تعذر الاتصال بMeta");
        if (attempt < 2) retryTimer = window.setTimeout(() => void run(attempt + 1), AUTO_META_RETRY_DELAY_MS);
      }
    };
    const startTimer = window.setTimeout(() => {
      if (document.visibilityState === "visible" && !cancelled) void run(0);
    }, 12_000);
    return () => {
      window.clearTimeout(startTimer);
      cancelled = true;
      openedAutoRefresh.current = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [dataAvailable, view, canRefresh]);
  useEffect(() => {
    const nextView = pageView(searchParams.get("view"));
    if (nextView !== view) setView(nextView);
  }, [searchParams, view]);
  useEffect(() => {
    const sourceId = String(searchParams.get("sourceId") || "").trim();
    const sourceType = String(searchParams.get("sourceType") || "").trim();
    if (!sourceId || !data || selectedResult) return;
    const collection = sourceType === "agenda" ? data.results.agendas : data.results.campaigns;
    const found = collection.find((item) => item.sourceId === sourceId);
    if (found) setSelectedResult(found);
  }, [data, searchParams, selectedResult]);

  const rows = useMemo(() => (data?.rows || []).filter((row: any) => {
    const haystack = `${row.source_name || ""} ${row.creative_name || ""} ${row.task_name || ""} ${row.assigned_name || ""} ${row.caption || ""} ${row.permalink || ""}`.toLowerCase();
    return (!platform || row.platform === platform)
      && (postOrigin === "all" || row.publication_origin === postOrigin)
      && recordMatchesStatus(row, postStatus)
      && (!search || haystack.includes(search.toLowerCase()));
  }), [data, platform, postOrigin, postStatus, search]);

  const engagements = useMemo(() => (data?.engagements || []).filter((row: any) => {
    const haystack = `${row.actor_name || ""} ${row.customer_name || ""} ${row.event_text || ""} ${row.campaign_name || ""} ${row.creative_name || ""} ${row.crm_source_name || ""}`.toLowerCase();
    return (!platform || row.platform === platform)
      && recordMatchesStatus(row, engagementStatus)
      && (!search || haystack.includes(search.toLowerCase()));
  }), [data, engagementStatus, platform, search]);

  // The two paginated collections are independent; changing one tab's filter
  // must not change the other collection or trigger an unrelated API request.
  const visiblePosts = useMemo(() => rows.slice((postPage - 1) * POST_PAGE_SIZE, postPage * POST_PAGE_SIZE), [rows, postPage]);
  const visibleEvents = useMemo(() => engagements.slice((eventPage - 1) * ENGAGEMENT_PAGE_SIZE, eventPage * ENGAGEMENT_PAGE_SIZE), [engagements, eventPage]);

  useEffect(() => { setPostPage(1); }, [platform, postOrigin, postStatus, search]);
  useEffect(() => { setEventPage(1); }, [platform, engagementStatus, search]);
  function changeView(next: PageView) {
    setView(next);
    setSelectedResult(null);
    const params = new URLSearchParams();
    if (next !== "engagement") params.set("view", next);
    setSearchParams(params, { replace: true });
  }

  function closeResult() {
    setSelectedResult(null);
    const params = new URLSearchParams();
    if (view !== "engagement") params.set("view", view);
    setSearchParams(params, { replace: true });
  }

  async function refresh() {
    // The same top toolbar button refreshes the *active* tab. Paid campaigns
    // use their own read-only provider route, never the organic/Meta post path.
    if (view === "report") {
      if (!campaignReportLoading) setCampaignRefreshToken(value => value + 1);
      return;
    }
    setLoading(true);
    setError("");
    setMessage("");
    try {
      // Refreshing published/system posts does not update posts imported from
      // Meta. Both requests use their own safe paths and existing permission.
      const [system, meta] = await Promise.allSettled([
        marketingFetch<{ updated: number; failed: number }>("/api/marketing", {
          method: "POST", body: JSON.stringify({ action: "refresh_engagement" }),
        }),
        marketingFetch<{ updated: number; failed: number; deferred?: boolean }>("/api/marketing", {
          method: "POST", body: JSON.stringify({ action: "refresh_meta_engagement_metrics" }),
        }),
      ]);
      if (system.status === "rejected" && meta.status === "rejected") {
        throw new Error("تعذر تحديث تفاعل النشر من السيستم وMeta");
      }
      const systemUpdated = system.status === "fulfilled" ? system.value.updated : 0;
      const metaUpdated = meta.status === "fulfilled" ? meta.value.updated : 0;
      setMessage(`تم تحديث ${count(systemUpdated)} منشور من السيستم و${count(metaUpdated)} منشور حديث من Meta`);
      if (system.status === "rejected" || meta.status === "rejected" ||
          (system.status === "fulfilled" && system.value.failed) ||
          (meta.status === "fulfilled" && meta.value.failed)) {
        setError("بعض المنشورات تعذر تحديثها؛ يمكنك تحديث أي منشور من Meta مباشرة من زر تحديث في صفه.");
      }
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تحديث التفاعل");
    } finally {
      setLoading(false);
    }
  }

  async function refreshMetaPost(row: any) {
    const key = `meta-refresh:${row.id}`;
    setBusyKey(key);
    setError("");
    setMessage("");
    try {
      const response = await marketingFetch<DirectMetaRefreshResponse>("/api/marketing", {
        method: "POST",
        body: JSON.stringify({ action: "refresh_meta_engagement_metrics", ids: [row.id] }),
      });
      const result = response.results.find((item) => item.id === row.id);
      if (!response.updated || response.failed || result?.error) {
        throw new Error(result?.error || "تعذر قراءة أرقام التفاعل من Meta");
      }
      applyDirectMetaResults(response.results);
      setMessage(`تمت قراءة تفاعل المنشور من Meta: ${optionalCount(result?.likes)} لايك، ${optionalCount(result?.comments)} تعليق`);
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تحديث المنشور من Meta");
    } finally {
      setBusyKey("");
    }
  }

  async function syncMeta() {
    setLoading(true);
    setError("");
    setMessage("");
    try {
      const response = await marketingFetch<{
        imported: number;
        skipped?: boolean;
        deferred?: boolean;
        accounts: Array<{ platform: string; error?: string; followersError?: string; backfillComplete: boolean }>;
      }>("/api/marketing", { method: "POST", body: JSON.stringify({ action: "sync_meta_engagement" }) });
      if (response.skipped) {
        setMessage("المزامنة التلقائية تعمل بالفعل؛ ستظهر البيانات عند انتهاء الدفعة الجارية.");
        await load();
        return;
      }
      const failures = response.accounts.filter((account) => account.error || account.followersError);
      const unfinished = response.accounts.filter((account) => !account.backfillComplete);
      setMessage(`تمت معالجة ${count(response.imported)} منشور من Meta${response.deferred || unfinished.length ? "؛ جارٍ استكمال المنشورات التاريخية تلقائيًا" : "؛ اكتمل سحب الأرشيف المتاح"}`);
      if (!response.accounts.length && !response.deferred) setError("لا يوجد حساب Facebook أو Instagram متصل بالمنصة");
      else if (failures.length) setError(failures.map((account) => `${platformLabel(account.platform)}: ${account.error || account.followersError}`).join(" — "));
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذرت مزامنة حسابات Meta");
    } finally {
      setOrganicRefresh(value => value + 1);
      setLoading(false);
    }
  }

  async function subscribe() {
    setLoading(true);
    setError("");
    setMessage("");
    setSubscriptionResults([]);
    try {
      const result = await marketingFetch<{ message: string; subscriptionOk: boolean; results: SubscriptionResult[] }>("/api/marketing", {
        method: "POST",
        body: JSON.stringify({ action: "subscribe_engagement_webhooks" }),
      });
      setSubscriptionResults(Array.isArray(result.results) ? result.results : []);
      setSubscriptionOpen(true);
      if (result.subscriptionOk) setMessage(result.message); else setError(result.message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تفعيل استقبال التعليقات");
    } finally {
      setLoading(false);
    }
  }

  async function manage(entity: ManageEntity, operation: ManageOperation, row: any) {
    const labels: Record<ManageOperation, string> = {
      archive: "أرشفة",
      restore: "استعادة",
      delete: "مسح",
      delete_customer: "مسح العميل من CRM",
    };
    const target = entity === "post" ? "المنشور" : operation === "delete_customer" ? "العميل وسجل تعليقاته" : "التعليق";
    if ((operation === "delete" || operation === "delete_customer") && !window.confirm(`تأكيد ${labels[operation]} ${target}؟`)) return;
    const key = `${entity}:${row.id}:${operation}`;
    setBusyKey(key);
    setError("");
    setMessage("");
    try {
      const result = await marketingFetch<{ message: string }>("/api/marketing", {
        method: "POST",
        body: JSON.stringify({ action: "manage_engagement_item", entity, operation, id: row.id, publicationOrigin: row.publication_origin }),
      });
      setMessage(result.message || `تم ${labels[operation]} ${target}`);
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : `تعذر ${labels[operation]} ${target}`);
    } finally {
      setBusyKey("");
    }
  }

  const summary = data?.summary || EMPTY_SUMMARY;
  const callbackUrl = data ? new URL(data.webhook.callbackUrl, window.location.origin).toString() : "";

  return <MarketingPage
    title="تفاعل النشر"
    actions={<div className="marketing-engagement-actions">
      {canSubscribeWebhook ? <button type="button" className="secondary-button" disabled={loading} onClick={subscribe}><ChatCircleDots size={18} /> تفعيل استقبال التعليقات</button> : null}
      {data && canViewWebhookStatus ? <button type="button" className="secondary-button" onClick={() => setSubscriptionOpen(true)}><CheckCircle size={18} /> حالة استقبال التعليقات</button> : null}
      {data && canViewWebhookUrl ? <button type="button" className="secondary-button" onClick={() => setWebhookOpen(true)}><LinkSimple size={18} /> رابط Webhook</button> : null}
      {canRefresh ? <button type="button" className="secondary-button" disabled={loading} onClick={syncMeta}><ArrowClockwise size={18} className={loading ? "spin" : ""} /> مزامنة Meta والأرشيف</button> : null}
      {canRefresh ? <button type="button" className="primary-button" disabled={loading || (view === "report" && campaignReportLoading)} onClick={refresh}><ArrowClockwise size={18} className={loading || campaignReportLoading ? "spin" : ""} /> تحديث الأرقام الآن</button> : null}
    </div>}
  >
    <div className="marketing-engagement-shell">
      {error ? <MarketingAlert>{error} <button type="button" className="secondary-button small" onClick={() => void load()}>إعادة المحاولة</button></MarketingAlert> : null}
      {message ? <MarketingAlert type="success">{message}</MarketingAlert> : null}

      <div className="marketing-engagement-view-tabs" role="tablist" aria-label="أقسام تفاعل النشر">
        <button type="button" className={view === "engagement" ? "active" : ""} onClick={() => changeView("engagement")}>تفاعل النشر</button>
        <button type="button" className={view === "accounts" ? "active" : ""} onClick={() => changeView("accounts")}>الحسابات والمتابعون</button>
        <button type="button" className={view === "report" ? "active" : ""} onClick={() => changeView("report")}>تقرير الحملات</button>
      </div>

      {view === "report" ? <>
        {hasPermission(user, 'marketing.campaign.edit') && <div className="marketing-engagement-tiktok-import-action">
          <button type="button" className="secondary-button" aria-expanded={tiktokAdsImportOpen} onClick={() => setTiktokAdsImportOpen(open => !open)}>
            <TiktokLogo size={18} weight="fill"/>
            {tiktokAdsImportOpen ? 'الرجوع إلى تقرير الحملات' : 'استيراد / تجديد توكن TikTok Ads'}
          </button>
        </div>}
        {tiktokAdsImportOpen && hasPermission(user, 'marketing.campaign.edit')
          ? <TikTokAdsPanel initialConnectOpen />
          : <CampaignReportPage refreshToken={campaignRefreshToken} onLoadingChange={setCampaignReportLoading} />}
      </> : view === "engagement" ? <>
        <section className="marketing-engagement-stats">
          <article><LinkSimple size={24} /><span>المنشورات النشطة</span><strong>{data ? count(summary.posts) : "—"}</strong><small>من السيستم وMeta بدون تكرار</small></article>
          <article><Heart size={24} /><span>إجمالي الإعجابات</span><strong>{data ? count(summary.likes) : "—"}</strong><small>{count(summary.likeEvents)} تفاعل Facebook محفوظ بهوية صاحبه ومربوط بالسيستم</small></article>
          <article><ChatCircleDots size={24} /><span>إجمالي التعليقات</span><strong>{data ? count(summary.comments) : "—"}</strong><small>{count(summary.commentEvents)} تعليق محفوظ ومربوط بالسيستم</small></article>
          <article><ShareNetwork size={24} /><span>إجمالي المشاركات</span><strong>{data ? count(summary.shares) : "—"}</strong><small>رقم مباشر من المنصة — لا ينشئ عميل CRM</small></article>
          <article><UsersThree size={24} /><span>عملاء CRM</span><strong>{data ? count(summary.crmLeads) : "—"}</strong><small>من {count(summary.commentEvents)} تعليق محفوظ بهوية صاحبه</small></article>
        </section>

        <section className="panel marketing-engagement-panel marketing-posts-panel">
          <header>
            <div><h3>جميع المنشورات</h3><p>المنشورات التاريخية والجديدة من السيستم أو Meta، مع آخر مزامنة ومصدر النشر.</p>
              {canRefresh && autoRefreshStatus !== "idle" ? <small className={`marketing-meta-auto-status ${autoRefreshStatus}`} aria-live="polite">
                {autoRefreshStatus === "loading" ? <ArrowClockwise size={14} className="spin" /> : autoRefreshStatus === "updated" ? <CheckCircle size={14} /> : <ArrowClockwise size={14} />}
                {autoRefreshStatus === "loading" ? "جاري قراءة تفاعل المنشورات من Meta مباشرة..." : autoRefreshStatus === "updated" ? "اكتمل تحديث تفاعل المنشورات الظاهرة" : autoRefreshStatus === "pending" ? "يتم تحديث المنشورات بواسطة جلسة أخرى" : "تعذر تحديث بعض أرقام Meta"}
                {autoRefreshDetail ? <span className="marketing-meta-auto-detail"> {autoRefreshDetail}</span> : null}
              </small> : null}
            </div>
            <div className="marketing-segmented" aria-label="فلتر حالة المنشورات">
              <button type="button" className={postStatus === "active" ? "active" : ""} onClick={() => setPostStatus("active")}>النشطة</button>
              <button type="button" className={postStatus === "archived" ? "active" : ""} onClick={() => setPostStatus("archived")}>الأرشيف</button>
              <button type="button" className={postStatus === "all" ? "active" : ""} onClick={() => setPostStatus("all")}>الكل</button>
            </div>
          </header>
          <div className="marketing-engagement-control-panel">
            <div className="marketing-engagement-search"><MagnifyingGlass size={18} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="بحث بالحملة، الكرييتيف أو محتوى المنشور" /></div>
            <label><span>المنصة</span><select value={platform} onChange={(event) => setPlatform(event.target.value)}><option value="">كل المنصات</option><option value="facebook">Facebook</option><option value="instagram">Instagram</option><option value="youtube">YouTube</option><option value="tiktok">TikTok</option><option value="snapchat">Snapchat</option></select></label>
            <label><span>مصدر النشر</span><select value={postOrigin} onChange={(event) => setPostOrigin(event.target.value as PostOrigin)}><option value="all">كل المنشورات</option><option value="system">نشر من السيستم</option><option value="meta">نشر من Meta</option></select></label>
            <div className="marketing-engagement-filter-note"><strong>مصدر نتائج موحد</strong><small>المحتوى الخارجي للعرض والتحليل فقط ولا ينشئ عملاء CRM، وتقارير الحملات والأجندات تظل مرتبطة بالنشر الداخلي.</small></div>
          </div>
          <div className="marketing-engagement-table-wrap"><table className="marketing-engagement-table"><thead><tr><th>المنصة</th><th>المصدر / الحملة</th><th>المحتوى / الكرييتيف</th><th>تاريخ النشر</th><th>لايك</th><th>كومنت</th><th>مشاركة</th><th>الوصول</th><th>المزامنة</th><th>المنشور</th><th>إجراء</th></tr></thead><tbody>
            {visiblePosts.map((row: any) => <tr key={row.id} className={row.archived_at ? "is-archived" : ""}>
              <td><span className={`marketing-platform-chip ${row.platform}`}>{platformIcon(row.platform, 17)}{platformLabel(row.platform)}</span></td>
              <td><b>{row.publication_origin === "meta" ? "Meta مباشرة" : row.source_name}</b><small>{row.publication_origin === "meta" ? "غير مرتبط بحملة أو أجندة" : row.task_name}</small></td>
              <td><b title={row.caption || row.creative_name} className="marketing-meta-post-caption">{row.publication_origin === "meta" ? (row.caption || "منشور بدون نص") : row.creative_name}</b><small>{row.post_type_name || "نوع النشر غير مسجل"}</small></td>
              <td>{marketingDate(row.published_at, true)}</td>
              <td>{optionalCount(row.likes_count)}</td><td>{optionalCount(row.comments_count)}</td><td>{optionalCount(row.shares_count)}</td><td>{optionalCount(row.reach_count)}</td>
              <td><span className={`marketing-sync-status ${row.sync_status}`}>{row.sync_status === "synced" ? "آخر قراءة محفوظة" : row.sync_status === "failed" ? "فشل" : "بانتظار التحديث"}</span><small className="marketing-sync-timestamp">{row.last_synced_at ? marketingDate(row.last_synced_at, true) : "لم تتم القراءة بعد"}</small>{row.sync_error ? <details className="marketing-error-compact"><summary>عرض سبب الفشل</summary><p>{row.sync_error}</p></details> : null}</td>
              <td>{row.permalink ? <a className="secondary-button small" href={row.permalink} target="_blank" rel="noreferrer"><LinkSimple size={15} /> فتح</a> : "—"}</td>
              <td><div className="marketing-post-row-actions">
                {canRefresh && row.publication_origin === "meta" ? <button type="button" className="secondary-button small" disabled={loading || Boolean(busyKey)} onClick={() => void refreshMetaPost(row)} aria-label="تحديث أرقام المنشور من Meta"><ArrowClockwise size={15} className={busyKey === `meta-refresh:${row.id}` ? "spin" : ""} /> تحديث</button> : null}
                {canManage ? <details className="marketing-action-menu"><summary aria-label="إجراءات المنشور"><DotsThreeVertical size={20} weight="bold" /></summary><div>
                  {row.archived_at
                    ? <button type="button" disabled={Boolean(busyKey)} onClick={() => void manage("post", "restore", row)}><ArrowCounterClockwise size={16} /> استعادة</button>
                    : <button type="button" disabled={Boolean(busyKey)} onClick={() => void manage("post", "archive", row)}><Archive size={16} /> أرشفة</button>}
                  <button type="button" className="danger" disabled={Boolean(busyKey)} onClick={() => void manage("post", "delete", row)}><Trash size={16} /> مسح</button>
                </div></details> : null}
                {!canManage && !(canRefresh && row.publication_origin === "meta") ? "—" : null}
              </div></td>
            </tr>)}
            {!rows.length ? <tr><td colSpan={11} className="empty-cell">{loading ? "جاري التحميل..." : postStatus === "archived" ? "لا توجد منشورات في الأرشيف" : "لا توجد منشورات مطابقة"}</td></tr> : null}
          </tbody></table></div>
          {rows.length > POST_PAGE_SIZE && <div className="marketing-engagement-pagination" aria-label="صفحات المنشورات">
            <span>عرض {count((postPage-1)*POST_PAGE_SIZE+1)}–{count(Math.min(postPage*POST_PAGE_SIZE,rows.length))} من {count(rows.length)} منشور</span>
            <button type="button" disabled={postPage===1} onClick={()=>setPostPage(page=>Math.max(1,page-1))}>السابق</button>
            <strong>{count(postPage)} / {count(Math.ceil(rows.length/POST_PAGE_SIZE))}</strong>
            <button type="button" disabled={postPage*POST_PAGE_SIZE>=rows.length} onClick={()=>setPostPage(page=>page+1)}>التالي</button>
          </div>}
        </section>

        <section className="panel marketing-engagement-panel marketing-interactions-panel">
          <header>
            <div><h3>التفاعلات والعملاء</h3><p>تعليقات Facebook وInstagram تدخل CRM وتُوزّع على مناديب مبيعات الكاش. إعجابات Facebook تُسجل كتفاعل فقط ولا تنشئ عميلًا لأنها لا تسمح بمراسلة صاحبها، وإعجابات Instagram تبقى رقمًا مجمعًا.</p></div>
            <div className="marketing-engagement-section-filters">
              <div className="marketing-segmented" aria-label="فلتر حالة التفاعلات"><button type="button" className={engagementStatus === "active" ? "active" : ""} onClick={() => setEngagementStatus("active")}>النشطة</button><button type="button" className={engagementStatus === "archived" ? "active" : ""} onClick={() => setEngagementStatus("archived")}>الأرشيف</button><button type="button" className={engagementStatus === "all" ? "active" : ""} onClick={() => setEngagementStatus("all")}>الكل</button></div>
            </div>
          </header>
          <div className="marketing-engagement-feed">
            {visibleEvents.map((item: any) => {
              const isLike = item.engagement_type === "like";
              return <article key={item.id} className={item.archived_at ? "is-archived" : ""}>
              <div className={`marketing-engagement-event-icon ${item.platform} ${isLike ? "like" : "comment"}`}>
                {isLike ? <Heart size={22} weight="fill" /> : <ChatCircleDots size={22} weight="fill" />}
              </div>
              <div className="marketing-engagement-event-main">
                <header><div><b>{item.actor_name || item.customer_name || "حساب غير معروف"}</b><span className={`marketing-engagement-type ${isLike ? "like" : "comment"}`}>{isLike ? "إعجاب" : "تعليق"}</span><span className={`marketing-platform-mini ${item.platform}`}>{platformIcon(item.platform, 13)}{platformLabel(item.platform)}</span></div><time>{marketingDate(item.engaged_at || item.created_at, true)}</time></header>
                <p>{item.event_text || (isLike ? "إعجاب على المنشور" : "تعليق بدون نص")}</p>
                <footer><span>{item.campaign_name} — {item.creative_name}</span><strong>{sourceLabel(item.platform)}</strong></footer>
              </div>
              <div className="marketing-engagement-crm-card">
                <span className={`marketing-sync-status ${item.processing_status === "failed" ? "failed" : item.processing_status === "pending" ? "pending" : "synced"}`}>{isLike && item.processing_status === "ignored" ? "تفاعل فقط" : processingLabel(item.processing_status)}</span>
                {item.crm_lead_id ? <><b>{item.customer_name || item.actor_name}</b><small>{item.crm_source_name || sourceLabel(item.platform)}</small><small>{item.branch_code || "جارٍ التوزيع"} — {item.assigned_name || "غير موزع"}</small></> : null}
                {item.processing_error ? <details className="marketing-error-compact"><summary>سبب فشل التحويل</summary><p>{item.processing_error}</p></details> : null}
              </div>
              <div className="marketing-engagement-row-action">{canManage ? <details className="marketing-action-menu"><summary aria-label="إجراءات التفاعل"><DotsThreeVertical size={20} weight="bold" /></summary><div>
                {item.archived_at
                  ? <button type="button" disabled={Boolean(busyKey)} onClick={() => void manage("engagement", "restore", item)}><ArrowCounterClockwise size={16} /> استعادة</button>
                  : <button type="button" disabled={Boolean(busyKey)} onClick={() => void manage("engagement", "archive", item)}><Archive size={16} /> أرشفة</button>}
                <button type="button" className="danger" disabled={Boolean(busyKey)} onClick={() => void manage("engagement", "delete", item)}><Trash size={16} /> مسح التفاعل</button>
                {canDeleteCustomer && item.crm_lead_id && item.processing_status === "created" && !item.crm_is_deleted ? <button type="button" className="danger" disabled={Boolean(busyKey)} onClick={() => void manage("engagement", "delete_customer", item)}><Trash size={16} /> مسح العميل من CRM</button> : null}
              </div></details> : null}</div>
            </article>;})}
            {!engagements.length ? <div className="empty-cell">{loading ? "جاري التحميل..." : engagementStatus === "archived" ? "لا توجد تفاعلات في الأرشيف" : "لم تصل تفاعلات مطابقة بعد"}</div> : null}
          </div>
          {engagements.length > ENGAGEMENT_PAGE_SIZE && <div className="marketing-engagement-pagination" aria-label="صفحات التفاعلات">
            <span>عرض {count((eventPage-1)*ENGAGEMENT_PAGE_SIZE+1)}–{count(Math.min(eventPage*ENGAGEMENT_PAGE_SIZE,engagements.length))} من {count(engagements.length)} تفاعل</span>
            <button type="button" disabled={eventPage===1} onClick={()=>setEventPage(page=>Math.max(1,page-1))}>السابق</button>
            <strong>{count(eventPage)} / {count(Math.ceil(engagements.length/ENGAGEMENT_PAGE_SIZE))}</strong>
            <button type="button" disabled={eventPage*ENGAGEMENT_PAGE_SIZE>=engagements.length} onClick={()=>setEventPage(page=>page+1)}>التالي</button>
          </div>}
        </section>
      </> : view === "accounts" ? <>
        <section className="marketing-meta-account-intro">
          <h3>الحسابات والمتابعون</h3>
          <div className="marketing-social-account-toolbar">
            <label>من تاريخ <input type="date" max={accountRange.dateTo} value={accountRange.dateFrom}
              onChange={event => setAccountRange(current => ({ ...current, dateFrom: event.target.value }))}/></label>
            <label>إلى تاريخ <input type="date" min={accountRange.dateFrom} value={accountRange.dateTo}
              onChange={event => setAccountRange(current => ({ ...current, dateTo: event.target.value }))}/></label>
            {canRefresh ? <button type="button" className="secondary-button" disabled={loading} onClick={syncMeta}><ArrowClockwise size={17}/> تحديث الحسابات والمنشورات</button> : null}
          </div>
        </section>
        <div className="marketing-meta-accounts-grid marketing-social-accounts-grid">
          {(data?.accounts || []).map((account) => <article key={`${account.platform}-${account.accountId}`} className="panel marketing-meta-account-card marketing-social-account-card">
            <header className="marketing-meta-account-heading">
              <span className={`marketing-platform-chip ${account.platform}`}>{platformIcon(account.platform, 20)}{platformLabel(account.platform)}</span>
              <span className={`marketing-sync-status ${account.connected ? "synced" : "pending"}`}>{account.connected ? "متصل" : "غير متصل"}</span>
            </header>
            <h4>{account.accountName || platformLabel(account.platform)}</h4>
            <div className="marketing-meta-follower-number"><strong>{optionalCount(account.followers)}</strong><small>متابع</small></div>
            <div className={`marketing-meta-account-metrics ${account.platform === "facebook" ? "has-page-likes" : ""}`}>
              <div><span>نمو الشهر المسجل</span><strong>{followerChange(account.monthlyChange)}</strong></div>
              <div><span>{account.platform === "facebook" ? "عدد المحتوى المزامن" : "عدد المحتوى"}</span><strong>{optionalCount(account.mediaCount)}</strong></div>
              <div><span>{account.platform === "facebook" ? "تفاعلات المنشورات (Reactions)" : "إعجابات المنشورات"}</span><strong>{optionalCount(account.likesTotal)}</strong><small>من {count(account.likesMeasuredCount)} منشور تمت قراءة إعجاباته</small></div>
              {account.platform === "facebook" && <div><span>إعجابات صفحة Facebook</span><strong>{optionalCount(account.fans)}</strong></div>}
            </div>
            <CompactFollowerChart snapshots={account.snapshots.filter(snapshot => snapshot.date >= accountRange.dateFrom && snapshot.date <= accountRange.dateTo)}/>
            <TopEngagedSocialPost post={account.topPost}/>
            <footer className="marketing-meta-account-footer">
              <span>تمت قراءة {count(account.discoveredCount)} منشور · آخر تحديث: {account.state?.last_success_at ? marketingDate(account.state.last_success_at, true) : "—"}</span>
              <span>{account.state?.backfill_complete ? "اكتمل الأرشيف المتاح" : "الأرشيف قيد المزامنة"}</span>
            </footer>
          </article>)}
          <ConnectedAccountsOverview dateFrom={accountRange.dateFrom} dateTo={accountRange.dateTo} refreshSignal={organicRefresh}/>
        </div>
      </> : null}
    </div>

    <Modal
      open={Boolean(selectedResult)}
      title={selectedResult ? `${selectedResult.sourceType === "agenda" ? "نتائج الأجندة" : "نتائج الحملة"} — ${selectedResult.name}` : "نتائج النشر والتفاعل"}
      subtitle={selectedResult?.code || undefined}
      onClose={closeResult}
      className="marketing-result-modal"
    >
      <EngagementResultDetail result={selectedResult} />
    </Modal>

    <Modal
      open={subscriptionOpen}
      title="حالة استقبال التعليقات من Meta"
      subtitle="نتيجة مستقلة لكل منصة مع بيانات التحقق دون تغيير مسار Facebook العامل."
      onClose={() => setSubscriptionOpen(false)}
      className="marketing-engagement-status-modal"
    >
      <section className="marketing-subscription-results marketing-subscription-results-modal">
        {subscriptionResults.length ? <div>{subscriptionResults.map((item: SubscriptionResult) => <article key={item.platform} className={item.ok ? "success" : "failed"}>
          <span>{item.ok ? <CheckCircle size={24} weight="fill" /> : <XCircle size={24} weight="fill" />}</span>
          <div>
            <header><strong>{platformLabel(item.platform)} — {item.field || (item.platform === "facebook" ? "feed" : "comments")}</strong><b>{item.ok ? "جاهز" : "يحتاج مراجعة"}</b></header>
            <p>{item.ok ? item.note || `تم التحقق من الاشتراك${item.accountName ? ` للحساب ${item.accountName}` : ""}.` : item.error || "لم ترجع Meta سببًا واضحًا"}</p>
            <dl>
              {item.accountId ? <><dt>معرف الحساب</dt><dd>{item.accountId}</dd></> : null}
              {item.linkedPageId ? <><dt>الصفحة المرتبطة</dt><dd>{item.linkedPageId}</dd></> : null}
              {item.host ? <><dt>مسار التحقق</dt><dd>{item.host === "instagram" ? "graph.instagram.com" : "graph.facebook.com"}{item.endpoint || ""}</dd></> : null}
              {item.subscribedFields?.length ? <><dt>الحقول المفعلة</dt><dd>{item.subscribedFields.join(", ")}</dd></> : null}
              {item.missingScopes?.length ? <><dt>صلاحيات ناقصة</dt><dd>{item.missingScopes.join(", ")}</dd></> : null}
              {item.errorDetails?.code ? <><dt>Meta Error Code</dt><dd>{item.errorDetails.code}{item.errorDetails.subcode ? ` / ${item.errorDetails.subcode}` : ""}</dd></> : null}
              {item.errorDetails?.type ? <><dt>نوع الخطأ</dt><dd>{item.errorDetails.type}</dd></> : null}
              {item.errorDetails?.traceId ? <><dt>Trace ID</dt><dd>{item.errorDetails.traceId}</dd></> : null}
            </dl>
          </div>
        </article>)}</div> : <div className="empty-cell">لم يتم تشغيل التحقق من اشتراكات Meta بعد.</div>}
      </section>
    </Modal>

    <Modal
      open={webhookOpen}
      title="رابط Webhook"
      subtitle="بيانات ربط استقبال التعليقات من Meta."
      onClose={() => setWebhookOpen(false)}
      className="marketing-webhook-modal"
    >
      <div className="marketing-webhook-card marketing-webhook-modal-content">
        {data && !data.webhook.verifyTokenConfigured ? <MarketingAlert type="info">أضف META_WEBHOOK_VERIFY_TOKEN في Vercel قبل ربط Callback التعليقات.</MarketingAlert> : null}
        <code>{callbackUrl}</code>
        <p>ضع الرابط في Meta App، واستخدم نفس قيمة META_WEBHOOK_VERIFY_TOKEN. استقبال Instagram يتطلب تفعيل حقل comments داخل Webhooks الخاص بـInstagram.</p>
      </div>
    </Modal>
  </MarketingPage>;
}
