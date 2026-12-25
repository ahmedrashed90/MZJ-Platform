import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ExcludedCampaigns, saveCampaignExclusions, type ExclusionInput } from "../components/CampaignExclusions";
import {
  ArrowClockwise,
  ArrowRight,
  CaretDown,
  ImageSquare,
  PlayCircle,
  VideoCamera,
  XLogo,
  ChartBar,
  CheckCircle,
  FacebookLogo,
  InstagramLogo,
  LinkedinLogo,
  LinkBreak,
  LinkSimple,
  Megaphone,
  PaperPlaneTilt,
  SnapchatLogo,
  SpinnerGap,
  TiktokLogo,
  UploadSimple,
  WarningCircle,
  XCircle,
  YoutubeLogo,
} from "@phosphor-icons/react";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { marketingDate, marketingFetch } from "../api";
import { MarketingAlert, MarketingPage } from "../components/MarketingPage";
import { creativeCountsByGroup } from "./direct-campaign-display";
import "./direct-publish.css";

type Provider = "tiktok" | "snapchat" | "meta" | "youtube";

type Connection = {
  connected: boolean;
  accountId: string;
  accountName: string;
  username: string;
  avatarUrl: string;
  scopes: string[];
  connectedAtIso: string;
  tokenExpiresAtIso: string;
  lastError: string;
};

type DirectPost = {
  id: string;
  provider: Provider;
  kind: string;
  status: "draft" | "uploading" | "processing" | "published" | "submitted" | "failed" | "cancelled";
  title: string;
  settings: Record<string, any>;
  mediaName: string;
  mediaType: string;
  mediaSize: number;
  durationSec: number | null;
  externalId: string;
  externalPostId: string;
  externalUrl: string;
  providerStatus: string;
  error: string;
  progress: number;
  createdAtIso: string;
  publishedAtIso: string;
};

type ProviderState = {
  configured: boolean;
  missing: string[];
  redirectUri: string;
  connection: Connection;
  windsorAdsConfigured?: boolean;
  meta?: { pageId: string; pageName: string; igId: string; igUsername: string; pages: Array<{ id: string; name: string; igUsername: string }> };
  posts: DirectPost[];
};

type WindsorAdsTab = "x" | "linkedin";
type StatusPayload = { ok: true; storageConfigured: boolean; providers: Record<Provider, ProviderState>; xAds?: { configured: boolean; missing: string[]; redirectUri: string; connection: any }; windsorAds?: Record<WindsorAdsTab, { configured: boolean }> };

type CreatorInfo = {
  avatarUrl: string;
  username: string;
  nickname: string;
  privacyLevelOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec: number | null;
};

type SelectedMedia = { file: File; url: string; durationSec: number | null; width: number | null; height: number | null; isVideo: boolean };

const API = "/api/marketing/direct-publish";
const PROVIDER_META: Record<Provider, { label: string; icon: ReactNode }> = {
  tiktok: { label: "TikTok", icon: <TiktokLogo size={20} weight="fill" /> },
  snapchat: { label: "Snapchat", icon: <SnapchatLogo size={20} weight="fill" /> },
  meta: { label: "Facebook + Instagram", icon: <FacebookLogo size={20} weight="fill" /> },
  youtube: { label: "YouTube", icon: <YoutubeLogo size={20} weight="fill" /> },
};
const PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: "Everyone · الجميع",
  MUTUAL_FOLLOW_FRIENDS: "Friends · الأصدقاء",
  FOLLOWER_OF_CREATOR: "Followers · المتابعون",
  SELF_ONLY: "Only me · أنا فقط",
};
const STATUS_LABELS: Record<DirectPost["status"], string> = {
  draft: "مسودة",
  uploading: "جاري الرفع",
  processing: "قيد المعالجة",
  published: "تم النشر",
  submitted: "قيد مراجعة المنصة",
  failed: "فشل",
  cancelled: "ملغي",
};
const KIND_LABELS: Record<string, string> = {
  video: "فيديو",
  image: "صورة",
  story: "ستوري",
  saved_story: "ستوري محفوظة",
  spotlight: "سبوتلايت",
  facebook_video: "فيسبوك · فيديو",
  facebook_photo: "فيسبوك · صورة",
  instagram_reel: "إنستجرام · ريلز",
  instagram_photo: "إنستجرام · صورة",
  facebook_story_video: "فيسبوك · ستوري فيديو",
  facebook_story_photo: "فيسبوك · ستوري صورة",
  instagram_story_video: "إنستجرام · ستوري فيديو",
  instagram_story_photo: "إنستجرام · ستوري صورة",
};
const ACCEPT: Record<Provider, string> = {
  tiktok: "video/mp4,video/quicktime,video/webm",
  snapchat: "video/mp4,image/jpeg,image/png",
  meta: "video/mp4,video/quicktime,image/jpeg,image/png",
  youtube: "video/mp4,video/quicktime,video/webm",
};

function api<T>(body: Record<string, unknown>) {
  return marketingFetch<T>(API, { method: "POST", body: JSON.stringify(body) });
}
function number(value: unknown) {
  const parsed = Number(value);
  return value === null || value === undefined || !Number.isFinite(parsed) ? "—" : parsed.toLocaleString("en-US");
}
function money(value: unknown, currency = "") {
  const parsed = Number(value);
  if (value === null || value === undefined || !Number.isFinite(parsed)) return "—";
  return `${parsed.toLocaleString("en-US", { maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`;
}
function bytes(value: number) {
  if (!value) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
  return `${size.toLocaleString("en-US", { maximumFractionDigits: 1 })} ${units[index]}`;
}
function wait(ms: number) { return new Promise((resolve) => window.setTimeout(resolve, ms)); }

function readMedia(file: File): Promise<SelectedMedia> {
  const url = URL.createObjectURL(file);
  const isVideo = file.type.startsWith("video/");
  return new Promise((resolve) => {
    if (isVideo) {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.onloadedmetadata = () => resolve({ file, url, isVideo, durationSec: Number.isFinite(video.duration) ? video.duration : null, width: video.videoWidth || null, height: video.videoHeight || null });
      video.onerror = () => resolve({ file, url, isVideo, durationSec: null, width: null, height: null });
      video.src = url;
    } else {
      const image = new Image();
      image.onload = () => resolve({ file, url, isVideo, durationSec: null, width: image.naturalWidth || null, height: image.naturalHeight || null });
      image.onerror = () => resolve({ file, url, isVideo, durationSec: null, width: null, height: null });
      image.src = url;
    }
  });
}

function putFile(url: string, file: File, onProgress: (percent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress((event.loaded / event.total) * 100); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`تعذر رفع الملف للتخزين (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("انقطع الاتصال أثناء رفع الملف"));
    xhr.send(file);
  });
}

/** Uploads the file to private storage, sends it to the platform, then follows the job until the platform answers. */
async function runPublish(provider: Provider, media: SelectedMedia, publishBody: Record<string, unknown>, onStage: (text: string, percent: number) => void) {
  onStage("تجهيز الرفع", 0);
  const prepared = await api<{ postId: string; uploadUrl: string }>({
    action: "prepare_media", provider, fileName: media.file.name, mimeType: media.file.type, fileSize: media.file.size,
    durationSec: media.durationSec, width: media.width, height: media.height,
  });
  try {
    await putFile(prepared.uploadUrl, media.file, (percent) => onStage("رفع الملف إلى تخزين المنصة", percent * 0.4));
  } catch (error) {
    await api({ action: "cancel_draft", provider, postId: prepared.postId }).catch(() => undefined);
    throw error;
  }
  onStage(`إرسال الملف إلى ${PROVIDER_META[provider].label}`, 40);
  let result = await api<{ post?: DirectPost; posts?: DirectPost[]; done: boolean }>({ ...publishBody, action: "publish", provider, postId: prepared.postId });
  while (!result.done && result.post?.status === "uploading") {
    onStage(`رفع الملف إلى ${PROVIDER_META[provider].label}`, 40 + (result.post.progress || 0) * 0.5);
    result = await api({ action: "continue_upload", provider, postId: prepared.postId });
  }
  onStage("بانتظار رد المنصة", 92);
  return result.posts || (result.post ? [result.post] : []);
}

function StatusBadge({ post }: { post: DirectPost }) {
  return <span className={`dp-status dp-status-${post.status}`}>{STATUS_LABELS[post.status] || post.status}{post.providerStatus && !["published", "failed"].includes(post.status) ? ` · ${post.providerStatus}` : ""}</span>;
}

function PostsList({ provider, posts, onRefresh, refreshing }: { provider: Provider; posts: DirectPost[]; onRefresh: () => void; refreshing: boolean }) {
  return (
    <section className="dp-card">
      <div className="dp-card-head">
        <h3><PaperPlaneTilt size={18} /> سجل النشر المباشر</h3>
        <button type="button" className="secondary compact-button" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} تحديث الحالات
        </button>
      </div>
      {!posts.length ? <p className="dp-muted">لا توجد منشورات بعد على {PROVIDER_META[provider].label} من هذه الصفحة.</p> : (
        <div className="dp-table-wrap" tabIndex={0}>
          <table className="dp-table">
            <thead><tr><th>التاريخ</th><th>النوع</th><th>النص</th><th>الملف</th><th>الحالة</th><th>الرابط</th></tr></thead>
            <tbody>
              {posts.map((post) => (
                <tr key={post.id}>
                  <td>{marketingDate(post.createdAtIso, true)}</td>
                  <td>{KIND_LABELS[post.kind] || post.kind}</td>
                  <td className="dp-text-cell">{post.title || "—"}</td>
                  <td>{post.mediaName || "—"}<small>{bytes(post.mediaSize)}</small></td>
                  <td><StatusBadge post={post} />{post.error ? <small className="dp-error-text">{post.error}</small> : null}</td>
                  <td>{post.externalUrl ? <a href={post.externalUrl} target="_blank" rel="noreferrer">فتح</a> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ConnectionCard({ provider, state, canManage, onConnect, onDisconnect, busy, children }: {
  provider: Provider; state: ProviderState; canManage: boolean; onConnect: () => void; onDisconnect: () => void; busy: boolean; children?: ReactNode;
}) {
  const connection = state.connection;
  return (
    <section className="dp-card dp-connection">
      <div className="dp-connection-main">
        <div className={`dp-provider-logo dp-logo-${provider}`}>{PROVIDER_META[provider].icon}</div>
        <div className="dp-connection-copy">
          <h3>{PROVIDER_META[provider].label}</h3>
          {connection.connected ? (
            <p><span className="dp-connection-state"><CheckCircle size={15} weight="fill" className="dp-ok" /> مرتبط</span><span className="dp-account-name" title={connection.accountName || connection.username}>{connection.accountName || connection.username}</span>{connection.username ? <span className="dp-muted dp-account-name" title={connection.username}>@{connection.username}</span> : null}<small className="dp-muted">منذ {marketingDate(connection.connectedAtIso)}</small></p>
          ) : <p className="dp-muted">{provider === "snapchat" && state.windsorAdsConfigured ? "النشر الرسمي غير مربوط — الحملات متاحة عبر Windsor.ai" : "غير مربوط بعد"}</p>}
          {connection.lastError ? <p className="dp-error-text"><WarningCircle size={15} /> {connection.lastError}</p> : null}
        </div>
        <div className="dp-connection-actions">
          {connection.avatarUrl ? <img src={connection.avatarUrl} alt="" className="dp-avatar" /> : null}
          {canManage ? (connection.connected ? (
            <>
              <button type="button" className="secondary" onClick={onConnect} disabled={busy || !state.configured}><LinkSimple size={16} /> إعادة الربط</button>
              <button type="button" className="danger" onClick={onDisconnect} disabled={busy}><LinkBreak size={16} /> فصل</button>
            </>
          ) : (
            <button type="button" className="primary" onClick={onConnect} disabled={busy || !state.configured}>
              {busy ? <SpinnerGap className="marketing-spin" size={16} /> : <LinkSimple size={16} />} ربط الحساب
            </button>
          )) : null}
        </div>
      </div>
      {!state.configured ? (
        <div className="dp-config-warning">
          <WarningCircle size={18} />
          <div>
            <b>{provider === "snapchat" && state.windsorAdsConfigured ? "إعداد النشر الرسمي غير مكتمل (لا يمنع قراءة الحملات):" : "إعداد المنصة غير مكتمل في Vercel:"}</b> {state.missing.join("، ")}
            {state.redirectUri ? <div>رابط الرجوع (Redirect URI): <code>{state.redirectUri}</code></div> : null}
          </div>
        </div>
      ) : null}
      {children}
    </section>
  );
}

function useMediaPicker() {
  const [media, setMedia] = useState<SelectedMedia | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => () => { if (media) URL.revokeObjectURL(media.url); }, [media]);
  const pick = useCallback(async (file: File | null | undefined) => {
    if (!file) { setMedia(null); return; }
    setMedia(await readMedia(file));
  }, []);
  const clear = useCallback(() => { setMedia(null); if (inputRef.current) inputRef.current.value = ""; }, []);
  return { media, pick, clear, inputRef };
}

function MediaField({ provider, picker, disabled }: { provider: Provider; picker: ReturnType<typeof useMediaPicker>; disabled: boolean }) {
  const { media } = picker;
  return (
    <div className="dp-media-field">
      <label className="dp-file-button">
        <UploadSimple size={18} /> {media ? "تغيير الملف" : provider === "tiktok" || provider === "youtube" ? "اختر فيديو" : "اختر فيديو أو صورة"}
        <input ref={picker.inputRef} type="file" accept={ACCEPT[provider]} disabled={disabled} onChange={(event) => void picker.pick(event.target.files?.[0])} />
      </label>
      {media ? (
        <div className="dp-preview">
          {media.isVideo ? <video src={media.url} controls playsInline /> : <img src={media.url} alt="" />}
          <div className="dp-preview-meta">
            <b>{media.file.name}</b>
            <span>{bytes(media.file.size)}{media.durationSec ? ` · ${Math.round(media.durationSec)} ثانية` : ""}{media.width && media.height ? ` · ${media.width}×${media.height}` : ""}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ProgressLine({ stage }: { stage: { text: string; percent: number } | null }) {
  if (!stage) return null;
  return (
    <div className="dp-progress">
      <div className="dp-progress-bar"><span style={{ width: `${Math.max(2, Math.min(100, stage.percent))}%` }} /></div>
      <small>{stage.text} · {Math.round(stage.percent)}%</small>
    </div>
  );
}

/* ---------------------------------------------------------------- TikTok */

function TikTokComposer({ onPublished, canPublish }: { onPublished: () => void; canPublish: boolean }) {
  const picker = useMediaPicker();
  const [creator, setCreator] = useState<CreatorInfo | null>(null);
  const [creatorError, setCreatorError] = useState("");
  const [loadingCreator, setLoadingCreator] = useState(false);
  const [title, setTitle] = useState("");
  const [privacy, setPrivacy] = useState("");
  const [allowComment, setAllowComment] = useState(false);
  const [allowDuet, setAllowDuet] = useState(false);
  const [allowStitch, setAllowStitch] = useState(false);
  const [disclosure, setDisclosure] = useState(false);
  const [yourBrand, setYourBrand] = useState(false);
  const [brandedContent, setBrandedContent] = useState(false);
  const [isAigc, setIsAigc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<{ text: string; percent: number } | null>(null);
  const [message, setMessage] = useState<{ type: "error" | "success" | "info"; text: string } | null>(null);

  const loadCreator = useCallback(async () => {
    setLoadingCreator(true);
    setCreatorError("");
    try {
      const result = await api<{ creator: CreatorInfo }>({ action: "tiktok_creator_info", provider: "tiktok" });
      setCreator(result.creator);
      setPrivacy((current) => (result.creator.privacyLevelOptions.includes(current) ? current : ""));
    } catch (error: any) {
      setCreator(null);
      setCreatorError(error?.message || "تعذر قراءة بيانات حساب TikTok");
    } finally {
      setLoadingCreator(false);
    }
  }, []);
  useEffect(() => { if (canPublish) void loadCreator(); }, [canPublish, loadCreator]);
  useEffect(() => { if (brandedContent && privacy === "SELF_ONLY") setPrivacy(""); }, [brandedContent, privacy]);
  useEffect(() => { if (!disclosure) { setYourBrand(false); setBrandedContent(false); } }, [disclosure]);

  const media = picker.media;
  const tooLong = Boolean(media?.durationSec && creator?.maxVideoPostDurationSec && media.durationSec > creator.maxVideoPostDurationSec);
  const disclosureIncomplete = disclosure && !yourBrand && !brandedContent;
  const blockedReason = !creator ? "لا يمكن النشر قبل قراءة بيانات حساب TikTok"
    : !media ? "اختر الفيديو"
      : tooLong ? `مدة الفيديو أطول من المسموح لهذا الحساب (${creator.maxVideoPostDurationSec} ثانية)`
        : !privacy ? "اختر من يمكنه مشاهدة الفيديو"
          : disclosureIncomplete ? "You need to indicate if your content promotes yourself, a third party, or both."
            : "";
  const label = brandedContent ? "Paid partnership" : yourBrand ? "Promotional content" : "";

  async function submit() {
    if (!media || blockedReason) return;
    setBusy(true);
    setMessage(null);
    try {
      const posts = await runPublish("tiktok", media, {
        title, privacyLevel: privacy, allowComment, allowDuet, allowStitch, commercialDisclosure: disclosure, yourBrand, brandedContent, isAigc, consent: true,
      }, (text, percent) => setStage({ text, percent }));
      const post = posts[0];
      if (post?.status === "failed") throw new Error(post.error || "فشل النشر على TikTok");
      setMessage({ type: "success", text: "Your video was sent to TikTok. It may take a few minutes for the content to process and be visible on your profile. · تم إرسال الفيديو إلى TikTok، وقد يستغرق ظهوره على الحساب بضع دقائق." });
      picker.clear();
      setTitle("");
      setPrivacy("");
      setAllowComment(false); setAllowDuet(false); setAllowStitch(false);
      setDisclosure(false); setIsAigc(false);
      onPublished();
      if (post?.id) {
        for (let attempt = 0; attempt < 24; attempt += 1) {
          await wait(5000);
          const refreshed = await api<{ post: DirectPost }>({ action: "refresh_status", provider: "tiktok", postId: post.id }).catch(() => null);
          if (!refreshed || refreshed.post.status !== "processing") { onPublished(); break; }
        }
      }
    } catch (error: any) {
      setMessage({ type: "error", text: error?.message || "تعذر النشر على TikTok" });
      onPublished();
    } finally {
      setBusy(false);
      setStage(null);
      void loadCreator();
    }
  }

  if (!canPublish) return <section className="dp-card"><p className="dp-muted">لا توجد صلاحية «النشر الآن» لهذا المستخدم.</p></section>;
  return (
    <section className="dp-card dp-composer">
      <div className="dp-card-head">
        <h3><TiktokLogo size={18} /> Post to TikTok · نشر فيديو على تيك توك</h3>
        <button type="button" className="secondary compact-button" onClick={() => void loadCreator()} disabled={loadingCreator || busy}>
          {loadingCreator ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} تحديث الحساب
        </button>
      </div>
      {creatorError ? <MarketingAlert>{creatorError}</MarketingAlert> : null}
      {creator ? (
        <div className="dp-creator">
          {creator.avatarUrl ? <img src={creator.avatarUrl} alt="" className="dp-avatar" /> : null}
          <div><small>Posting to · النشر على حساب</small><b>{creator.nickname}</b>{creator.username ? <span>@{creator.username}</span> : null}</div>
          {creator.maxVideoPostDurationSec ? <span className="dp-chip">Max {creator.maxVideoPostDurationSec}s</span> : null}
        </div>
      ) : null}
      <div className="dp-grid">
        <div>
          <MediaField provider="tiktok" picker={picker} disabled={busy || !creator} />
          {tooLong ? <p className="dp-error-text">مدة الفيديو أطول من الحد المسموح لهذا الحساب.</p> : null}
        </div>
        <div className="dp-fields">
          <label className="dp-field">
            <span>Title · العنوان والوصف</span>
            <textarea value={title} maxLength={2200} rows={4} onChange={(event) => setTitle(event.target.value)} disabled={busy} placeholder="اكتب الوصف والهاشتاجات" />
            <small>{title.length}/2200</small>
          </label>
          <label className="dp-field">
            <span>Who can view this video · من يمكنه المشاهدة</span>
            <select value={privacy} onChange={(event) => setPrivacy(event.target.value)} disabled={busy || !creator}>
              <option value="" disabled>اختر · Select</option>
              {(creator?.privacyLevelOptions || []).map((option) => (
                <option key={option} value={option} disabled={brandedContent && option === "SELF_ONLY"} title={brandedContent && option === "SELF_ONLY" ? "Branded content visibility cannot be set to private." : undefined}>
                  {PRIVACY_LABELS[option] || option}
                </option>
              ))}
            </select>
            {brandedContent ? <small className="dp-muted">Branded content visibility cannot be set to private.</small> : null}
          </label>
          <fieldset className="dp-field dp-checks">
            <legend>Allow users to · السماح للمستخدمين بـ</legend>
            <label className={creator?.commentDisabled ? "dp-disabled" : ""}><input type="checkbox" checked={allowComment} disabled={busy || !creator || creator.commentDisabled} onChange={(event) => setAllowComment(event.target.checked)} /> Comment · التعليق</label>
            <label className={creator?.duetDisabled ? "dp-disabled" : ""}><input type="checkbox" checked={allowDuet} disabled={busy || !creator || creator.duetDisabled} onChange={(event) => setAllowDuet(event.target.checked)} /> Duet</label>
            <label className={creator?.stitchDisabled ? "dp-disabled" : ""}><input type="checkbox" checked={allowStitch} disabled={busy || !creator || creator.stitchDisabled} onChange={(event) => setAllowStitch(event.target.checked)} /> Stitch</label>
          </fieldset>
          <div className="dp-field dp-disclosure">
            <label className="dp-switch">
              <input type="checkbox" checked={disclosure} disabled={busy} onChange={(event) => setDisclosure(event.target.checked)} />
              <span><b>Disclose video content · الإفصاح عن محتوى ترويجي</b><small>Turn on to disclose that this video promotes goods or services in exchange for something of value.</small></span>
            </label>
            {disclosure ? (
              <div className="dp-disclosure-options">
                <label><input type="checkbox" checked={yourBrand} disabled={busy} onChange={(event) => setYourBrand(event.target.checked)} /> <span><b>Your brand · علامتك التجارية</b><small>You are promoting yourself or your own business.</small></span></label>
                <label><input type="checkbox" checked={brandedContent} disabled={busy} onChange={(event) => setBrandedContent(event.target.checked)} /> <span><b>Branded content · محتوى مدفوع لطرف ثالث</b><small>You are promoting another brand or a third party.</small></span></label>
                {label ? <p className="dp-label-note">Your video will be labeled as "{label}".</p> : null}
                {disclosureIncomplete ? <p className="dp-error-text">You need to indicate if your content promotes yourself, a third party, or both.</p> : null}
              </div>
            ) : null}
          </div>
          <label className="dp-check-inline"><input type="checkbox" checked={isAigc} disabled={busy} onChange={(event) => setIsAigc(event.target.checked)} /> AI-generated content · محتوى مولد بالذكاء الاصطناعي</label>
          <p className="dp-consent">
            {brandedContent ? (
              <>By posting, you agree to TikTok's <a href="https://www.tiktok.com/legal/page/global/bc-policy/en" target="_blank" rel="noreferrer">Branded Content Policy</a> and <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noreferrer">Music Usage Confirmation</a>.</>
            ) : (
              <>By posting, you agree to TikTok's <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noreferrer">Music Usage Confirmation</a>.</>
            )}
          </p>
          <ProgressLine stage={stage} />
          {message ? <MarketingAlert type={message.type}>{message.text}</MarketingAlert> : null}
          <button type="button" className="primary dp-publish" disabled={busy || Boolean(blockedReason)} title={blockedReason || undefined} onClick={() => void submit()}>
            {busy ? <SpinnerGap className="marketing-spin" size={18} /> : <PaperPlaneTilt size={18} />} Post · نشر
          </button>
          {blockedReason && !busy ? <small className="dp-muted">{blockedReason}</small> : null}
        </div>
      </div>
    </section>
  );
}

function TikTokInsights() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setData(await api({ action: "overview", provider: "tiktok" })); } catch (failure: any) { setError(failure?.message || "تعذر تحميل الإحصائيات"); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const profile = data?.profile;
  return (
    <section className="dp-card">
      <div className="dp-card-head"><h3><ChartBar size={18} /> نتائج الحساب والفيديوهات</h3><button type="button" className="secondary compact-button" onClick={() => void load()} disabled={loading}>{loading ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} تحديث</button></div>
      {error ? <MarketingAlert>{error}</MarketingAlert> : null}
      {profile ? (
        <div className="dp-kpis">
          <div><small>المتابعون</small><b>{number(profile.followers)}</b></div>
          <div><small>يتابع</small><b>{number(profile.following)}</b></div>
          <div><small>الإعجابات</small><b>{number(profile.likes)}</b></div>
          <div><small>الفيديوهات</small><b>{number(profile.videos)}</b></div>
        </div>
      ) : null}
      {data?.videosError ? <p className="dp-muted">{data.videosError}</p> : null}
      {data?.videos?.length ? (
        <div className="dp-table-wrap" tabIndex={0}>
          <table className="dp-table">
            <thead><tr><th>الفيديو</th><th>التاريخ</th><th>المشاهدات</th><th>الإعجابات</th><th>التعليقات</th><th>المشاركات</th></tr></thead>
            <tbody>{data.videos.map((video: any) => (
              <tr key={video.id}>
                <td className="dp-media-cell">{video.coverUrl ? <img src={video.coverUrl} alt="" /> : null}<a href={video.shareUrl} target="_blank" rel="noreferrer">{video.title || video.id}</a></td>
                <td>{marketingDate(video.createdAtIso)}</td><td>{number(video.views)}</td><td>{number(video.likes)}</td><td>{number(video.comments)}</td><td>{number(video.shares)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- Snapchat */

function SnapchatComposer({ onPublished, canPublish }: { onPublished: () => void; canPublish: boolean }) {
  const picker = useMediaPicker();
  const [kind, setKind] = useState<"story" | "saved_story" | "spotlight">("story");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [locale, setLocale] = useState("ar_SA");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<{ text: string; percent: number } | null>(null);
  const [message, setMessage] = useState<{ type: "error" | "success" | "info"; text: string } | null>(null);
  const media = picker.media;
  const videoOutOfRange = Boolean(media?.isVideo && media.durationSec && (media.durationSec < 5 || media.durationSec > 300));
  const blockedReason = !media ? "اختر الملف"
    : kind === "spotlight" && !media.isVideo ? "Spotlight يقبل فيديو فقط"
      : videoOutOfRange ? "مدة الفيديو يجب أن تكون بين 5 و300 ثانية"
        : kind === "saved_story" && !title.trim() ? "اكتب عنوان الستوري المحفوظة"
          : !consent ? "أكد مطابقة المحتوى لإرشادات Snapchat" : "";

  async function submit() {
    if (!media || blockedReason) return;
    setBusy(true); setMessage(null);
    try {
      const posts = await runPublish("snapchat", media, { kind, title, description, locale, consent }, (text, percent) => setStage({ text, percent }));
      const post = posts[0];
      if (post?.status === "failed") throw new Error(post.error || "فشل النشر على Snapchat");
      setMessage({ type: "success", text: kind === "spotlight" ? "تم إرسال السبوتلايت، وهو الآن قيد مراجعة Snapchat." : "تم النشر على Snapchat." });
      picker.clear(); setTitle(""); setDescription(""); setConsent(false);
      onPublished();
    } catch (error: any) {
      setMessage({ type: "error", text: error?.message || "تعذر النشر على Snapchat" });
      onPublished();
    } finally { setBusy(false); setStage(null); }
  }

  if (!canPublish) return <section className="dp-card"><p className="dp-muted">لا توجد صلاحية «النشر الآن» لهذا المستخدم.</p></section>;
  return (
    <section className="dp-card dp-composer">
      <div className="dp-card-head"><h3><SnapchatLogo size={18} /> نشر على سناب شات</h3></div>
      <div className="dp-grid">
        <MediaField provider="snapchat" picker={picker} disabled={busy} />
        <div className="dp-fields">
          <div className="dp-segment">
            {([["story", "ستوري"], ["saved_story", "ستوري محفوظة"], ["spotlight", "سبوتلايت"]] as const).map(([value, text]) => (
              <button key={value} type="button" className={kind === value ? "active" : ""} onClick={() => setKind(value)} disabled={busy}>{text}</button>
            ))}
          </div>
          {kind === "saved_story" ? (
            <label className="dp-field"><span>عنوان الستوري المحفوظة</span><input value={title} maxLength={45} onChange={(event) => setTitle(event.target.value)} disabled={busy} /><small>{title.length}/45</small></label>
          ) : null}
          {kind === "spotlight" ? (
            <>
              <label className="dp-field"><span>وصف السبوتلايت والهاشتاجات</span><textarea value={description} maxLength={160} rows={3} onChange={(event) => setDescription(event.target.value)} disabled={busy} /><small>{description.length}/160</small></label>
              <label className="dp-field"><span>لغة المحتوى</span>
                <select value={locale} onChange={(event) => setLocale(event.target.value)} disabled={busy}>
                  <option value="ar_SA">العربية (السعودية)</option>
                  <option value="ar_AE">العربية (الإمارات)</option>
                  <option value="en_US">English (US)</option>
                </select>
              </label>
            </>
          ) : null}
          <p className="dp-muted">الفيديو MP4 بين 5 و300 ثانية، ويفضل 9:16. الصور JPG/PNG للستوري فقط.</p>
          <label className="dp-check-inline"><input type="checkbox" checked={consent} disabled={busy} onChange={(event) => setConsent(event.target.checked)} /> المحتوى يطابق <a href="https://values.snap.com/policy/policy-community-guidelines" target="_blank" rel="noreferrer">إرشادات مجتمع Snapchat</a></label>
          <ProgressLine stage={stage} />
          {message ? <MarketingAlert type={message.type}>{message.text}</MarketingAlert> : null}
          <button type="button" className="primary dp-publish" disabled={busy || Boolean(blockedReason)} title={blockedReason || undefined} onClick={() => void submit()}>
            {busy ? <SpinnerGap className="marketing-spin" size={18} /> : <PaperPlaneTilt size={18} />} نشر
          </button>
          {blockedReason && !busy ? <small className="dp-muted">{blockedReason}</small> : null}
        </div>
      </div>
    </section>
  );
}

const SNAP_STAT_LABELS: Record<string, string> = {
  SUBSCRIBERS: "المشتركون", SUBSCRIBERS_GAINED: "مشتركون جدد", VIEWS: "المشاهدات", VIEWERS: "المشاهدون", SHARES: "المشاركات",
  INTERACTIONS: "التفاعلات", AVG_VIEW_TIME_MILLIS: "متوسط المشاهدة (ث)", SPOTLIGHT_VIEWS: "مشاهدات", SPOTLIGHT_UNIQUES: "مشاهدون", SPOTLIGHT_SUBSCRIBES: "اشتراكات",
};
function snapValue(key: string, value: number) { return key === "AVG_VIEW_TIME_MILLIS" ? (value / 1000).toFixed(1) : number(value); }

function SnapchatInsights({ posts }: { posts: DirectPost[] }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setData(await api({ action: "overview", provider: "snapchat" })); } catch (failure: any) { setError(failure?.message || "تعذر تحميل الإحصائيات"); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const spotlightPosts = posts.filter((post) => post.kind === "spotlight" && post.externalPostId);
  return (
    <section className="dp-card">
      <div className="dp-card-head"><h3><ChartBar size={18} /> نتائج الحساب</h3><button type="button" className="secondary compact-button" onClick={() => void load()} disabled={loading}>{loading ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} تحديث</button></div>
      {error ? <MarketingAlert>{error}</MarketingAlert> : null}
      {data ? (
        <>
          <h4 className="dp-subtitle">إجمالي الحساب</h4>
          <div className="dp-kpis">{Object.entries(data.lifetime || {}).map(([key, value]) => <div key={key}><small>{SNAP_STAT_LABELS[key] || key}</small><b>{snapValue(key, Number(value))}</b></div>)}</div>
          <h4 className="dp-subtitle">آخر 28 يوم</h4>
          <div className="dp-kpis">{Object.entries(data.last28Days || {}).map(([key, value]) => <div key={key}><small>{SNAP_STAT_LABELS[key] || key}</small><b>{snapValue(key, Number(value))}</b></div>)}</div>
          {spotlightPosts.length ? (
            <div className="dp-table-wrap">
              <table className="dp-table">
                <thead><tr><th>سبوتلايت</th><th>المشاهدات</th><th>المشاهدون</th><th>الاشتراكات</th></tr></thead>
                <tbody>{spotlightPosts.map((post) => {
                  const stats = data.spotlightStats?.[post.externalPostId] || {};
                  return <tr key={post.id}><td>{post.title || post.mediaName}</td><td>{number(stats.SPOTLIGHT_VIEWS)}</td><td>{number(stats.SPOTLIGHT_UNIQUES)}</td><td>{number(stats.SPOTLIGHT_SUBSCRIBES)}</td></tr>;
                })}</tbody>
              </table>
            </div>
          ) : null}
          {data.errors?.length ? <p className="dp-muted">{data.errors.join(" · ")}</p> : null}
        </>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- YouTube */

const YOUTUBE_CATEGORIES: Array<[string, string]> = [
  ["2", "سيارات ومركبات · Autos & Vehicles"], ["22", "أشخاص ومدونات · People & Blogs"], ["24", "ترفيه · Entertainment"],
  ["26", "إرشادات وأسلوب · Howto & Style"], ["27", "تعليم · Education"], ["28", "علوم وتقنية · Science & Technology"],
];

function YouTubeComposer({ onPublished, canPublish }: { onPublished: () => void; canPublish: boolean }) {
  const picker = useMediaPicker();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [categoryId, setCategoryId] = useState("2");
  const [privacy, setPrivacy] = useState("");
  const [kids, setKids] = useState<"" | "yes" | "no">("");
  const [notify, setNotify] = useState(false);
  const [synthetic, setSynthetic] = useState(false);
  const [language, setLanguage] = useState<"ar" | "en">("ar");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<{ text: string; percent: number } | null>(null);
  const [message, setMessage] = useState<{ type: "error" | "success" | "info"; text: string } | null>(null);
  const media = picker.media;
  const blockedReason = !media ? "اختر الفيديو"
    : !title.trim() ? "اكتب عنوان الفيديو"
      : !privacy ? "اختر خصوصية الفيديو"
        : !kids ? "حدد هل الفيديو موجّه للأطفال"
          : !consent ? "أكد مطابقة المحتوى لشروط YouTube" : "";

  async function submit() {
    if (!media || blockedReason) return;
    setBusy(true); setMessage(null);
    try {
      const posts = await runPublish("youtube", media, {
        title, description, tags, categoryId, privacyStatus: privacy, madeForKids: kids === "yes", notifySubscribers: notify,
        containsSyntheticMedia: synthetic, language, consent,
      }, (text, percent) => setStage({ text, percent }));
      const post = posts[0];
      if (post?.status === "failed") throw new Error(post.error || "فشل النشر على YouTube");
      setMessage({ type: "success", text: "تم رفع الفيديو إلى YouTube وهو الآن قيد المعالجة. تابع حالته من السجل." });
      picker.clear(); setTitle(""); setDescription(""); setTags(""); setConsent(false);
      onPublished();
    } catch (error: any) {
      setMessage({ type: "error", text: error?.message || "تعذر النشر على YouTube" });
      onPublished();
    } finally { setBusy(false); setStage(null); }
  }

  if (!canPublish) return <section className="dp-card"><p className="dp-muted">لا توجد صلاحية «النشر الآن» لهذا المستخدم.</p></section>;
  return (
    <section className="dp-card dp-composer">
      <div className="dp-card-head"><h3><YoutubeLogo size={18} /> نشر على يوتيوب</h3></div>
      <div className="dp-grid">
        <MediaField provider="youtube" picker={picker} disabled={busy} />
        <div className="dp-fields">
          <label className="dp-field"><span>عنوان الفيديو</span><input value={title} maxLength={100} onChange={(event) => setTitle(event.target.value)} disabled={busy} /><small>{title.length}/100</small></label>
          <label className="dp-field"><span>الوصف</span><textarea value={description} maxLength={4800} rows={4} onChange={(event) => setDescription(event.target.value)} disabled={busy} /><small>{description.length}/4800</small></label>
          <label className="dp-field"><span>الوسوم (مفصولة بفواصل)</span><input value={tags} onChange={(event) => setTags(event.target.value)} disabled={busy} /></label>
          <label className="dp-field"><span>التصنيف</span>
            <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} disabled={busy}>
              {YOUTUBE_CATEGORIES.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </label>
          <label className="dp-field"><span>لغة الفيديو</span>
            <select value={language} onChange={(event) => setLanguage(event.target.value === "en" ? "en" : "ar")} disabled={busy}>
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </select>
          </label>
          <label className="dp-field"><span>الخصوصية</span>
            <select value={privacy} onChange={(event) => setPrivacy(event.target.value)} disabled={busy}>
              <option value="" disabled>اختر · Select</option>
              <option value="private">Private · خاص</option>
              <option value="unlisted">Unlisted · غير مدرج</option>
              <option value="public">Public · عام</option>
            </select>
          </label>
          {privacy === "public" ? <p className="dp-muted">إذا كان مشروع Google API غير موثّق بعد، سيحوّل YouTube الفيديو تلقائيًا إلى «خاص» وسيظهر ذلك في السجل.</p> : null}
          <fieldset className="dp-field">
            <legend>هل الفيديو موجّه للأطفال؟ (إلزامي من YouTube)</legend>
            <label className="dp-check-inline"><input type="radio" name="yt-kids" checked={kids === "no"} disabled={busy} onChange={() => setKids("no")} /> لا، ليس موجّهًا للأطفال</label>
            <label className="dp-check-inline"><input type="radio" name="yt-kids" checked={kids === "yes"} disabled={busy} onChange={() => setKids("yes")} /> نعم، موجّه للأطفال</label>
          </fieldset>
          <label className="dp-check-inline"><input type="checkbox" checked={notify} disabled={busy} onChange={(event) => setNotify(event.target.checked)} /> إشعار المشتركين بالفيديو الجديد</label>
          <label className="dp-check-inline"><input type="checkbox" checked={synthetic} disabled={busy} onChange={(event) => setSynthetic(event.target.checked)} /> الفيديو يحتوي مشاهد معدّلة أو مولّدة بالذكاء الاصطناعي</label>
          <p className="dp-muted">MP4 أو MOV أو WebM. الفيديو الرأسي حتى 3 دقائق يُنشر كـ Shorts تلقائيًا. الرفع الواحد يستهلك 1600 من حصة YouTube اليومية (10,000).</p>
          <label className="dp-check-inline"><input type="checkbox" checked={consent} disabled={busy} onChange={(event) => setConsent(event.target.checked)} /> أوافق على <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">شروط خدمة YouTube</a> وأن المحتوى يطابق <a href="https://www.youtube.com/howyoutubeworks/policies/community-guidelines/" target="_blank" rel="noreferrer">إرشادات المجتمع</a></label>
          <ProgressLine stage={stage} />
          {message ? <MarketingAlert type={message.type}>{message.text}</MarketingAlert> : null}
          <button type="button" className="primary dp-publish" disabled={busy || Boolean(blockedReason)} title={blockedReason || undefined} onClick={() => void submit()}>
            {busy ? <SpinnerGap className="marketing-spin" size={18} /> : <PaperPlaneTilt size={18} />} نشر
          </button>
          {blockedReason && !busy ? <small className="dp-muted">{blockedReason}</small> : null}
        </div>
      </div>
    </section>
  );
}

const PRIVACY_AR: Record<string, string> = { private: "خاص", unlisted: "غير مدرج", public: "عام" };

function YouTubeInsights({ posts }: { posts: DirectPost[] }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setData(await api({ action: "overview", provider: "youtube" })); } catch (failure: any) { setError(failure?.message || "تعذر تحميل الإحصائيات"); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const profile = data?.profile;
  const locked = posts.filter((post) => post.settings?.privacyLocked);
  return (
    <section className="dp-card">
      <div className="dp-card-head"><h3><ChartBar size={18} /> نتائج القناة والفيديوهات</h3><button type="button" className="secondary compact-button" onClick={() => void load()} disabled={loading}>{loading ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} تحديث</button></div>
      {error ? <MarketingAlert>{error}</MarketingAlert> : null}
      {locked.length ? <MarketingAlert>{locked.length} فيديو تحوّل إلى «خاص» من YouTube لأن مشروع Google API غير موثّق بعد. يعود النشر العام بعد اعتماد التطبيق.</MarketingAlert> : null}
      {profile ? (
        <div className="dp-kpis">
          <div><small>المشتركون</small><b>{number(profile.subscribers)}</b></div>
          <div><small>المشاهدات</small><b>{number(profile.views)}</b></div>
          <div><small>الفيديوهات</small><b>{number(profile.videos)}</b></div>
        </div>
      ) : null}
      {data?.videosError ? <p className="dp-muted">{data.videosError}</p> : null}
      {data?.videos?.length ? (
        <div className="dp-table-wrap" tabIndex={0}>
          <table className="dp-table">
            <thead><tr><th>الفيديو</th><th>التاريخ</th><th>الخصوصية</th><th>المشاهدات</th><th>الإعجابات</th><th>التعليقات</th></tr></thead>
            <tbody>{data.videos.map((video: any) => (
              <tr key={video.id}>
                <td className="dp-media-cell">{video.coverUrl ? <img src={video.coverUrl} alt="" /> : null}<a href={video.shareUrl} target="_blank" rel="noreferrer">{video.title || video.id}</a></td>
                <td>{marketingDate(video.createdAtIso)}</td><td>{PRIVACY_AR[video.privacy] || video.privacy || "—"}</td><td>{number(video.views)}</td><td>{number(video.likes)}</td><td>{number(video.comments)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- Meta */

function MetaComposer({ state, onPublished, canPublish }: { state: ProviderState; onPublished: () => void; canPublish: boolean }) {
  const picker = useMediaPicker();
  const hasInstagram = Boolean(state.meta?.igId);
  const [facebook, setFacebook] = useState(true);
  const [instagram, setInstagram] = useState(hasInstagram);
  const [format, setFormat] = useState<"post" | "story">("post");
  const [caption, setCaption] = useState("");
  const [title, setTitle] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<{ text: string; percent: number } | null>(null);
  const [message, setMessage] = useState<{ type: "error" | "success" | "info"; text: string } | null>(null);
  useEffect(() => { if (!hasInstagram) setInstagram(false); }, [hasInstagram]);
  const media = picker.media;
  const story = format === "story";
  const targets = [facebook ? "facebook" : "", instagram ? "instagram" : ""].filter(Boolean);
  const storyTooLong = Boolean(story && media?.isVideo && media.durationSec && (media.durationSec < 3 || media.durationSec > 60));
  const blockedReason = !media ? "اختر الملف"
    : !targets.length ? "اختر فيسبوك أو إنستجرام"
      : instagram && !media.isVideo && media.file.type !== "image/jpeg" ? "إنستجرام يقبل الصور JPG فقط"
        : storyTooLong ? "فيديو الستوري يجب أن يكون بين 3 و60 ثانية"
          : !consent ? "أكد مراجعة المحتوى" : "";

  async function submit() {
    if (!media || blockedReason) return;
    setBusy(true); setMessage(null);
    try {
      const posts = await runPublish("meta", media, { targets, format, caption: story ? "" : caption, title: story ? "" : title, consent }, (text, percent) => setStage({ text, percent }));
      const failed = posts.filter((post) => post.status === "failed");
      if (failed.length === posts.length) throw new Error(failed.map((post) => post.error).filter(Boolean).join(" · ") || "فشل النشر");
      setMessage({ type: failed.length ? "info" : "success", text: failed.length ? `تم الإرسال جزئيًا: ${failed.map((post) => `${KIND_LABELS[post.kind] || post.kind}: ${post.error}`).join(" · ")}` : story ? "تم إرسال الستوري. الفيديو قد يحتاج دقيقة للمعالجة قبل الظهور." : "تم الإرسال. الفيديو قد يحتاج دقائق للمعالجة قبل الظهور." });
      picker.clear(); setCaption(""); setTitle(""); setConsent(false);
      onPublished();
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const pending = posts.filter((post) => post.status === "processing");
        if (!pending.length) break;
        await wait(6000);
        const refreshed = await api<{ posts: DirectPost[] }>({ action: "refresh_pending", provider: "meta" }).catch(() => null);
        onPublished();
        if (refreshed && !refreshed.posts.some((post) => pending.some((item) => item.id === post.id && post.status === "processing"))) break;
      }
    } catch (error: any) {
      setMessage({ type: "error", text: error?.message || "تعذر النشر" });
      onPublished();
    } finally { setBusy(false); setStage(null); }
  }

  if (!canPublish) return <section className="dp-card"><p className="dp-muted">لا توجد صلاحية «النشر الآن» لهذا المستخدم.</p></section>;
  return (
    <section className="dp-card dp-composer">
      <div className="dp-card-head"><h3><PaperPlaneTilt size={18} /> {story ? "ستوري على فيسبوك وإنستجرام" : "نشر على فيسبوك وإنستجرام"}</h3></div>
      <div className="dp-grid">
        <MediaField provider="meta" picker={picker} disabled={busy} />
        <div className="dp-fields">
          <fieldset className="dp-field dp-checks">
            <legend>النشر على</legend>
            <label><input type="checkbox" checked={facebook} disabled={busy} onChange={(event) => setFacebook(event.target.checked)} /> <FacebookLogo size={16} /> صفحة {state.meta?.pageName || "فيسبوك"}</label>
            <label className={!hasInstagram ? "dp-disabled" : ""}><input type="checkbox" checked={instagram} disabled={busy || !hasInstagram} onChange={(event) => setInstagram(event.target.checked)} /> <InstagramLogo size={16} /> {hasInstagram ? `@${state.meta?.igUsername}` : "لا يوجد حساب إنستجرام مرتبط بالصفحة"}</label>
          </fieldset>
          <div className="dp-field"><span>نوع النشر</span>
            <div className="dp-segment" role="radiogroup" aria-label="نوع النشر">
              <button type="button" role="radio" aria-checked={!story} className={!story ? "active" : ""} disabled={busy} onClick={() => setFormat("post")}>منشور / ريلز</button>
              <button type="button" role="radio" aria-checked={story} className={story ? "active" : ""} disabled={busy} onClick={() => setFormat("story")}>ستوري</button>
            </div>
          </div>
          {!story ? (
            <>
              <label className="dp-field"><span>الكابشن</span><textarea value={caption} maxLength={2200} rows={5} onChange={(event) => setCaption(event.target.value)} disabled={busy} /><small>{caption.length}/2200</small></label>
              {facebook && media?.isVideo ? <label className="dp-field"><span>عنوان فيديو فيسبوك (اختياري)</span><input value={title} maxLength={255} onChange={(event) => setTitle(event.target.value)} disabled={busy} /></label> : null}
              <p className="dp-muted">فيديو إنستجرام يُنشر كـ Reels (MP4/MOV حتى 15 دقيقة)، والصور JPG.</p>
            </>
          ) : (
            <p className="dp-muted">الستوري بدون كابشن، ويختفي بعد 24 ساعة. الفيديو من 3 إلى 60 ثانية (MP4/MOV)، والصور JPG لإنستجرام وJPG/PNG لفيسبوك. المقاس المناسب عمودي 9:16 (1080×1920).</p>
          )}
          <label className="dp-check-inline"><input type="checkbox" checked={consent} disabled={busy} onChange={(event) => setConsent(event.target.checked)} /> راجعت المحتوى والكابشن وجاهز للنشر</label>
          <ProgressLine stage={stage} />
          {message ? <MarketingAlert type={message.type}>{message.text}</MarketingAlert> : null}
          <button type="button" className="primary dp-publish" disabled={busy || Boolean(blockedReason)} title={blockedReason || undefined} onClick={() => void submit()}>
            {busy ? <SpinnerGap className="marketing-spin" size={18} /> : <PaperPlaneTilt size={18} />} نشر
          </button>
          {blockedReason && !busy ? <small className="dp-muted">{blockedReason}</small> : null}
        </div>
      </div>
    </section>
  );
}

function MetaPageSelector({ state, canManage, onChanged }: { state: ProviderState; canManage: boolean; onChanged: () => void }) {
  const pages = state.meta?.pages || [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!state.connection.connected || pages.length < 2) return null;
  return (
    <div className="dp-page-selector">
      <span>الصفحة المستخدمة:</span>
      <select value={state.meta?.pageId || ""} disabled={!canManage || busy} onChange={async (event) => {
        setBusy(true); setError("");
        try { await api({ action: "meta_select_page", provider: "meta", pageId: event.target.value }); onChanged(); } catch (failure: any) { setError(failure?.message || "تعذر تغيير الصفحة"); } finally { setBusy(false); }
      }}>
        {pages.map((page) => <option key={page.id} value={page.id}>{page.name}{page.igUsername ? ` · @${page.igUsername}` : ""}</option>)}
      </select>
      {busy ? <SpinnerGap className="marketing-spin" size={16} /> : null}
      {error ? <span className="dp-error-text">{error}</span> : null}
    </div>
  );
}

function MetaInsights() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setData(await api({ action: "overview", provider: "meta" })); } catch (failure: any) { setError(failure?.message || "تعذر تحميل النتائج"); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return (
    <section className="dp-card">
      <div className="dp-card-head"><h3><ChartBar size={18} /> نتائج الصفحة والإنستجرام</h3><button type="button" className="secondary compact-button" onClick={() => void load()} disabled={loading}>{loading ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} تحديث</button></div>
      {error ? <MarketingAlert>{error}</MarketingAlert> : null}
      {data ? (
        <>
          <div className="dp-kpis">
            <div><small>متابعو الصفحة</small><b>{number(data.page?.followers)}</b></div>
            <div><small>إعجابات الصفحة</small><b>{number(data.page?.likes)}</b></div>
            {data.instagram ? <div><small>متابعو إنستجرام</small><b>{number(data.instagram.followers)}</b></div> : null}
            {data.instagram ? <div><small>منشورات إنستجرام</small><b>{number(data.instagram.mediaCount)}</b></div> : null}
          </div>
          {data.instagramMedia?.length ? (
            <>
              <h4 className="dp-subtitle"><InstagramLogo size={16} /> آخر منشورات إنستجرام</h4>
              <div className="dp-table-wrap" tabIndex={0}><table className="dp-table">
                <thead><tr><th>المنشور</th><th>التاريخ</th><th>المشاهدات</th><th>الوصول</th><th>الإعجابات</th><th>التعليقات</th><th>الحفظ</th><th>المشاركات</th></tr></thead>
                <tbody>{data.instagramMedia.map((item: any) => (
                  <tr key={item.id}><td className="dp-media-cell">{item.imageUrl ? <img src={item.imageUrl} alt="" /> : null}<a href={item.url} target="_blank" rel="noreferrer">{(item.text || item.type || item.id).slice(0, 70)}</a></td>
                    <td>{marketingDate(item.createdAtIso)}</td><td>{number(item.views)}</td><td>{number(item.reach)}</td><td>{number(item.likes)}</td><td>{number(item.comments)}</td><td>{number(item.saved)}</td><td>{number(item.shares)}</td></tr>
                ))}</tbody>
              </table></div>
            </>
          ) : null}
          {data.facebookPosts?.length ? (
            <>
              <h4 className="dp-subtitle"><FacebookLogo size={16} /> آخر منشورات فيسبوك</h4>
              <div className="dp-table-wrap" tabIndex={0}><table className="dp-table">
                <thead><tr><th>المنشور</th><th>التاريخ</th><th>المشاهدات</th><th>الوصول</th><th>الإعجابات</th><th>التعليقات</th><th>الحفظ</th><th>المشاركات</th></tr></thead>
                <tbody>{data.facebookPosts.map((item: any) => (
                  <tr key={item.id}><td className="dp-media-cell">{item.imageUrl ? <img src={item.imageUrl} alt="" /> : null}<a href={item.url} target="_blank" rel="noreferrer">{(item.text || item.id).slice(0, 70)}</a></td>
                    <td>{marketingDate(item.createdAtIso)}</td><td>{number(item.views)}</td><td>{number(item.reach)}</td><td>{number(item.reactions)}</td><td>{number(item.comments)}</td><td>{number(item.saved)}</td><td>{number(item.shares)}</td></tr>
                ))}</tbody>
              </table></div>
            </>
          ) : null}
          {data.errors?.length ? <p className="dp-muted">{data.errors.join(" · ")}</p> : null}
        </>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- Ads: Snapchat */

function SnapchatAdsPanel() {
  const provider = "snapchat" as const;
  const [data, setData] = useState<any>(null);
  const [account, setAccount] = useState("");
  const [preset] = useState("last_30d");
  const [expandedCampaign,setExpandedCampaign]=useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async (adAccountId = "", datePreset = "last_30d") => {
    setLoading(true); setError("");setExpandedCampaign(null);
    try {
      const result = await api<any>({ action: "ads", provider, adAccountId, datePreset });
      setData(result);
      setAccount(result.selectedAccountId || "");
    } catch (failure: any) { setError(failure?.message || "تعذر تحميل الحملات"); } finally { setLoading(false); }
  }, [provider]);
  useEffect(() => { void load(); }, [load]);
  const currency = data?.currency || "";
  return (
    <section className="dp-card dp-campaigns">
      <div className="dp-card-head">
        <h3><Megaphone size={18} /> الحملات الإعلانية <small className="dp-readonly">قراءة فقط</small></h3>
        <div className="dp-inline-controls">
          {data?.accounts?.length ? (
            <select aria-label="الحساب الإعلاني" value={account} onChange={(event) => { setAccount(event.target.value); void load(event.target.value, preset); }} disabled={loading}>
              {data.accounts.map((item: any) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
            </select>
          ) : null}
          <span className="dp-muted">إجمالي مدة الحملة</span>
          <button type="button" className="secondary compact-button" onClick={() => void load(account, preset)} disabled={loading}>{loading ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} تحديث</button>
        </div>
      </div>
      {error ? <MarketingAlert>{error}</MarketingAlert> : null}
      {data && !data.campaigns?.length ? <p className="dp-muted">لا توجد حملات في هذا الحساب الإعلاني.</p> : null}
      {expandedCampaign ? <DirectCampaignHierarchy key={`${account}:${expandedCampaign.id}`} provider="snapchat" campaign={{...expandedCampaign,accountId:account,accountName:data?.accounts?.find((a:any)=>a.id===account)?.name||account,currency,clicks:expandedCampaign.swipes,reach:null,leads:null,results:null,spend:expandedCampaign.statsError?null:expandedCampaign.spend,impressions:expandedCampaign.statsError?null:expandedCampaign.impressions,videoViews:expandedCampaign.statsError?null:expandedCampaign.videoViews} as AdCampaign} period="maximum" since="" until="" onBack={()=>setExpandedCampaign(null)}/> : data?.campaigns?.length ? (
        <div className="dp-table-wrap" tabIndex={0} aria-label="جدول حملات سناب شات"><table className="dp-table dp-snap-campaign-table">
          <thead><tr><th>الحملة</th><th>الحالة</th><th>الهدف</th><th>الظهور</th><th>السوايب</th><th>مشاهدات الفيديو</th><th>الصرف</th></tr></thead>
          <tbody>{data.campaigns.map((campaign: any) => (
            <tr key={campaign.id}>
              <td className="dp-text-cell"><button type="button" className="secondary compact-button" dir="auto" onClick={()=>setExpandedCampaign(campaign)}>{campaign.name}</button></td><td><DeliveryBadge status={String(campaign.status || "")} /></td><td>{campaign.objective || "—"}</td><td>{number(campaign.impressions)}</td>
              <td>{number(campaign.swipes)}</td><td>{number(campaign.videoViews)}</td>
              <td>{money(campaign.spend, currency)}{campaign.statsError ? <small className="dp-error-text">{campaign.statsError}</small> : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- Ads: Meta + TikTok (all accounts + filters) */

type AdCampaign = {
  id: string; name: string; status: string; objective: string; accountId: string; accountName: string; currency: string;
  dailyBudget: number | null; lifetimeBudget: number | null; startTime: string; stopTime: string; updatedTime: string;
  impressions: number | null; reach: number | null; frequency: number | null; clicks: number | null; linkClicks: number | null; spend: number | null; ctr: number | null; cpm: number | null; cpc: number | null;
  leads: number | null; messages: number | null; videoViews: number | null; engagement: number | null; purchases: number | null; conversions?: number | null;
  resultLabel: string; results: number | null; costPerResult: number | null; hasDelivery: boolean; catalogOnly?: boolean;
  conversionBreakdown?: Array<{ name: string; value: number }>;
};

const META_PERIODS: Array<{ value: string; label: string }> = [
  { value: "today", label: "اليوم" }, { value: "yesterday", label: "أمس" }, { value: "last_7d", label: "آخر 7 أيام" },
  { value: "last_14d", label: "آخر 14 يوم" }, { value: "last_30d", label: "آخر 30 يوم" }, { value: "last_90d", label: "آخر 90 يوم" },
  { value: "this_month", label: "هذا الشهر" }, { value: "last_month", label: "الشهر الماضي" }, { value: "this_year", label: "هذه السنة" },
  { value: "maximum", label: "كل المدة" }, { value: "custom", label: "فترة مخصصة…" },
];
const META_STATUS_LABELS: Record<string, string> = {
  BUDGET_EXCEEDED: "تجاوزت الميزانية", NOT_STARTED: "لم تبدأ", COMPLETED: "انتهت", UNKNOWN: "غير معروفة",
  ACTIVE: "نشطة", PAUSED: "متوقفة", CAMPAIGN_PAUSED: "متوقفة", ADSET_PAUSED: "مجموعة متوقفة", ARCHIVED: "مؤرشفة", DELETED: "محذوفة",
  IN_PROCESS: "قيد المعالجة", WITH_ISSUES: "بها مشاكل", PENDING_REVIEW: "قيد المراجعة", DISAPPROVED: "مرفوضة", PREAPPROVED: "معتمدة مسبقًا",
  PENDING_BILLING_INFO: "بانتظار الدفع", RUNNING: "نشطة", EXPIRED: "منتهية", DRAFT: "مسودة", SCHEDULED: "مجدولة",
};
const META_OBJECTIVE_LABELS: Record<string, string> = {
  OUTCOME_LEADS: "عملاء محتملون", LEAD_GENERATION: "عملاء محتملون", MESSAGES: "رسائل", OUTCOME_ENGAGEMENT: "تفاعل", POST_ENGAGEMENT: "تفاعل مع المنشور",
  OUTCOME_TRAFFIC: "زيارات", LINK_CLICKS: "نقرات الرابط", OUTCOME_AWARENESS: "الوعي", REACH: "الوصول", BRAND_AWARENESS: "الوعي بالعلامة",
  VIDEO_VIEWS: "مشاهدات الفيديو", OUTCOME_SALES: "مبيعات", TRAFFIC: "زيارات", ENGAGEMENT: "تفاعل", APP_PROMOTION: "ترويج تطبيق",
  WEB_CONVERSIONS: "تحويلات الموقع", PRODUCT_SALES: "مبيعات المنتجات", RF_REACH: "الوصول والتكرار", APP_INSTALL: "تثبيت تطبيق", CONVERSIONS: "تحويلات", OUTCOME_APP_PROMOTION: "ترويج تطبيق", PAGE_LIKES: "إعجابات الصفحة",
  // Google Ads advertising channel types.
  SEARCH: "بحث", DISPLAY: "شبكة العرض", SHOPPING: "تسوق", VIDEO: "فيديو (يوتيوب)", PERFORMANCE_MAX: "Performance Max", DEMAND_GEN: "Demand Gen",
  MULTI_CHANNEL: "تطبيق (متعدد القنوات)", LOCAL: "محلية", SMART: "ذكية", TRAVEL: "سفر", HOTEL: "فنادق", LOCAL_SERVICES: "خدمات محلية",
};
type MetaSort = "start" | "spend" | "results" | "impressions" | "reach" | "ctr" | "costPerResult" | "updated" | "name";

function metaStatusGroup(status: string) {
  if (status === "ACTIVE" || status === "RUNNING") return "active";
  if (status.includes("PAUSED")) return "paused";
  if (status === "COMPLETED" || status === "EXPIRED") return "archived";
  if (status === "ARCHIVED" || status === "DELETED") return "archived";
  return "other";
}
function metaBudget(campaign: AdCampaign, windsor = false) {
  if (campaign.dailyBudget != null) return `${money(campaign.dailyBudget, campaign.currency)} / يوم`;
  if (campaign.lifetimeBudget != null) return `${money(campaign.lifetimeBudget, campaign.currency)} إجمالي`;
  return windsor ? "—" : "على مستوى المجموعات";
}
function csvCell(value: unknown) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const ADS_CONNECTIONS = {
  tiktok_ads: {
    popupName: "mzj-direct-tiktok-ads", label: "TikTok for Business", connectAction: "tiktok_ads_connect", disconnectAction: "tiktok_ads_disconnect", apiProvider: "tiktok",
    intro: <>حملات تيك توك تُقرأ من تطبيق <b>TikTok for Business</b> مستقل عن تطبيق النشر، وبصلاحية قراءة فقط.</>,
    disconnectNote: "فصل TikTok for Business عن حملات النشر المباشر؟ لن يؤثر على «تقارير الحملات».",
  },
  x_ads: {
    popupName: "mzj-direct-x-ads", label: "X Ads", connectAction: "x_ads_connect", disconnectAction: "x_ads_disconnect", apiProvider: "tiktok",
    intro: <>حملات X تُقرأ مباشرة من <b>X Ads API</b> بصلاحية قراءة فقط: لا إنشاء ولا تعديل ولا إيقاف من هنا.</>,
    disconnectNote: "فصل X Ads عن النشر المباشر؟ سيستمر عرض الحملات عبر Windsor.ai.",
  },
  google_ads: {
    popupName: "mzj-direct-google-ads", label: "Google Ads", connectAction: "google_ads_connect", disconnectAction: "google_ads_disconnect", apiProvider: "youtube",
    intro: <>حملات جوجل تُقرأ من <b>Google Ads API</b> عبر ربط مستقل عن ربط نشر اليوتيوب، وبصلاحية قراءة فقط: لا يتم إنشاء حملات أو تعديلها أو إيقافها من هنا.</>,
    disconnectNote: "فصل Google Ads عن حملات النشر المباشر؟ لن يؤثر على ربط نشر اليوتيوب.",
  },
} as const;

function AdsConnection({ kind, connection, onChanged }: { kind: keyof typeof ADS_CONNECTIONS; connection: any; onChanged: () => void }) {
  const ads = ADS_CONNECTIONS[kind];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin === window.location.origin && event.data?.type === "mzj-direct-social-connection" && event.data?.provider === kind) onChanged();
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onChanged]);
  async function connect() {
    setBusy(true); setError("");
    const popup = window.open("about:blank", ads.popupName, "width=760,height=820");
    try {
      const result = await api<{ authorizationUrl: string }>({ action: ads.connectAction, provider: ads.apiProvider });
      if (popup) popup.location.href = result.authorizationUrl; else window.location.href = result.authorizationUrl;
    } catch (failure: any) { popup?.close(); setError(failure?.message || "تعذر بدء الربط"); } finally { setBusy(false); }
  }
  async function disconnect() {
    if (!window.confirm(ads.disconnectNote)) return;
    setBusy(true); setError("");
    try { await api({ action: ads.disconnectAction, provider: ads.apiProvider }); onChanged(); }
    catch (failure: any) { setError(failure?.message || "تعذر الفصل"); } finally { setBusy(false); }
  }
  if (connection.connected) {
    return (
      <div className="dp-ads-connection">
        <div className="dp-ads-connection-info"><span className="dp-connection-state"><CheckCircle size={16} weight="fill" className="dp-ok" /> {ads.label}</span><span className="dp-account-name" title={connection.accountName}>{connection.accountName}</span><small className="dp-muted">قراءة فقط</small></div>
        <button type="button" className="secondary compact-button" disabled={busy} onClick={() => void connect()}><LinkSimple size={15} /> إعادة الربط</button>
        <button type="button" className="secondary compact-button" disabled={busy} onClick={() => void disconnect()}><LinkBreak size={15} /> فصل</button>
        {error ? <MarketingAlert>{error}</MarketingAlert> : null}
      </div>
    );
  }
  return (
    <div className="dp-ads-connect">
      <p>{ads.intro}</p>
      {!connection.configured ? (
        <div className="dp-config-warning">
          <WarningCircle size={18} />
          <div>
            <b>متغيرات ناقصة في Vercel:</b> {(connection.missing || []).join("، ")}
            {connection.redirectUri ? <small>Redirect URI للتطبيق: <code>{connection.redirectUri}</code></small> : null}
          </div>
        </div>
      ) : null}
      {connection.lastError ? <p className="dp-error-text">{connection.lastError}</p> : null}
      <button type="button" className="primary compact-button" disabled={busy || !connection.configured} onClick={() => void connect()}>
        {busy ? <SpinnerGap className="marketing-spin" size={16} /> : <LinkSimple size={16} />} ربط {ads.label}
      </button>
      {error ? <MarketingAlert>{error}</MarketingAlert> : null}
    </div>
  );
}


type DirectAdGroup = {
  groupId: string; groupName: string; status: string; adCount: number;
  dailyBudget?: number | null; lifetimeBudget?: number | null; startTime?: string; endTime?: string;
};
type DirectAdCreative = {
  adId: string; name: string; groupId: string; groupName: string; status: string;
  creativeId: string; creativeName?: string; kind: string; thumbnailUrl: string;
  mediaUrls: string[]; videoUrl: string; postId?: string; adText?: string; callToAction?: string;
  destinationUrl?: string; createdAt?: string; updatedAt?: string;
  spend: number | null; impressions: number | null; clicks: number | null; reach?: number | null;
  leads: number | null; results: number | null; resultLabel: string; videoViews: number | null;
  interactions: number | null; ctr?: number | null; costPerResult: number | null; catalogOnly?: boolean;
};
type DirectCampaignDetails = {
  ok: true; campaignId: string; accountId: string; currency: string;
  groups: DirectAdGroup[]; ads: DirectAdCreative[]; warnings: string[]; incomplete: boolean;
  crmTracking?: {start:string|null;error?:string;rows:Array<{groupId:string;adId:string;registrations:number;customers:number;sold:number;qualified:number;unqualified:number;quality:number|null}>};
  canBindTracking?: boolean;
  source?: string;
  campaignMetrics?: AdCampaign;
};

const DIRECT_CREATIVE_KINDS: Record<string, string> = {
  video: "فيديو", image: "صورة", carousel: "كاروسيل", unknown: "نوع غير محدد",
};
const DIRECT_DELIVERY_LABELS: Record<string, string> = {
  ...META_STATUS_LABELS,
  ENABLE: "مفعّل", DISABLE: "متوقف",
  AD_STATUS_DELIVERY_OK: "نشط", ADGROUP_STATUS_DELIVERY_OK: "نشطة",
  AD_STATUS_PAUSED: "متوقف", ADGROUP_STATUS_PAUSED: "متوقفة",
};
function DeliveryBadge({ status }: { status: string }) {
  const tone = ["ACTIVE", "ENABLE", "AD_STATUS_DELIVERY_OK", "ADGROUP_STATUS_DELIVERY_OK"].includes(status)
    ? "active" : status === "DISABLE" || status.includes("PAUSED") ? "paused" : metaStatusGroup(status);
  return <span className={`dp-status dp-meta-${tone}`} title={status || undefined}>{DIRECT_DELIVERY_LABELS[status] || status || "غير متاحة"}</span>;
}
function directAdMoney(value: number | null | undefined, currency: string) {
  return value === null || value === undefined ? "—" : money(value, currency);
}
function CreativeThumbnail({ ad }: { ad: DirectAdCreative }) {
  const sources = [...new Set([ad.thumbnailUrl, ...(ad.mediaUrls || [])].filter(Boolean))];
  const [failed, setFailed] = useState<string[]>([]);
  const source = sources.find((url) => !failed.includes(url));
  return (
    <span className="dp-drill-thumb">
      {source ? <img src={source} loading="lazy" alt="" onError={() => setFailed((previous) => [...previous, source])} /> : (
        <span className="dp-thumb-empty">{ad.kind === "video" ? <VideoCamera size={24} /> : <ImageSquare size={24} />}<small>{ad.videoUrl ? "معاينة الفيديو" : "لا توجد معاينة"}</small></span>
      )}
      {ad.videoUrl ? <span className="dp-thumb-play"><PlayCircle size={24} weight="fill" /></span> : null}
    </span>
  );
}
function CreativeImage({ url, index }: { url: string; index: number }) {
  const [failed, setFailed] = useState(false);
  return failed ? <div className="dp-media-unavailable"><ImageSquare size={22} /> الصورة غير متاحة</div> : (
    <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`فتح صورة الكرييتيف ${index + 1}`}>
      <img src={url} loading="lazy" alt={`صورة الكرييتيف ${index + 1}`} onError={() => setFailed(true)} />
    </a>
  );
}
function CreativeVideo({ ad }: { ad: DirectAdCreative }) {
  const [failed, setFailed] = useState(false);
  return failed ? <p className="dp-media-unavailable"><VideoCamera size={22} /> تعذر تشغيل المعاينة من المنصة.</p> : (
    <video src={ad.videoUrl} controls playsInline preload="none" poster={ad.thumbnailUrl || undefined} onError={() => setFailed(true)} />
  );
}
function CreativeDetails({ ad, currency, selected }: { ad: DirectAdCreative; currency: string; selected?: DirectAdGroup }) {
  const mediaImages = [...new Set((ad.mediaUrls || []).filter(Boolean))];
  const uniqueImages = mediaImages.length ? mediaImages : ad.thumbnailUrl ? [ad.thumbnailUrl] : [];
  const stats = [
    ["المصروف", directAdMoney(ad.spend, currency)],
    [ad.resultLabel || "النتائج", number(ad.results)],
    ["تكلفة النتيجة", directAdMoney(ad.costPerResult, currency)],
    ["مرات الظهور", number(ad.impressions)], ["الوصول", number(ad.reach)], ["النقرات", number(ad.clicks)],
    ["العملاء المحتملون", number(ad.leads)], ["مشاهدات الفيديو", number(ad.videoViews)], ["التفاعل", number(ad.interactions)],
    ...(ad.ctr != null ? [["CTR", `${number(ad.ctr)}%`]] : []),
  ];
  return (
    <div className="dp-drill-ad-details">
      <div className="dp-drill-stats">
        {stats.map(([label, value], index) => <div key={`${index}:${label}`}><small>{label}</small><b dir="ltr">{value}</b></div>)}
      </div>
      <div className="dp-creative-content">
        <div className="dp-creative-preview">
          <h5>معاينة المحتوى</h5>
          <div className="dp-drill-media">
            {ad.videoUrl ? <CreativeVideo key={ad.videoUrl} ad={ad} /> : null}
            {uniqueImages.map((url, index) => <CreativeImage key={url} url={url} index={index} />)}
            {!uniqueImages.length && !ad.videoUrl ? <div className="dp-media-unavailable"><ImageSquare size={28} /> لم توفر المنصة رابط معاينة لهذا الإعلان.</div> : null}
          </div>
        </div>
        <div className="dp-creative-information">
          <h5>بيانات الإعلان</h5>
          <dl className="dp-drill-meta">
            <div className="dp-drill-meta-full"><dt>اسم الإعلان</dt><dd dir="auto">{ad.name}</dd></div>
            <div><dt>معرف الإعلان</dt><dd dir="ltr">{ad.adId}</dd></div>
            <div><dt>اسم المجموعة</dt><dd dir="auto">{ad.groupName || selected?.groupName || "—"}</dd></div>
            <div><dt>معرف المجموعة</dt><dd dir="ltr">{ad.groupId || "—"}</dd></div>
            <div><dt>معرف الكرييتيف</dt><dd dir="ltr">{ad.creativeId || "—"}</dd></div>
            {ad.creativeName ? <div className="dp-drill-meta-full"><dt>اسم الكرييتيف</dt><dd dir="auto">{ad.creativeName}</dd></div> : null}
            {ad.postId ? <div><dt>معرف المنشور</dt><dd dir="ltr">{ad.postId}</dd></div> : null}
            <div><dt>تاريخ الإنشاء</dt><dd dir="auto">{ad.createdAt || "—"}</dd></div>
            <div><dt>آخر تعديل</dt><dd dir="auto">{ad.updatedAt || "—"}</dd></div>
            {ad.callToAction ? <div><dt>زر الإجراء</dt><dd dir="auto">{ad.callToAction}</dd></div> : null}
            {ad.adText ? <div className="dp-drill-meta-full"><dt>النص الإعلاني</dt><dd dir="auto">{ad.adText}</dd></div> : null}
            {ad.destinationUrl ? <div className="dp-drill-meta-full"><dt>رابط الإعلان</dt><dd><a href={ad.destinationUrl} target="_blank" rel="noopener noreferrer">فتح الرابط الأصلي</a></dd></div> : null}
          </dl>
        </div>
      </div>
    </div>
  );
}
function DirectCampaignHierarchy({ provider, campaign, period, since, until, onBack }: {
  provider: Provider; campaign: AdCampaign; period: string; since: string; until: string; onBack: () => void;
}) {
  const [details, setDetails] = useState<DirectCampaignDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedGroup, setSelectedGroup] = useState("");
  const [expandedAd, setExpandedAd] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    setDetails(null);
    const request: Record<string, unknown> = {
      action: "ads_details", provider, adAccountId: campaign.accountId, campaignId: campaign.id, campaignName:campaign.name, objective:campaign.objective, forceRefresh:reloadKey>0,
    };
    if (period === "custom") { request.since = since; request.until = until; }
    else request.datePreset = period;
    void api<DirectCampaignDetails>(request).then((payload) => {
      if (!current) return;
      setDetails(payload);
      setSelectedGroup("");
      setExpandedAd(null);
    }).catch((failure: any) => { if (current) setError(failure?.message || "تعذر قراءة تفاصيل الإعلانات");
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [provider, campaign.accountId, campaign.id, period, since, until, reloadKey]);

  const groups = details?.groups || [];
  const ads = details?.ads || [];
  const visibleAds = ads; // Verified identities remain visible regardless of period delivery.
  const groupCounts = useMemo(() => creativeCountsByGroup(visibleAds), [visibleAds]);
  const groupAds = selectedGroup ? visibleAds.filter((ad) => ad.groupId === selectedGroup) : visibleAds;
  const selected = groups.find((group) => group.groupId === selectedGroup);
  const selectedAd=ads.find(ad=>ad.adId===expandedAd);
  const crmRow=details?.crmTracking?.rows.find(r=>r.adId===(selectedAd?.adId||'')&&r.groupId===(selectedAd?.groupId||selectedGroup||''));
  const scopeLabel=selectedAd?selectedAd.name:selected?selected.groupName:campaign.name;
  const scopeAds=selectedGroup?ads.filter(ad=>ad.groupId===selectedGroup):ads;
  const aggregate=(key:keyof DirectAdCreative):number|null=>scopeAds.length&&!details?.incomplete&&scopeAds.every(ad=>typeof ad[key]==='number')?scopeAds.reduce((sum,ad)=>sum+Number(ad[key]),0):null;
  const metric=(key:keyof DirectAdCreative):number|null=>selectedAd?typeof selectedAd[key]==='number'?Number(selectedAd[key]):null:selectedGroup?aggregate(key):typeof ((details?.campaignMetrics||campaign) as any)[key]==='number'?Number(((details?.campaignMetrics||campaign) as any)[key]):null;
  const displayMetric=(v:number|null)=>v===null?'—':number(v);
  const currency=details?.currency||campaign.currency;
  const nonLeadObjective=/ENGAGEMENT|AWARENESS|VIDEO_VIEWS|REACH|APP_INSTALL|APP_PROMOTION/i.test(campaign.objective||'');
  const [bindError,setBindError]=useState('');
  const [binding,setBinding]=useState(false);
  async function bindForm(ad:DirectAdCreative){
    const input=window.prompt('ألصق رابط فورم MZJ الخاص بهذا الإعلان أو معرف mzj_ref');if(!input)return;
    let ref=input.trim();try{ref=new URL(ref).searchParams.get('mzj_ref')||'';}catch{/* UUID input */}
    if(!ref)return;setBinding(true);setBindError('');try{await api({action:'tracking_bind',provider,adAccountId:campaign.accountId,campaignId:campaign.id,groupId:ad.groupId,adId:ad.adId,ref});setReloadKey(k=>k+1);}catch(e:any){setBindError(e?.message||'تعذر ربط الفورم');}finally{setBinding(false);}
  }
  const periodLabel = period === "custom" ? `${since} — ${until}` : provider === "snapchat" && details?.source === "windsor" && period === "maximum" ? "آخر 365 يومًا" : META_PERIODS.find((item) => item.value === period)?.label || period;
  return (
    <div className="dp-drilldown" dir="rtl">
      <div className="dp-drill-head">
        <div className="dp-drill-heading">
          <button type="button" className="dp-back-button" onClick={onBack}><ArrowRight size={16} /> الحملات</button>
          <h4 dir="auto">{campaign.name}</h4>
          <div className="dp-drill-context"><span title={campaign.accountName} className="dp-account-name">{campaign.accountName}</span><span>{periodLabel}</span><span>قراءة فقط</span>{details?.source === "windsor" ? <span>Windsor.ai</span> : null}</div>
        </div>
        <button type="button" className="secondary compact-button" disabled={loading} onClick={() => setReloadKey((key) => key + 1)}>
          {loading ? <SpinnerGap size={16} className="marketing-spin" /> : <ArrowClockwise size={16} />} تحديث التفاصيل
        </button>
      </div>
      <div className="dp-drill-section-title"><h5>نتائج {selectedAd?'الإعلان':selected?'المجموعة الإعلانية':'الحملة'} المحددة</h5><small dir="auto">{scopeLabel}</small></div>
      <div className="dp-kpis">
        <div><small>الصرف</small><b>{directAdMoney(metric('spend'),currency)}</b></div>
        <div><small>الظهور</small><b>{displayMetric(metric('impressions'))}</b></div>
        <div><small>الوصول</small><b>{selectedGroup&&!selectedAd?'—':displayMetric(metric('reach'))}</b></div>
        <div><small>النقرات</small><b>{displayMetric(metric('clicks'))}</b></div>
        <div><small>ليدات المنصة</small><b>{displayMetric(metric('leads'))}</b></div>
        <div><small>النتائج</small><b>{displayMetric(metric('results'))}</b></div>
        <div><small>مشاهدات الفيديو</small><b>{displayMetric(metric('videoViews'))}</b></div>
        <div><small>نوع الحملة / الهدف</small><b style={{fontSize:'14px'}}>{META_OBJECTIVE_LABELS[campaign.objective]||campaign.objective||'غير محدد'}</b></div>
      </div>
      {selectedGroup&&!selectedAd?<p className="dp-muted">مجموع المؤشرات القابلة للجمع من الإعلانات المتاحة في المجموعة، ولا يتم جمع الوصول الفريد. البيانات الناقصة تعرض —.</p>:null}
      {details?.crmTracking?.error?<p className="dp-error-text">{details.crmTracking.error}</p>:null}
      {details?.crmTracking?.start?<div className="dp-forward-crm"><h5>نتائج CRM — التتبع الجديد فقط</h5><p className="dp-muted">من {new Date(details.crmTracking.start).toLocaleString('ar-SA-u-ca-gregory',{timeZone:'Asia/Riyadh'})}، حسب الفترة المعروضة. المبيعات تُحسب من حالة الطلب المرتبط فقط؛ لا تشمل مبيعات أو عملاء تاريخيين.</p>{nonLeadObjective&&!crmRow?.registrations?<p className="dp-muted">حملة تفاعل / انتشار؛ لا يشترط وجود ليدات.</p>:<div className="dp-kpis">{[['التسجيلات المرتبطة',crmRow?.registrations||0],['عملاء CRM الفريدون',crmRow?.customers||0],['مؤهل',crmRow?.qualified||0],['غير مؤهل',crmRow?.unqualified||0],['عملاء بطلب تم البيع',crmRow?.sold||0],['نسبة الجودة',crmRow?.quality==null?'—':`${crmRow.quality.toFixed(1)}%`]].map(([label,value])=><div key={String(label)}><small>{label}</small><b>{typeof value==='number'?number(value):value}</b></div>)}</div>}</div>:details&&!details.crmTracking?.error?<p className="dp-muted">التتبع الجديد لم يتم تفعيله بعد.</p>:null}
      {bindError?<p className="dp-error-text">{bindError}</p>:null}
      {loading ? <div className="dp-drill-pending" role="status"><SpinnerGap size={18} className="marketing-spin" /> جاري قراءة المجموعات والإعلانات والكرييتيفات من المنصة…</div> : null}
      {error ? <div className="dp-drill-error" role="alert"><span>{error}</span><button type="button" className="secondary compact-button" onClick={() => setReloadKey((key) => key + 1)}>إعادة المحاولة</button></div> : null}
      {details ? (
        <>
          <div className="dp-drill-counts">
            <div><small>المجموعات الإعلانية</small><b>{number(groups.length)}</b></div>
            <div><small>الإعلانات المعروضة</small><b>{number(visibleAds.length)}</b></div>
            <div><small>عملة المصروفات</small><b dir="ltr">{details.currency || campaign.currency || "—"}</b></div>
          </div>
          {details.warnings.length ? <details className="dp-drill-warnings"><summary><WarningCircle size={16} /> ملاحظات البيانات والمعاينات ({details.warnings.length})</summary>{details.warnings.map((warning, index) => <p key={`${index}:${warning}`}>{warning}</p>)}</details> : null}
          <div className="dp-drill-section-title"><h5>المجموعات الإعلانية</h5><small>{number(groups.length)} مجموعة</small></div>
          {groups.length ? (
            <div className="dp-drill-groups" aria-label="مجموعات الحملة">
              <button type="button" className={`dp-drill-group ${selectedGroup === "" ? "active" : ""}`} aria-pressed={selectedGroup === ""} onClick={() => { setSelectedGroup(""); setExpandedAd(null); }}><b>كل المجموعات</b><small>عرض كل الإعلانات المتاحة</small><span>{number(visibleAds.length)} إعلان</span></button>
              {groups.map((group) => (
                <button key={group.groupId} type="button" className={`dp-drill-group ${selectedGroup === group.groupId ? "active" : ""}`}
                  aria-pressed={selectedGroup === group.groupId} onClick={() => { setSelectedGroup(group.groupId); setExpandedAd(null); }}>
                  <b dir="auto" title={group.groupName}>{group.groupName}</b><DeliveryBadge status={group.status} />
                  <span className="dp-group-count">{number(groupCounts.get(group.groupId) || 0)} إعلان</span>
                </button>
              ))}
            </div>
          ) : <p className="dp-muted">لم ترجع المنصة مجموعات إعلانية متاحة لهذه الحملة.</p>}
          {selected ? (
            <div className="dp-drill-group-info">
              <strong dir="auto">{selected.groupName}</strong>
              <small dir="ltr">Ad Group / Ad Set ID: {selected.groupId}</small>
              {selected.dailyBudget != null ? <small>الميزانية اليومية: {directAdMoney(selected.dailyBudget, details.currency)}</small> : null}
              {selected.lifetimeBudget != null ? <small>الميزانية الإجمالية: {directAdMoney(selected.lifetimeBudget, details.currency)}</small> : null}
              {selected.startTime ? <small>البداية: {marketingDate(selected.startTime)}</small> : null}
              {selected.endTime ? <small>النهاية: {marketingDate(selected.endTime)}</small> : null}
            </div>
          ) : null}
          <div className="dp-drill-section-title"><h5>الإعلانات والكرييتيفات</h5><small>{number(groupAds.length)} إعلان</small></div>
          {groupAds.length ? (
            <div className="dp-drill-ad-list">
              {groupAds.map((ad) => {
                const expanded = expandedAd === ad.adId;
                return (
                  <article key={ad.adId} className={`dp-drill-ad ${expanded ? "open" : ""}`}>
                    <button type="button" className="dp-drill-ad-main" aria-expanded={expanded}
                      onClick={() => setExpandedAd(expanded ? null : ad.adId)}>
                      <CreativeThumbnail ad={ad} />
                      <span className="dp-drill-ad-title">
                        <b dir="auto" title={ad.name}>{ad.name}</b>
                        <span className="dp-ad-labels"><small>{DIRECT_CREATIVE_KINDS[ad.kind] || ad.kind}</small><DeliveryBadge status={ad.status} /></span>
                        <small className="dp-ad-id" dir="ltr">Ad ID: {ad.adId}</small>
                      </span>
                      <span className="dp-drill-ad-mini">
                        <span>المصروف <b dir="ltr">{directAdMoney(ad.spend, details.currency)}</b></span>
                        <span>النتائج <b dir="ltr">{number(ad.results)}</b></span>
                        <span>النقرات <b dir="ltr">{number(ad.clicks)}</b></span>
                      </span>
                      <span className="dp-drill-toggle">{expanded ? "إغلاق التفاصيل" : "فتح التفاصيل"}<CaretDown size={14} className={expanded ? "is-open" : ""} /></span>
                    </button>
                    {expanded ? <><CreativeDetails ad={ad} currency={details.currency || campaign.currency} selected={selected} />{details.canBindTracking?<button type="button" className="secondary compact-button dp-bind-form" disabled={binding} onClick={()=>void bindForm(ad)}><LinkSimple size={16}/> ربط رابط فورم MZJ بهذا الإعلان</button>:null}</> : null}
                  </article>
                );
              })}
            </div>
          ) : <div className="dp-empty">{`لا توجد إعلانات متاحة${details.incomplete ? " ضمن البيانات التي أرجعتها المنصة" : ""}.`}</div>}
        </>
      ) : null}
    </div>
  );
}

function CampaignsPanel({ provider }: { provider: "meta" | "tiktok" | "youtube" | "snapchat" }) {
  const windsor = provider === "snapchat";
  const [data, setData] = useState<any>(null);
  const [account, setAccount] = useState("all");
  const [period, setPeriod] = useState("last_30d");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [objectiveFilter, setObjectiveFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<MetaSort>("start");
  const [appliedPeriod, setAppliedPeriod] = useState({ period: "last_30d", since: "", until: "" });
  const [expandedCampaign, setExpandedCampaign] = useState<{ accountId: string; id: string } | null>(null);

  const { user } = useAuth();
  const canExclude = hasPermission(user, "marketing.campaign.edit") || hasPermission(user, "platform.superadmin");
  const [marked, setMarked] = useState<string[]>([]);
  const [excluding, setExcluding] = useState(false);

  const load = useCallback(async (next: { account: string; period: string; since: string; until: string; forceRefresh?: boolean }) => {
    if (next.period === "custom" && (!next.since || !next.until)) { setError("اختر تاريخ البداية والنهاية ثم اضغط تطبيق"); return; }
    setLoading(true); setError("");
    setExpandedCampaign(null);
    try {
      const body: Record<string, unknown> = { action: "ads", provider, adAccountId: next.account, forceRefresh:next.forceRefresh===true };
      if (next.period === "custom") { body.since = next.since; body.until = next.until; } else body.datePreset = next.period;
      const payload = await api<any>(body);
      setData(payload);
      if (windsor) setAccount(payload.selectedAccountId || "all");
      setAppliedPeriod({ period: next.period, since: next.since, until: next.until });
    } catch (failure: any) { setError(failure?.message || "تعذر تحميل الحملات"); } finally { setLoading(false); }
  }, [provider, windsor]);
  useEffect(() => { void load({ account: "all", period: "last_30d", since: "", until: "" }); }, [load]);

  const campaigns: AdCampaign[] = data?.campaigns || [];
  const objectives = useMemo(() => [...new Set(campaigns.map((campaign) => campaign.objective).filter(Boolean))].sort(), [campaigns]);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = campaigns.filter((campaign) => (statusFilter === "all" || metaStatusGroup(campaign.status) === statusFilter)
      && (objectiveFilter === "all" || campaign.objective === objectiveFilter)
      && (!query || campaign.name.toLowerCase().includes(query) || campaign.accountName.toLowerCase().includes(query)));
    const value = (campaign: AdCampaign): number | string => {
      if (sort === "name") return campaign.name;
      if (sort === "start") return campaign.startTime || "";
      if (sort === "updated") return campaign.updatedTime;
      if (sort === "costPerResult") return campaign.costPerResult ?? Number.POSITIVE_INFINITY;
      return Number(campaign[sort] || 0);
    };
    return [...list].sort((a, b) => {
      const left = value(a); const right = value(b);
      if (typeof left === "string" || typeof right === "string") return sort === "name" ? String(left).localeCompare(String(right)) : String(right).localeCompare(String(left));
      return sort === "costPerResult" ? left - right : right - left;
    });
  }, [campaigns, statusFilter, objectiveFilter, search, sort]);

  // Summary of what is on screen, grouped by currency because SAR and USD cannot be added.
  const summary = useMemo(() => {
    const map = new Map<string, any>();
    for (const campaign of filtered) {
      const row = map.get(campaign.currency) || { currency: campaign.currency, campaigns: 0, active: 0, spend: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, leads: 0, messages: 0, conversions: 0, videoViews: 0, results: 0 };
      row.campaigns += 1; if (campaign.status === "ACTIVE") row.active += 1;
      for (const key of ["spend", "impressions", "reach", "clicks", "linkClicks", "leads", "messages", "conversions", "videoViews", "results"]) {
        const value = (campaign as any)[key];
        row[key] = (row[key] == null || value == null && (windsor || campaign.catalogOnly)) ? null : Number(row[key]) + Number(value || 0);
      }
      map.set(campaign.currency, row);
    }
    return [...map.values()].sort((a, b) => Number(b.spend || 0) - Number(a.spend || 0));
  }, [filtered, windsor]);

  const exportCsv = () => {
    const header = ["الحملة", "الحساب", "الحالة", "الهدف", "الميزانية", "البداية", "النهاية", "الظهور", "الوصول", "التكرار", "النقرات", "نقرات الرابط", "CTR %", "CPM", "النتيجة", "عدد النتائج", "تكلفة النتيجة", "عملاء محتملون", "محادثات", "الصرف", "العملة"];
    const rows = filtered.map((campaign) => [
      campaign.name, campaign.accountName, META_STATUS_LABELS[campaign.status] || campaign.status, META_OBJECTIVE_LABELS[campaign.objective] || campaign.objective,
      metaBudget(campaign,windsor), campaign.startTime.slice(0, 10), campaign.stopTime.slice(0, 10), campaign.impressions, campaign.reach, campaign.frequency?.toFixed(2) ?? "",
      campaign.clicks, campaign.linkClicks, campaign.ctr?.toFixed(2) ?? "", campaign.cpm?.toFixed(2) ?? "", campaign.resultLabel, campaign.results,
      campaign.costPerResult == null ? "" : campaign.costPerResult.toFixed(2), campaign.leads, campaign.messages, campaign.spend?.toFixed(2) ?? "", campaign.currency,
    ]);
    const csv = "﻿" + [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.download = `${provider}-campaigns-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  };

  // Remember counts from the "all accounts" load so the account list stays split after switching.
  const [knownCounts, setKnownCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    const next: Record<string, number> = {};
    for (const item of data?.accounts || []) if (typeof item.campaignCount === "number") next[item.id] = item.campaignCount;
    if (Object.keys(next).length) setKnownCounts((previous) => ({ ...previous, ...next }));
  }, [data]);
  const allAccounts: any[] = data?.accounts || [];
  const usedAccounts = allAccounts.filter((item) => (knownCounts[item.id] || 0) > 0);
  const otherAccounts = allAccounts.filter((item) => !((knownCounts[item.id] || 0) > 0));
  const accountOption = (item: any) => (
    <option key={item.id} value={item.id}>
      {item.name} · {item.accountId}{item.currency ? ` · ${item.currency}` : ""}{typeof knownCounts[item.id] === "number" ? ` · ${knownCounts[item.id]} حملة` : ""}{item.active || !item.statusLabel ? "" : ` · ${item.statusLabel}`}
    </option>
  );
  const current = { account, period, since, until };
  const selectedCampaign = filtered.find((campaign) => campaign.accountId === expandedCampaign?.accountId && campaign.id === expandedCampaign?.id);
  const detailRef = useRef<HTMLDivElement>(null);
  const campaignButtons = useRef(new Map<string, HTMLButtonElement>());
  const returnToCampaign = useRef<string | null>(null);
  useEffect(() => {
    if (selectedCampaign) {
      detailRef.current?.focus({ preventScroll: true });
      detailRef.current?.scrollIntoView({ block: "start" });
    } else if (returnToCampaign.current) {
      campaignButtons.current.get(returnToCampaign.current)?.focus();
      returnToCampaign.current = null;
    } else if (expandedCampaign) {
      setExpandedCampaign(null);
    }
  }, [selectedCampaign, expandedCampaign]);
  const closeCampaign = () => {
    if (selectedCampaign) returnToCampaign.current = `${selectedCampaign.accountId}:${selectedCampaign.id}`;
    setExpandedCampaign(null);
  };
  const adsConnection = provider === "tiktok" || provider === "youtube" ? data?.connection : null;
  const adsConnectionKind = provider === "youtube" ? "google_ads" : "tiktok_ads";
  const reloadAll = () => void load({ account: "all", period, since, until });
  const resetFilters = () => { setStatusFilter("all"); setObjectiveFilter("all"); setSearch(""); setSort("start"); };
  const rowKey = (campaign: AdCampaign) => `${campaign.accountId}:${campaign.id}`;
  const markedRows = filtered.filter((campaign) => marked.includes(rowKey(campaign)));
  const exclusionOf = (campaign: AdCampaign) => ({ provider, accountId: campaign.accountId, campaignId: campaign.id, campaignName: campaign.name, accountName: campaign.accountName });
  async function setExcluded(items: ExclusionInput[], excluded: boolean) {
    setExcluding(true); setError("");
    try {
      await saveCampaignExclusions(items, excluded);
      setMarked([]);
      const hidAccount = excluded && items.some((item) => !item.campaignId);
      if (hidAccount) setAccount("all");
      await load({ account: hidAccount ? "all" : account, ...appliedPeriod });
    } catch (failure: any) { setError(failure?.message || "تعذر حفظ الاستبعاد"); } finally { setExcluding(false); }
  }
  function excludeAccount() {
    const item = allAccounts.find((entry) => entry.id === account);
    if (!item || !window.confirm(`استبعاد الحساب الإعلاني «${item.name}» بكل حملاته، الحالية والجديدة؟ يمكنك استرجاعه لاحقًا.`)) return;
    void setExcluded([{ provider, accountId: item.id, campaignId: "", campaignName: "", accountName: item.name }], true);
  }
  return (
    <section className="dp-card dp-campaigns">
      <div className="dp-card-head">
        <h3><Megaphone size={18} /> الحملات الإعلانية <small className="dp-readonly">قراءة فقط</small></h3>
        <div className="dp-inline-controls">
          <button type="button" className="secondary compact-button" onClick={exportCsv} disabled={!filtered.length}>تصدير CSV</button>
          <button type="button" className="secondary compact-button" onClick={() => void load({...current,forceRefresh:true})} disabled={loading}>{loading ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} تحديث</button>
        </div>
      </div>

      {data?.autoSync ? <p className="dp-muted">{data.autoSync.source === "cache" ? "بيانات الحملات المحفوظة" : "بيانات الحملات"}{data.autoSync.overviewAt ? ` · آخر قراءة: ${new Date(data.autoSync.overviewAt).toLocaleString("ar-SA",{timeZone:"Asia/Riyadh",calendar:"gregory"})}` : ""}{data.autoSync.catalogAt ? ` · آخر مزامنة مكتملة للمعرفات: ${new Date(data.autoSync.catalogAt).toLocaleString("ar-SA",{timeZone:"Asia/Riyadh",calendar:"gregory"})}` : ""}{data.autoSync.status === "partial" ? " · المزامنة جزئية" : data.autoSync.status === "running" ? " · جارٍ التحديث" : ""}</p> : null}
      {windsor ? <p className="dp-muted">{data?.source === "windsor" ? "حملات Snapchat عبر Windsor.ai — قراءة فقط. الليدات هي تسجيلات النموذج الأصلي في سناب؛ نتائج CRM منفصلة في تفاصيل الحملة." : "قراءة حملات Snapchat عبر Windsor.ai"}</p> : null}
      {adsConnection ? <AdsConnection kind={adsConnectionKind} connection={adsConnection} onChanged={reloadAll} /> : null}
      {adsConnection && !adsConnection.connected ? null : (
      <div className="dp-filters">
        <label className="dp-filter dp-filter-wide"><span>الحساب الإعلاني</span>
          <select value={account} disabled={loading} onChange={(event) => { setAccount(event.target.value); void load({ ...current, account: event.target.value }); }}>
            <option value="all">كل الحسابات ({usedAccounts.length ? `${usedAccounts.length} فيها حملات` : data?.accounts?.length || 0})</option>
            {usedAccounts.length ? <optgroup label="حسابات فيها حملات">{usedAccounts.map(accountOption)}</optgroup> : null}
            {otherAccounts.length ? <optgroup label={usedAccounts.length ? "حسابات بدون حملات / مشتركة" : "الحسابات"}>{otherAccounts.map(accountOption)}</optgroup> : null}
          </select>
        </label>
        <label className="dp-filter"><span>الفترة</span>
          <select value={period} disabled={loading} onChange={(event) => { setPeriod(event.target.value); if (event.target.value !== "custom") void load({ ...current, period: event.target.value }); }}>
            {META_PERIODS.map((item) => <option key={item.value} value={item.value}>{windsor && item.value === "maximum" ? "آخر 365 يومًا" : item.label}</option>)}
          </select>
        </label>
        {period === "custom" ? (
          <>
            <label className="dp-filter"><span>من</span><input type="date" value={since} max={until || undefined} onChange={(event) => setSince(event.target.value)} /></label>
            <label className="dp-filter"><span>إلى</span><input type="date" value={until} min={since || undefined} onChange={(event) => setUntil(event.target.value)} /></label>
            <button type="button" className="compact-button dp-filter-apply" disabled={loading || !since || !until} onClick={() => void load(current)}>تطبيق</button>
          </>
        ) : null}
        <label className="dp-filter"><span>الحالة</span>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="all">الكل</option><option value="active">نشطة</option><option value="paused">متوقفة</option><option value="archived">مؤرشفة</option><option value="other">أخرى (مراجعة/مشاكل)</option>
          </select>
        </label>
        <label className="dp-filter"><span>الهدف</span>
          <select value={objectiveFilter} onChange={(event) => setObjectiveFilter(event.target.value)}>
            <option value="all">كل الأهداف</option>
            {objectives.map((objective) => <option key={objective} value={objective}>{META_OBJECTIVE_LABELS[objective] || objective}</option>)}
          </select>
        </label>
        <label className="dp-filter"><span>الترتيب</span>
          <select value={sort} onChange={(event) => setSort(event.target.value as MetaSort)}>
            <option value="start">الأحدث</option><option value="spend">الأعلى صرفًا</option><option value="results">الأكثر نتائج</option><option value="costPerResult">الأقل تكلفة للنتيجة</option>
            <option value="impressions">الأكثر ظهورًا</option><option value="reach">الأكثر وصولًا</option><option value="ctr">أعلى CTR</option>
            <option value="updated">آخر تعديل</option><option value="name">الاسم</option>
          </select>
        </label>
        <label className="dp-filter dp-filter-wide"><span>بحث</span><input type="search" value={search} placeholder="اسم الحملة أو الحساب" onChange={(event) => setSearch(event.target.value)} /></label>
        <button type="button" className="secondary compact-button" onClick={resetFilters}>مسح الفلاتر</button>
      </div>
      )}
      <ExcludedCampaigns items={data?.excluded || []} busy={excluding || loading} canEdit={canExclude} onRestore={(item) => void setExcluded([item], false)} />

      {error ? <MarketingAlert>{error}</MarketingAlert> : null}
      {data?.warnings?.length ? <p className="dp-muted">{[...new Set<string>(data.warnings)].join("؛ ")}</p> : null}
      {data?.accountErrors?.length ? <p className="dp-muted">تعذر قراءة: {data.accountErrors.map((item: any) => `${item.accountName} (${item.error})`).join("، ")}</p> : null}
      {loading && !data ? <p className="dp-muted">جاري تحميل الحملات من كل الحسابات…</p> : null}

      {!selectedCampaign && summary.map((row) => (
        <div key={row.currency} className="dp-kpis">
          <div><small>الحملات المعروضة{summary.length > 1 ? ` (${row.currency})` : ""}</small><b>{number(row.campaigns)}</b></div>
          <div><small>النشطة</small><b>{filtered.some(c => c.currency === row.currency && c.status === "UNKNOWN") ? "—" : number(row.active)}</b></div>
          <div><small>الصرف</small><b>{money(row.spend, row.currency)}</b></div>
          <div><small>الظهور</small><b>{number(row.impressions)}</b></div>
          {provider === "youtube" ? null : <div><small>الوصول (مجموع الحملات)</small><b>{number(row.reach)}</b></div>}
          {provider === "meta" ? (
            <>
              <div><small>نقرات الرابط</small><b>{number(row.linkClicks)}</b></div>
              <div><small>عملاء محتملون</small><b>{number(row.leads)}</b></div>
              <div><small>محادثات</small><b>{number(row.messages)}</b></div>
            </>
          ) : (
            <>
              <div><small>النقرات</small><b>{number(row.clicks)}</b></div>
              <div><small>{provider === "youtube" ? "التحويلات" : windsor ? "العملاء المحتملون" : "النتائج"}</small><b>{number(row.results)}</b></div>
              <div><small>مشاهدات الفيديو</small><b>{number(row.videoViews)}</b></div>
            </>
          )}
        </div>
      ))}

      {data && !filtered.length && !(adsConnection && !adsConnection.connected) ? <p className="dp-muted">{campaigns.length ? "لا توجد حملات تطابق الفلاتر." : "لا توجد حملات في الحسابات المختارة."}</p> : null}
      {selectedCampaign ? (
        <div className="dp-campaign-detail" ref={detailRef} tabIndex={-1}>
          <DirectCampaignHierarchy key={`${provider}:${selectedCampaign.accountId}:${selectedCampaign.id}`} provider={provider} campaign={selectedCampaign}
            period={appliedPeriod.period} since={appliedPeriod.since} until={appliedPeriod.until} onBack={closeCampaign} />
        </div>
      ) : filtered.length ? (
        <>
          <p className="dp-table-caption">يعرض {number(filtered.length)} من {number(campaigns.length)} حملة</p>
          {canExclude ? (
            <div className="cx-bar">
              <button type="button" className="secondary compact-button" onClick={() => setMarked(markedRows.length === filtered.length ? [] : filtered.map(rowKey))}>{markedRows.length === filtered.length ? "إلغاء التحديد" : "تحديد كل المعروض"}</button>
              <button type="button" className="secondary compact-button" disabled={excluding || loading || !markedRows.length} onClick={() => void setExcluded(markedRows.map(exclusionOf), true)}>استبعاد المحدد{markedRows.length ? ` (${markedRows.length})` : ""}</button>
              {account !== "all" && account ? <button type="button" className="secondary compact-button" disabled={excluding || loading} onClick={excludeAccount}>استبعاد الحساب الإعلاني</button> : null}
            </div>
          ) : null}
          <div className="dp-table-wrap dp-campaign-table-wrap" tabIndex={0} aria-label="جدول الحملات الإعلانية"><table className="dp-table dp-campaign-table">
            <colgroup><col className="dp-col-campaign" /><col className="dp-col-status" /><col className="dp-col-goal" /><col className="dp-col-budget" /><col className="dp-col-duration" /><col span={5} className="dp-col-metric" /><col span={4} className="dp-col-money" /></colgroup>
            <thead><tr>
              <th>الحملة</th><th>الحالة</th><th>الهدف</th><th>الميزانية</th><th>المدة</th><th>الظهور</th><th>الوصول</th><th>التكرار</th>
              <th>النقرات</th><th>CTR</th><th>CPM</th><th>النتائج</th><th>تكلفة النتيجة</th><th>الصرف</th>
            </tr></thead>
            <tbody>{filtered.map((campaign) => (
              <tr key={`${campaign.accountId}:${campaign.id}`}>
                <td className="dp-campaign-name-cell">
                  {canExclude ? <input type="checkbox" className="cx-row-check" aria-label={`تحديد ${campaign.name} للاستبعاد`} checked={marked.includes(rowKey(campaign))} onChange={() => setMarked((old) => old.includes(rowKey(campaign)) ? old.filter((key) => key !== rowKey(campaign)) : [...old, rowKey(campaign)])} /> : null}
                  <button type="button" className="dp-campaign-open"
                    ref={(element) => { const key = `${campaign.accountId}:${campaign.id}`; if (element) campaignButtons.current.set(key, element); else campaignButtons.current.delete(key); }}
                    onClick={() => setExpandedCampaign({ accountId: campaign.accountId, id: campaign.id })}>
                    <b dir="auto" title={campaign.name}>{campaign.name}</b><small className="dp-account-name" title={campaign.accountName}>{campaign.accountName}</small>
                    <span>{campaign.catalogOnly ? "محفوظة · لا تتوفر نتائج للفترة" : "المجموعات والإعلانات"} <CaretDown size={12} /></span>
                  </button>
                </td>
                <td><span className={`dp-status dp-meta-${metaStatusGroup(campaign.status)}`}>{META_STATUS_LABELS[campaign.status] || campaign.status}</span></td>
                <td>{META_OBJECTIVE_LABELS[campaign.objective] || campaign.objective || "—"}</td>
                <td>{metaBudget(campaign,windsor)}</td>
                <td>{campaign.startTime ? marketingDate(campaign.startTime) : "—"}<small>{campaign.stopTime ? `حتى ${marketingDate(campaign.stopTime)}` : windsor ? "—" : "مستمرة"}</small></td>
                <td>{number(campaign.impressions)}</td><td>{provider === "youtube" ? "—" : number(campaign.reach)}</td><td>{campaign.frequency != null ? campaign.frequency.toFixed(2) : "—"}</td>
                <td>{number(campaign.clicks)}{provider === "meta" ? <small>رابط: {number(campaign.linkClicks)}</small> : null}</td>
                <td>{campaign.ctr == null ? "—" : `${campaign.ctr.toFixed(2)}%`}</td><td>{money(campaign.cpm, campaign.currency)}</td>
                <td>{number(campaign.results)}<small>{campaign.resultLabel}</small>
                  {(campaign.conversionBreakdown || []).map((item) => <small key={item.name} dir="auto" title={item.name}>{item.name}: {number(item.value)}</small>)}</td>
                <td>{campaign.costPerResult == null ? "—" : money(campaign.costPerResult, campaign.currency)}</td>
                <td><b>{money(campaign.spend, campaign.currency)}</b></td>
              </tr>
            ))}</tbody>
          </table></div>
        </>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- Ads: X + LinkedIn (read-only, through Windsor.ai) */

const WINDSOR_ADS_META: Record<WindsorAdsTab, { label: string; icon: ReactNode; keyEnv: string; leads: boolean; engagements: boolean; adLabel: string }> = {
  x: { label: "X", icon: <XLogo size={20} weight="fill" />, keyEnv: "WINDSOR_TWITTER_API_KEY", leads: false, engagements: true, adLabel: "الإعلان" },
  linkedin: { label: "LinkedIn", icon: <LinkedinLogo size={20} weight="fill" />, keyEnv: "WINDSOR_LINKEDIN_API_KEY", leads: true, engagements: false, adLabel: "الكرييتيف" },
};
const WINDSOR_ADS_PERIODS = ["last_7d", "last_14d", "last_30d", "last_90d", "this_month", "last_month", "this_year"];

function XAdsDirect({ xAds, onChanged }: { xAds: NonNullable<StatusPayload["xAds"]>; onChanged: () => void }) {
  const [probe, setProbe] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function runProbe() {
    setBusy(true); setError(""); setProbe(null);
    try { setProbe(await api<any>({ action: "x_ads_probe", provider: "tiktok" })); }
    catch (failure: any) { setError(failure?.message || "تعذر اختبار القراءة من X"); } finally { setBusy(false); }
  }
  const connection = { ...xAds.connection, configured: xAds.configured, missing: xAds.missing, redirectUri: xAds.redirectUri };
  return (
    <section className="dp-card">
      <AdsConnection kind="x_ads" connection={connection} onChanged={onChanged} />
      {xAds.connection?.connected && new URLSearchParams(window.location.search).get("debug") === "1" ? (
        <div>
          <button type="button" className="secondary compact-button" disabled={busy} onClick={() => void runProbe()}>{busy ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} اختبار القراءة من X</button>
          {error ? <MarketingAlert>{error}</MarketingAlert> : null}
          {probe ? <pre className="dp-muted" dir="ltr" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 360, overflow: "auto" }}>{JSON.stringify({ tools: probe.tools, accountId: probe.steps?.accountId, steps: probe.steps }, null, 2)}</pre> : null}
        </div>
      ) : null}
    </section>
  );
}

function WindsorAdsPanel({ platform, configured }: { platform: WindsorAdsTab; configured: boolean }) {
  const meta = WINDSOR_ADS_META[platform];
  const { user } = useAuth();
  const canExclude = hasPermission(user, "marketing.campaign.edit") || hasPermission(user, "platform.superadmin");
  const [excluding, setExcluding] = useState(false);
  const [data, setData] = useState<any>(null);
  const [account, setAccount] = useState("");
  const [preset, setPreset] = useState("last_30d");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<any>(null);
  const [details, setDetails] = useState<any>(null);
  const [detailsError, setDetailsError] = useState("");
  const [detailsLoading, setDetailsLoading] = useState(false);

  const load = useCallback(async (adAccountId: string, datePreset: string, forceRefresh = false) => {
    setLoading(true); setError(""); setOpen(null); setDetails(null);
    try {
      const result = await api<any>({ action: "windsor_ads", platform, adAccountId, datePreset, forceRefresh });
      setData(result); setAccount(result.selectedAccountId || "");
    } catch (failure: any) { setData(null); setError(failure?.message || "تعذر تحميل الحملات"); } finally { setLoading(false); }
  }, [platform]);
  useEffect(() => { setData(null); setAccount(""); void load("", preset); }, [platform]); // eslint-disable-line react-hooks/exhaustive-deps

  async function openCampaign(campaign: any) {
    setOpen(campaign); setDetails(null); setDetailsError(""); setDetailsLoading(true);
    try { setDetails(await api<any>({ action: "windsor_ads_details", platform, adAccountId: campaign.accountId, campaignId: campaign.id, datePreset: preset })); }
    catch (failure: any) { setDetailsError(failure?.message || "تعذر تحميل الإعلانات"); } finally { setDetailsLoading(false); }
  }
  const currency = data?.currency || "";
  const [statusFilter, setStatusFilter] = useState("all");
  const [objectiveFilter, setObjectiveFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"spend" | "impressions" | "clicks" | "engagements" | "name">("name");
  const allCampaigns: any[] = data?.campaigns || [];
  const objectives = useMemo(() => [...new Set(allCampaigns.map((campaign) => String(campaign.objective || "")).filter(Boolean))].sort(), [allCampaigns]);
  const spendOf = (row: any) => (row.spendSar ?? row.spend);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = allCampaigns.filter((campaign) => (statusFilter === "all" || metaStatusGroup(String(campaign.status || "")) === statusFilter)
      && (objectiveFilter === "all" || campaign.objective === objectiveFilter)
      && (!query || String(campaign.name || "").toLowerCase().includes(query)));
    return [...list].sort((a, b) => sort === "name" ? String(a.name || "").localeCompare(String(b.name || "")) : Number(sort === "spend" ? spendOf(b) || 0 : b[sort] || 0) - Number(sort === "spend" ? spendOf(a) || 0 : a[sort] || 0));
  }, [allCampaigns, statusFilter, objectiveFilter, search, sort]);
  const totals = useMemo(() => filtered.reduce((sum, campaign) => ({
    campaigns: sum.campaigns + 1, active: sum.active + (metaStatusGroup(String(campaign.status || "")) === "active" ? 1 : 0), spend: sum.spend + Number(spendOf(campaign) || 0),
    impressions: sum.impressions + Number(campaign.impressions || 0), clicks: sum.clicks + Number(campaign.clicks || 0), engagements: sum.engagements + Number(campaign.engagements || 0),
    leads: sum.leads + Number(campaign.leads || 0),
  }), { campaigns: 0, active: 0, spend: 0, impressions: 0, clicks: 0, engagements: 0, leads: 0 }), [filtered]);
  const spendCurrency = filtered.some((campaign) => campaign.spendSar != null) ? "SAR" : currency;
  const showSpend = (row: any) => {
    if (row.spendSar != null) return `${money(row.spendSar, "SAR")}${row.currency && row.currency !== "SAR" ? ` (${money(row.spend, row.currency)})` : ""}`;
    return money(row.spend, row.currency || currency);
  };
  const resetFilters = () => { setStatusFilter("all"); setObjectiveFilter("all"); setSearch(""); setSort("name"); };
  async function setExcluded(items: ExclusionInput[], excluded: boolean) {
    setExcluding(true); setError("");
    try { await saveCampaignExclusions(items, excluded); await load(account, preset); }
    catch (failure: any) { setError(failure?.message || "تعذر حفظ الاستبعاد"); } finally { setExcluding(false); }
  }
  const exportCsv = () => {
    const header = ["الحملة", "الحالة", "الهدف", "الظهور", "النقرات", "التفاعل", "الصرف (ريال)", "الصرف الأصلي", "العملة"];
    const rows = filtered.map((campaign) => [campaign.name, META_STATUS_LABELS[campaign.status] || DIRECT_DELIVERY_LABELS[campaign.status] || campaign.status, campaign.objective || "",
      campaign.impressions, campaign.clicks, campaign.engagements ?? "", campaign.spendSar == null ? "" : Number(campaign.spendSar).toFixed(2), campaign.spend == null ? "" : Number(campaign.spend).toFixed(2), campaign.currency || currency]);
    const csv = "\uFEFF" + [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.download = `${platform}-campaigns-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  };
  return (
    <section className="dp-card dp-campaigns">
      <div className="dp-card-head">
        <h3><Megaphone size={18} /> حملات {meta.label} <small className="dp-readonly">{data?.source === "x_ads" ? "قراءة فقط · مباشرة من X" : "قراءة فقط · عبر Windsor.ai"}</small></h3>
        <div className="dp-inline-controls">
          <button type="button" className="secondary compact-button" onClick={exportCsv} disabled={!filtered.length}>تصدير CSV</button>
          {data?.accounts?.length ? (
            <select aria-label="الحساب الإعلاني" value={account} onChange={(event) => { setAccount(event.target.value); void load(event.target.value, preset); }} disabled={loading}>
              {data.accounts.map((item: any) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
            </select>
          ) : null}
          <select aria-label="الفترة" value={preset} onChange={(event) => { setPreset(event.target.value); void load(account, event.target.value); }} disabled={loading}>
            {WINDSOR_ADS_PERIODS.map((value) => <option key={value} value={value}>{META_PERIODS.find((item) => item.value === value)?.label || value}</option>)}
          </select>
          <button type="button" className="secondary compact-button" onClick={() => void load(account, preset, true)} disabled={loading}>{loading ? <SpinnerGap className="marketing-spin" size={16} /> : <ArrowClockwise size={16} />} تحديث</button>
        </div>
      </div>
      <p className="dp-muted">{data?.source === "x_ads" ? `البيانات تُقرأ مباشرة من حساب ${meta.label} الإعلاني.` : `البيانات تُقرأ من اتصال Windsor.ai لحساب ${meta.label} الإعلاني.`} لا إنشاء ولا تعديل ولا نشر من هنا.</p>
      {error ? <MarketingAlert>{error}</MarketingAlert> : null}
      {data?.note ? <MarketingAlert>{data.note}</MarketingAlert> : null}
      {!configured && !data ? <MarketingAlert>{`اضبط ${meta.keyEnv} في Vercel ثم أعد النشر.`}</MarketingAlert> : null}
      {data?.warnings?.length ? <p className="dp-muted">{data.warnings.join(" · ")}</p> : null}
      {loading && !data ? <p className="dp-muted"><SpinnerGap className="marketing-spin" size={16} /> جاري التحميل</p> : null}
      {!open && data ? (
        <>
          <div className="dp-filters">
            <label className="dp-filter"><span>الحالة</span>
              <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                <option value="all">الكل</option><option value="active">نشطة</option><option value="paused">متوقفة</option><option value="archived">منتهية / مؤرشفة</option><option value="other">أخرى</option>
              </select>
            </label>
            <label className="dp-filter"><span>الهدف</span>
              <select value={objectiveFilter} onChange={(event) => setObjectiveFilter(event.target.value)}>
                <option value="all">كل الأهداف</option>
                {objectives.map((objective) => <option key={objective} value={objective}>{META_OBJECTIVE_LABELS[objective] || objective}</option>)}
              </select>
            </label>
            <label className="dp-filter"><span>الترتيب</span>
              <select value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}>
                <option value="spend">الأعلى صرفًا</option><option value="impressions">الأكثر ظهورًا</option><option value="clicks">الأكثر نقرات</option>
                {meta.engagements ? <option value="engagements">الأكثر تفاعلًا</option> : null}<option value="name">الاسم</option>
              </select>
            </label>
            <label className="dp-filter dp-filter-wide"><span>بحث</span><input type="search" value={search} placeholder="اسم الحملة" onChange={(event) => setSearch(event.target.value)} /></label>
            <button type="button" className="secondary compact-button" onClick={resetFilters}>مسح الفلاتر</button>
          </div>
          <div className="dp-kpis">
            <div><small>الحملات المعروضة</small><b>{number(totals.campaigns)}</b></div>
            <div><small>النشطة</small><b>{number(totals.active)}</b></div>
            <div><small>الصرف</small><b>{money(totals.spend, spendCurrency)}</b></div>
            <div><small>الظهور</small><b>{number(totals.impressions)}</b></div>
            <div><small>النقرات</small><b>{number(totals.clicks)}</b></div>
            {meta.engagements ? <div><small>التفاعل</small><b>{number(totals.engagements)}</b></div> : null}
            {meta.leads ? <div><small>الليدز</small><b>{number(totals.leads)}</b></div> : null}
          </div>
        </>
      ) : null}
      {!open && canExclude && account && data?.accounts?.length ? (
        <div className="cx-bar"><button type="button" className="secondary compact-button" disabled={excluding || loading} onClick={() => {
          const item = data.accounts.find((entry: any) => entry.id === account);
          if (item && window.confirm(`استبعاد الحساب الإعلاني «${item.name || item.id}» بكل حملاته؟ يمكنك استرجاعه لاحقًا.`)) void setExcluded([{ provider: platform, accountId: item.id, campaignId: "", campaignName: "", accountName: item.name || item.id }], true);
        }}>استبعاد الحساب الإعلاني</button></div>
      ) : null}
      {!open ? <ExcludedCampaigns items={data?.excluded || []} busy={excluding || loading} canEdit={canExclude} onRestore={(item) => void setExcluded([item], false)} /> : null}
      {open ? (
        <div>
          <button type="button" className="secondary compact-button" onClick={() => { setOpen(null); setDetails(null); }}><ArrowRight size={16} /> رجوع للحملات</button>
          <h4 dir="auto">{open.name}</h4>
          {detailsLoading ? <p className="dp-muted"><SpinnerGap className="marketing-spin" size={16} /> جاري تحميل الإعلانات</p> : null}
          {detailsError ? <MarketingAlert>{detailsError}</MarketingAlert> : null}
          {details?.warnings?.length ? <p className="dp-muted">{details.warnings.join(" · ")}</p> : null}
          {details?.ads?.length ? (
            <div className="dp-table-wrap" tabIndex={0} aria-label={`جدول إعلانات ${meta.label}`}><table className="dp-table dp-snap-campaign-table">
              <thead><tr><th>{meta.adLabel}</th><th>المجموعة</th><th>الظهور</th><th>النقرات</th>{meta.engagements ? <th>التفاعل</th> : null}{meta.leads ? <th>الليدز</th> : null}<th>الصرف</th></tr></thead>
              <tbody>{details.ads.map((ad: any) => (
                <tr key={ad.adId}>
                  <td className="dp-text-cell" dir="auto">{ad.name}</td><td dir="auto">{ad.groupName || "—"}</td><td>{number(ad.impressions)}</td><td>{number(ad.clicks)}</td>
                  {meta.engagements ? <td>{number(ad.engagements)}</td> : null}{meta.leads ? <td>{number(ad.leads)}</td> : null}<td>{ad.spendSar != null ? money(ad.spendSar, "SAR") + (details.currency && details.currency !== "SAR" ? ` (${money(ad.spend, details.currency)})` : "") : money(ad.spend, details.currency)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : null}
        </div>
      ) : filtered.length ? (
        <><p className="dp-table-caption">يعرض {number(filtered.length)} من {number(allCampaigns.length)} حملة</p>
        <div className="dp-table-wrap" tabIndex={0} aria-label={`جدول حملات ${meta.label}`}><table className="dp-table dp-snap-campaign-table">
          <thead><tr><th>الحملة</th><th>الحالة</th><th>الهدف</th><th>الظهور</th><th>النقرات</th>{meta.engagements ? <th>التفاعل</th> : null}{meta.leads ? <th>الليدز</th> : null}<th>الصرف</th>{canExclude ? <th>استبعاد</th> : null}</tr></thead>
          <tbody>{filtered.map((campaign: any) => (
            <tr key={`${campaign.accountId}:${campaign.id}`}>
              <td className="dp-text-cell"><button type="button" className="secondary compact-button" dir="auto" onClick={() => void openCampaign(campaign)}>{campaign.name}</button></td>
              <td><DeliveryBadge status={String(campaign.status || "")} />{campaign.source === "windsor" && data?.source === "x_ads" ? <small className="dp-muted" title="لم تظهر هذه الحملة في القراءة المباشرة من X فأُخذت من Windsor.ai"> · Windsor</small> : null}</td><td dir="auto">{campaign.objective || "—"}</td><td>{number(campaign.impressions)}</td><td>{number(campaign.clicks)}</td>
              {meta.engagements ? <td>{number(campaign.engagements)}</td> : null}{meta.leads ? <td>{number(campaign.leads)}</td> : null}
              <td>{showSpend(campaign)}</td>
              {canExclude ? <td><button type="button" className="secondary compact-button" disabled={excluding || loading} onClick={() => void setExcluded([{ provider: platform, accountId: campaign.accountId, campaignId: campaign.id, campaignName: campaign.name, accountName: campaign.accountName || campaign.accountId }], true)}>استبعاد</button></td> : null}
            </tr>
          ))}</tbody>
        </table></div></>
      ) : data && !data.note ? <p className="dp-muted">{allCampaigns.length ? "لا توجد حملات تطابق الفلاتر." : "لا توجد حملات في هذه الفترة."}</p> : null}
    </section>
  );
}

/* ---------------------------------------------------------------- Page */

export function DirectPublishPage() {
  const { user } = useAuth();
  const canManage = hasPermission(user, "marketing.connections.manage");
  const canPublish = hasPermission(user, "marketing.publish.now");
  const [tab, setTab] = useState<Provider>(() => {
    const value = new URLSearchParams(window.location.search).get("tab");
    return value === "snapchat" || value === "meta" || value === "youtube" ? value : "tiktok";
  });
  const [adsTab, setAdsTab] = useState<WindsorAdsTab | null>(() => {
    const value = new URLSearchParams(window.location.search).get("tab");
    return value === "x" || value === "linkedin" ? value : null;
  });
  const [section, setSection] = useState<"publish" | "results" | "ads">("publish");
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await marketingFetch<StatusPayload>(API));
      setError("");
    } catch (failure: any) { setError(failure?.message || "تعذر تحميل النشر المباشر"); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.data?.type !== "mzj-direct-social-connection") return;
      setNotice({ type: event.data.status === "error" ? "error" : "success", text: String(event.data.message || "") });
      void load();
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [load]);
  useEffect(() => { setSection("publish"); }, [tab]);

  const state = status?.providers?.[tab];
  const connected = Boolean(state?.connection.connected);
  const windsorAds = tab === "snapchat" && Boolean(state?.windsorAdsConfigured);
  const visibleSection = !connected && windsorAds ? "ads" : section;

  async function connect() {
    setBusy(true); setNotice(null);
    const popup = window.open("about:blank", `mzj-direct-${tab}`, "width=620,height=760");
    try {
      const result = await api<{ authorizationUrl: string }>({ action: "start_oauth", provider: tab });
      if (popup) popup.location.href = result.authorizationUrl; else window.location.href = result.authorizationUrl;
    } catch (failure: any) {
      popup?.close();
      setNotice({ type: "error", text: failure?.message || "تعذر بدء الربط" });
    } finally { setBusy(false); }
  }
  async function disconnect() {
    if (!window.confirm(`فصل ${PROVIDER_META[tab].label} من النشر المباشر؟ لن يؤثر ذلك على الربط القديم.`)) return;
    setBusy(true);
    try { await api({ action: "disconnect", provider: tab }); await load(); setNotice({ type: "success", text: "تم الفصل" }); }
    catch (failure: any) { setNotice({ type: "error", text: failure?.message || "تعذر الفصل" }); }
    finally { setBusy(false); }
  }
  async function refreshPending() {
    setRefreshing(true);
    try { await api({ action: "refresh_pending", provider: tab }); } catch { /* list reload shows current state */ }
    await load();
    setRefreshing(false);
  }

  const sections = useMemo(() => {
    const list: Array<{ key: "publish" | "results" | "ads"; label: string }> = [{ key: "publish", label: "النشر" }, { key: "results", label: "النتائج" }];
    list.push({ key: "ads", label: tab === "youtube" ? "حملات Google Ads" : "الحملات" });
    return list;
  }, [tab]);

  return (
    <MarketingPage title="النشر المباشر" description="ربط ونشر ونتائج تيك توك وسناب شات وفيسبوك/إنستجرام ويوتيوب، وحملات جوجل للقراءة، مباشرة">
      <div className="dp-page" dir="rtl">
        <header className="dp-hero">
          <div>
            <h2>النشر المباشر</h2>
            <p>إدارة النشر والنتائج والحملات من حسابات المنصات.</p>
          </div>
          <button type="button" className="secondary" onClick={() => void load()}><ArrowClockwise size={16} /> تحديث</button>
        </header>
        <nav className="dp-tabs" aria-label="المنصات">
          {(Object.keys(PROVIDER_META) as Provider[]).map((provider) => (
            <button key={provider} type="button" className={!adsTab && tab === provider ? "active" : ""} aria-pressed={!adsTab && tab === provider} onClick={() => { setAdsTab(null); setTab(provider); }}>
              {PROVIDER_META[provider].icon}<span>{PROVIDER_META[provider].label}</span>
              {status?.providers?.[provider]?.connection.connected ? <CheckCircle size={14} weight="fill" className="dp-ok" /> : provider === "snapchat" && status?.providers?.[provider]?.windsorAdsConfigured ? <LinkSimple size={14} className="dp-muted" aria-label="Windsor.ai configured" /> : <XCircle size={14} className="dp-muted" />}
            </button>
          ))}
          {(Object.keys(WINDSOR_ADS_META) as WindsorAdsTab[]).map((key) => (
            <button key={key} type="button" className={adsTab === key ? "active" : ""} aria-pressed={adsTab === key} onClick={() => setAdsTab(key)}>
              {WINDSOR_ADS_META[key].icon}<span>{WINDSOR_ADS_META[key].label}</span>
              {status?.windsorAds?.[key]?.configured ? <LinkSimple size={14} className="dp-muted" aria-label="Windsor.ai configured" /> : <XCircle size={14} className="dp-muted" />}
            </button>
          ))}
        </nav>
        {error ? <MarketingAlert>{error}</MarketingAlert> : null}
        {notice ? <MarketingAlert type={notice.type}>{notice.text}</MarketingAlert> : null}
        {status && !status.storageConfigured ? <MarketingAlert>تخزين R2 غير مضبوط؛ رفع الملفات للنشر المباشر غير متاح.</MarketingAlert> : null}
        {!status && !error ? <div className="dp-card dp-loading"><SpinnerGap className="marketing-spin" size={20} /> جاري التحميل</div> : null}
        {adsTab === "x" && status?.xAds ? <XAdsDirect xAds={status.xAds} onChanged={() => void load()} /> : null}
        {adsTab ? <WindsorAdsPanel key={adsTab} platform={adsTab} configured={Boolean(status?.windsorAds?.[adsTab]?.configured)} /> : null}
        {state && !adsTab ? (
          <>
            <ConnectionCard provider={tab} state={state} canManage={canManage} onConnect={() => void connect()} onDisconnect={() => void disconnect()} busy={busy}>
              {tab === "meta" ? <MetaPageSelector state={state} canManage={canManage} onChanged={() => void load()} /> : null}
            </ConnectionCard>
            {connected || windsorAds ? (
              <>
                <div className="dp-sections">
                  {sections.map((item) => <button key={item.key} type="button" disabled={!connected && item.key !== "ads"} className={visibleSection === item.key ? "active" : ""} aria-pressed={visibleSection === item.key} onClick={() => setSection(item.key)}>{item.label}</button>)}
                </div>
                {visibleSection === "publish" && connected ? (
                  <>
                    {tab === "tiktok" ? <TikTokComposer canPublish={canPublish} onPublished={() => void load()} /> : null}
                    {tab === "snapchat" ? <SnapchatComposer canPublish={canPublish} onPublished={() => void load()} /> : null}
                    {tab === "meta" ? <MetaComposer key={state.meta?.pageId || "meta"} state={state} canPublish={canPublish} onPublished={() => void load()} /> : null}
                    {tab === "youtube" ? <YouTubeComposer canPublish={canPublish} onPublished={() => void load()} /> : null}
                    <PostsList provider={tab} posts={state.posts} onRefresh={() => void refreshPending()} refreshing={refreshing} />
                  </>
                ) : null}
                {visibleSection === "results" && connected ? (
                  tab === "tiktok" ? <TikTokInsights /> : tab === "snapchat" ? <SnapchatInsights posts={state.posts} /> : tab === "youtube" ? <YouTubeInsights posts={state.posts} /> : <MetaInsights />
                ) : null}
                {visibleSection === "ads" ? (tab === "snapchat" && !windsorAds ? <SnapchatAdsPanel /> : <CampaignsPanel key={tab} provider={tab} />) : null}
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </MarketingPage>
  );
}
