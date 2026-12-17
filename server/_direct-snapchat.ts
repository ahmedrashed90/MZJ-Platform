import { catalogHierarchy, rotateCatalogWork, type AccountCatalog } from "./_ad-catalog-normalize.js";
import crypto from "node:crypto";
import type { VercelRequest } from "@vercel/node";
import type { SessionUser } from "./_auth.js";
import { createDownloadUrl, headMediaObject } from "./_media-storage.js";
import {
  addSeconds, array, clean, clearConnection, consumeOAuthState, createOAuthState, decryptJson, decryptSecret,
  ensureDirectProviderConfigured, fetchJson, loadConnection, loadPost, markConnectionError, object, parseScopes,
  publicPost, recordDirectEvent, saveConnection, tokenNearExpiry, updateConnectionTokens, updatePost,
  type DirectPostRow, type Sql,
} from "./_direct-social.js";

// Snapchat Public Profile API (Stories, Saved Stories, Spotlight, profile stats)
// + Snap Ads API (read-only ad accounts / campaigns / stats).
// Uses SNAPCHAT_CLIENT_ID / SNAPCHAT_CLIENT_SECRET of the direct-publish OAuth app.

const BUSINESS_API = "https://businessapi.snapchat.com";
const ADS_API = "https://adsapi.snapchat.com";
const MB = 1024 * 1024;
// 31 MiB plaintext parts: multiple of the AES block size, so every non-final part
// encrypts without padding and the final padded part stays under Snap's 32 MiB limit.
const PART_PLAINTEXT_BYTES = 31 * MB;
const MAX_MEDIA_BYTES = 1024 * MB;
export const SNAPCHAT_VIDEO_TYPES = new Set(["video/mp4"]);
export const SNAPCHAT_IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);
export const SNAPCHAT_KINDS = new Set(["story", "saved_story", "spotlight"]);

function snapScopes() {
  return parseScopes(process.env.SNAPCHAT_SCOPES || "snapchat-profile-api snapchat-marketing-api");
}

function snapError(payload: any, status: number) {
  const message = clean(payload?.error_description || payload?.debug_message || payload?.display_message || payload?.message || payload?.error?.message || payload?.request_status_message || payload?.raw);
  return message || `Snapchat ${status}`;
}

async function tokenRequest(body: Record<string, string>) {
  const result = await fetchJson("https://accounts.snapchat.com/login/oauth2/access_token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clean(process.env.SNAPCHAT_CLIENT_ID), client_secret: clean(process.env.SNAPCHAT_CLIENT_SECRET), ...body }),
  });
  if (!result.ok || !result.payload.access_token) throw new Error(snapError(result.payload, result.status));
  return result.payload;
}

export async function startSnapchatOAuth(sql: Sql, user: SessionUser, request: VercelRequest) {
  const config = ensureDirectProviderConfigured("snapchat", request);
  const state = await createOAuthState(sql, user, "snapchat", request);
  const url = new URL("https://accounts.snapchat.com/login/oauth2/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clean(process.env.SNAPCHAT_CLIENT_ID));
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("scope", snapScopes().join(" "));
  url.searchParams.set("state", state);
  await recordDirectEvent(sql, user, "snapchat", "oauth_started", "success", { redirectUri: config.redirectUri });
  return { ok: true, authorizationUrl: url.toString() };
}

async function snapGet(base: string, path: string, accessToken: string, params: Record<string, string> = {}) {
  const url = new URL(path.startsWith("http") ? path : `${base}${path}`);
  for (const [key, value] of Object.entries(params)) if (clean(value)) url.searchParams.set(key, value);
  const result = await fetchJson(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!result.ok) throw new Error(snapError(result.payload, result.status));
  return result.payload as any;
}

async function snapPostJson(path: string, accessToken: string, body: unknown) {
  const result = await fetchJson(path.startsWith("http") ? path : `${BUSINESS_API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
    timeoutMs: 30000,
  });
  if (!result.ok) throw new Error(snapError(result.payload, result.status));
  return result.payload as any;
}

async function snapPostForm(path: string, accessToken: string, form: FormData, timeoutMs = 90000) {
  const response = await fetch(path.startsWith("http") ? path : `${BUSINESS_API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let payload: any = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { payload = { raw: text.slice(0, 300) }; }
  if (!response.ok) throw new Error(snapError(payload, response.status));
  return payload;
}

function profileFromPayload(payload: any) {
  const profile = object(payload?.public_profile || object(array(payload?.public_profiles)[0]).public_profile || payload);
  return profile;
}

function logoUrl(profile: Record<string, any>) {
  const logos = object(profile.logo_urls);
  return clean(logos.original_logo_url || logos.medium_logo_url || logos.small_logo_url || profile.logo_url);
}

export async function completeSnapchatCallback(sql: Sql, user: SessionUser, request: VercelRequest) {
  const query = request.query || {};
  const { returnOrigin } = await consumeOAuthState(sql, user, "snapchat", clean(query.state));
  try {
    if (clean(query.error)) throw new Error(clean(query.error_description) || "تم إلغاء الربط من Snapchat");
    const code = clean(query.code);
    if (!code) throw new Error("لم يتم استلام كود التفويض من Snapchat");
    const config = ensureDirectProviderConfigured("snapchat", request);
    const token = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: config.redirectUri });
    const accessToken = clean(token.access_token);
    const profile = profileFromPayload(await snapGet(BUSINESS_API, "/v1/public_profiles/my_profile", accessToken));
    const profileId = clean(profile.id);
    if (!profileId) throw new Error("لم يتم العثور على Public Profile لهذا الحساب على Snapchat");
    const scopes = parseScopes(token.scope || snapScopes().join(" "));
    await saveConnection(sql, user, "snapchat", {
      accountId: profileId,
      accountName: clean(profile.display_name || profile.title || profile.snap_user_name),
      username: clean(profile.snap_user_name || profile.username),
      avatarUrl: logoUrl(profile),
      profile: { category: clean(profile.category), subscriberCount: profile.subscriber_count ?? null, bio: clean(profile.bio) },
      scopes,
      accessToken,
      refreshToken: clean(token.refresh_token),
      tokenExpiresAt: addSeconds(token.expires_in),
      refreshTokenExpiresAt: null,
    });
    await recordDirectEvent(sql, user, "snapchat", "connected", "success", { profileId, scopes });
    const name = clean(profile.display_name || profile.snap_user_name);
    return { returnOrigin, status: "connected" as const, message: `تم ربط Snapchat (${name}) للنشر المباشر`, accountName: name };
  } catch (error: any) {
    await recordDirectEvent(sql, user, "snapchat", "connect_failed", "error", { message: clean(error?.message) });
    return { returnOrigin, status: "error" as const, message: clean(error?.message) || "تعذر ربط Snapchat" };
  }
}

async function snapAccess(sql: Sql) {
  const row = await loadConnection(sql, "snapchat");
  if (!row?.connected || !row.access_token_encrypted) throw new Error("حساب Snapchat غير مربوط في النشر المباشر");
  let accessToken = decryptSecret(row.access_token_encrypted);
  if (tokenNearExpiry(row.token_expires_at)) {
    const refreshToken = decryptSecret(row.refresh_token_encrypted);
    if (!refreshToken) { await markConnectionError(sql, "snapchat", "انتهت صلاحية الربط", true); throw new Error("انتهت صلاحية ربط Snapchat. أعد ربط الحساب."); }
    try {
      const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
      accessToken = clean(refreshed.access_token);
      await updateConnectionTokens(sql, "snapchat", row.access_token_encrypted, {
        accessToken, refreshToken: clean(refreshed.refresh_token) || refreshToken, tokenExpiresAt: addSeconds(refreshed.expires_in),
      });
    } catch (error: any) {
      await markConnectionError(sql, "snapchat", clean(error?.message), true);
      throw new Error(`تعذر تجديد ربط Snapchat: ${clean(error?.message)}. أعد ربط الحساب.`);
    }
  }
  const profileId = clean(row.account_id);
  if (!profileId) throw new Error("معرف Public Profile غير محفوظ. أعد ربط Snapchat.");
  return { accessToken, profileId, row };
}

export type SnapchatPublishInput = {
  kind: "story" | "saved_story" | "spotlight";
  description: string;
  locale: string;
  title: string;
};

export function normalizeSnapchatPublishInput(body: Record<string, any>, mediaType: string): SnapchatPublishInput {
  const kind = clean(body.kind) as SnapchatPublishInput["kind"];
  if (!SNAPCHAT_KINDS.has(kind)) throw new Error("اختر نوع النشر على Snapchat (ستوري / ستوري محفوظة / سبوتلايت)");
  const isVideo = SNAPCHAT_VIDEO_TYPES.has(mediaType);
  if (!isVideo && !SNAPCHAT_IMAGE_TYPES.has(mediaType)) throw new Error("صيغة الملف غير مدعومة في Snapchat (MP4 أو JPG/PNG)");
  if (kind === "spotlight" && !isVideo) throw new Error("Spotlight يقبل فيديو MP4 فقط");
  const input: SnapchatPublishInput = {
    kind,
    description: clean(body.description).slice(0, 160),
    locale: clean(body.locale) || "ar_SA",
    title: clean(body.title).slice(0, 45),
  };
  if (!/^[a-z]{2}_[A-Z]{2}$/.test(input.locale)) throw new Error("لغة Spotlight غير صالحة");
  if (kind === "saved_story" && !input.title) throw new Error("اكتب عنوان الستوري المحفوظة (حتى 45 حرف)");
  if (body.consent !== true) throw new Error("يجب تأكيد مطابقة المحتوى لإرشادات Snapchat قبل النشر");
  return input;
}

function mediaIds(payload: any) {
  const media = object(payload?.media || object(array(payload?.media)[0]).media || payload);
  return {
    mediaId: clean(media.media_id || media.id || payload?.media_id),
    addPath: clean(media.add_path || payload?.add_path),
    finalizePath: clean(media.finalize_path || payload?.finalize_path),
  };
}

export async function startSnapchatPublish(sql: Sql, user: SessionUser, post: DirectPostRow, input: SnapchatPublishInput) {
  if (post.status !== "draft") throw new Error("هذا المنشور تم إرساله مسبقًا");
  const { accessToken, profileId } = await snapAccess(sql);
  const head = await headMediaObject(post.media_key);
  if (!head.exists || head.size <= 0) throw new Error("الملف غير موجود في التخزين. ارفعه من جديد.");
  if (head.size > MAX_MEDIA_BYTES) throw new Error("حجم الملف أكبر من 1GB المسموح في Snapchat");
  const mediaType = clean(post.media_type).toLowerCase();
  const isVideo = SNAPCHAT_VIDEO_TYPES.has(mediaType);
  const duration = Number(post.duration_sec || 0);
  if (isVideo && duration && (duration < 5 || duration > 300)) throw new Error("مدة فيديو Snapchat يجب أن تكون بين 5 و300 ثانية");

  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  try {
    const created = await snapPostJson(`/v1/public_profiles/${encodeURIComponent(profileId)}/media`, accessToken, {
      type: isVideo ? "VIDEO" : "IMAGE",
      name: clean(post.media_name).slice(0, 120) || `mzj-${post.id}`,
      key: key.toString("base64"),
      iv: iv.toString("base64"),
    });
    const ids = mediaIds(created);
    if (!ids.mediaId || !ids.addPath || !ids.finalizePath) throw new Error("Snapchat لم يرجع بيانات رفع الوسائط");
    const totalParts = Math.max(1, Math.ceil(head.size / PART_PLAINTEXT_BYTES));
    await sql`
      update marketing.direct_social_posts set kind=${input.kind},title=${input.kind === "saved_story" ? input.title : input.description || null},media_size=${head.size},
        settings=${sql.json({ ...object(post.settings), kind: input.kind, description: input.description, locale: input.locale, title: input.title, progress: { percent: 0 } })},updated_at=now()
      where id=${post.id}::uuid
    `;
    await updatePost(sql, post.id, {
      status: "uploading", providerStatus: "UPLOADING", error: null, externalId: ids.mediaId,
      uploadState: {
        key: key.toString("base64"), iv: iv.toString("base64"), chainIv: iv.toString("base64"),
        mediaId: ids.mediaId, addPath: ids.addPath, finalizePath: ids.finalizePath,
        size: head.size, totalParts, nextPart: 0, startedAt: new Date().toISOString(),
      },
    });
    await recordDirectEvent(sql, user, "snapchat", "publish_started", "success", { postId: post.id, mediaId: ids.mediaId, kind: input.kind, totalParts });
  } catch (error: any) {
    await updatePost(sql, post.id, { status: "failed", error: clean(error?.message), providerStatus: "MEDIA_CREATE_FAILED" });
    await recordDirectEvent(sql, user, "snapchat", "publish_failed", "error", { postId: post.id, message: clean(error?.message) });
    throw error;
  }
  return continueSnapchatUpload(sql, user, post.id, 45000);
}

async function createSnapContent(accessToken: string, profileId: string, post: DirectPostRow, mediaId: string) {
  const settings = object(post.settings);
  const kind = clean(post.kind);
  const base = `/v1/public_profiles/${encodeURIComponent(profileId)}`;
  if (kind === "spotlight") {
    const body: Record<string, unknown> = { media_id: mediaId, locale: clean(settings.locale) || "ar_SA" };
    if (clean(settings.description)) body.description = clean(settings.description);
    const payload = await snapPostJson(`${base}/spotlights`, accessToken, body);
    const spotlight = object(payload?.spotlight || object(array(payload?.spotlights)[0]).spotlight || payload);
    return { externalPostId: clean(spotlight.id || spotlight.spotlight_id || payload?.spotlight_id), status: "submitted" as const, providerStatus: clean(spotlight.status) || "SUBMITTED" };
  }
  if (kind === "saved_story") {
    const payload = await snapPostJson(`${base}/saved_stories`, accessToken, { saved_stories: [{ title: clean(settings.title) || clean(post.title) || "MZJ", snap_sources: [{ media_id: mediaId }] }] });
    const saved = object(object(array(payload?.saved_stories)[0]).saved_story || payload?.saved_story || payload);
    return { externalPostId: clean(saved.id), status: "published" as const, providerStatus: "POSTED" };
  }
  const payload = await snapPostJson(`${base}/stories`, accessToken, { media_id: mediaId });
  const story = object(object(array(payload?.stories)[0]).story || payload?.story || payload);
  return { externalPostId: clean(story.id || story.story_id), status: "published" as const, providerStatus: "POSTED" };
}

export async function continueSnapchatUpload(sql: Sql, user: SessionUser | null, postId: string, budgetMs = 70000) {
  const started = Date.now();
  let post = await loadPost(sql, "snapchat", postId);
  if (post.status !== "uploading") return { ok: true, post: publicPost(post), done: true };
  const state = decryptJson(post.upload_state_encrypted);
  const size = Number(state.size);
  const totalParts = Number(state.totalParts);
  let nextPart = Number(state.nextPart || 0);
  let chainIv = Buffer.from(clean(state.chainIv), "base64");
  const key = Buffer.from(clean(state.key), "base64");
  if (!size || !totalParts || key.length !== 32 || chainIv.length !== 16) {
    await updatePost(sql, postId, { status: "failed", error: "بيانات الرفع غير مكتملة", uploadState: null });
    throw new Error("بيانات الرفع غير مكتملة");
  }
  if (Date.now() - new Date(String(state.startedAt || 0)).getTime() > 23 * 60 * 60 * 1000) {
    await updatePost(sql, postId, { status: "failed", error: "انتهت صلاحية الوسائط على Snapchat (24 ساعة). أعد النشر.", uploadState: null });
    throw new Error("انتهت صلاحية الوسائط على Snapchat. أعد النشر.");
  }
  try {
    const { accessToken, profileId } = await snapAccess(sql);
    while (nextPart < totalParts && Date.now() - started < budgetMs) {
      const first = nextPart * PART_PLAINTEXT_BYTES;
      const last = Math.min(size, first + PART_PLAINTEXT_BYTES) - 1;
      const final = nextPart === totalParts - 1;
      const source = await fetch(createDownloadUrl(post.media_key, 900), { headers: { Range: `bytes=${first}-${last}` }, signal: AbortSignal.timeout(60000) });
      if (!(source.status === 206 || (source.status === 200 && first === 0 && last === size - 1))) throw new Error(`تعذر قراءة جزء الملف من التخزين (${source.status})`);
      const plain = Buffer.from(await source.arrayBuffer());
      if (plain.length !== last - first + 1) throw new Error("حجم جزء الملف المقروء غير مطابق");
      // CBC chaining across parts: each part continues from the previous ciphertext block,
      // so the concatenated parts equal one AES-256-CBC encryption of the whole file.
      const cipher = crypto.createCipheriv("aes-256-cbc", key, chainIv);
      cipher.setAutoPadding(final);
      const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
      const form = new FormData();
      form.set("action", "ADD");
      form.set("part_number", String(nextPart + 1));
      form.set("file", new Blob([new Uint8Array(encrypted)], { type: "application/octet-stream" }), `part-${nextPart + 1}`);
      await snapPostForm(clean(state.addPath), accessToken, form);
      chainIv = encrypted.subarray(encrypted.length - 16);
      nextPart += 1;
      await updatePost(sql, postId, { uploadState: { ...state, nextPart, chainIv: chainIv.toString("base64") }, progressPercent: (nextPart / totalParts) * 95 });
    }
    if (nextPart >= totalParts) {
      const finalize = new FormData();
      finalize.set("action", "FINALIZE");
      await snapPostForm(clean(state.finalizePath), accessToken, finalize, 60000);
      const content = await createSnapContent(accessToken, profileId, post, clean(state.mediaId));
      await updatePost(sql, postId, {
        status: content.status, providerStatus: content.providerStatus, uploadState: null, progressPercent: 100,
        externalPostId: content.externalPostId || null, published: content.status === "published", error: null,
      });
      await recordDirectEvent(sql, user, "snapchat", "published", "success", { postId, kind: post.kind, externalPostId: content.externalPostId });
    }
  } catch (error: any) {
    await updatePost(sql, postId, { status: "failed", error: clean(error?.message), providerStatus: "UPLOAD_FAILED", uploadState: null });
    await recordDirectEvent(sql, user, "snapchat", "upload_failed", "error", { postId, message: clean(error?.message) });
    throw error;
  }
  post = await loadPost(sql, "snapchat", postId);
  return { ok: true, post: publicPost(post), done: post.status !== "uploading" };
}

export async function refreshSnapchatPostStatus(sql: Sql, postId: string) {
  const post = await loadPost(sql, "snapchat", postId);
  if (post.kind !== "spotlight" || post.status !== "submitted" || !post.external_post_id) return { ok: true, post: publicPost(post) };
  const { accessToken, profileId } = await snapAccess(sql);
  const payload = await snapGet(BUSINESS_API, `/v1/public_profiles/${encodeURIComponent(profileId)}/spotlights/${encodeURIComponent(post.external_post_id)}`, accessToken);
  const spotlight = object(payload?.spotlight || object(array(payload?.spotlights)[0]).spotlight || payload);
  const status = clean(spotlight.status).toUpperCase();
  if (status === "LIVE" || status === "APPROVED" || status === "PUBLISHED") {
    await updatePost(sql, postId, { status: "published", providerStatus: status, published: true });
  } else if (status === "REJECTED" || status === "FAILED") {
    await updatePost(sql, postId, { status: "failed", providerStatus: status, error: clean(spotlight.rejection_reason || spotlight.review_status_reason) || "رفض Snapchat هذا السبوتلايت" });
  } else if (status) {
    await updatePost(sql, postId, { providerStatus: status });
  }
  return { ok: true, post: publicPost(await loadPost(sql, "snapchat", postId)) };
}

// Public Profile stats: assets[].timeseries[].fields[] -> { field: { field_name }, stats: [{ value }] }
function parseProfileStats(payload: any) {
  const byAsset: Record<string, Record<string, number>> = {};
  for (const asset of array(payload?.assets)) {
    const assetId = clean(asset?.asset_id) || "profile";
    const target = byAsset[assetId] || (byAsset[assetId] = {});
    for (const series of array(asset?.timeseries)) {
      for (const item of array(series?.fields)) {
        const name = clean(object(item?.field).field_name || item?.field_name);
        if (!name) continue;
        const stats = array(item?.stats);
        const defaultStat = stats.find((stat) => !clean(stat?.dimension_breakdown) || clean(stat?.dimension_breakdown) === "DEFAULT") || stats[0];
        const value = Number(defaultStat?.value);
        if (Number.isFinite(value)) target[name] = (target[name] || 0) + value;
      }
    }
  }
  return byAsset;
}

function utcDay(offsetDays: number) {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export async function snapchatOverview(sql: Sql) {
  const { accessToken, profileId, row } = await snapAccess(sql);
  const base = `/v1/public_profiles/${encodeURIComponent(profileId)}`;
  const errors: string[] = [];
  const safe = async <T,>(label: string, work: () => Promise<T>, fallback: T) => {
    try { return await work(); } catch (error: any) { errors.push(`${label}: ${clean(error?.message)}`); return fallback; }
  };
  const lifetime = await safe("إحصائيات الحساب", async () => parseProfileStats(await snapGet(BUSINESS_API, `${base}/stats`, accessToken, {
    assetType: "PROFILE", fields: "SUBSCRIBERS,VIEWS,VIEWERS,SHARES,INTERACTIONS,AVG_VIEW_TIME_MILLIS",
  })), {} as Record<string, Record<string, number>>);
  const last28 = await safe("إحصائيات آخر 28 يوم", async () => parseProfileStats(await snapGet(BUSINESS_API, `${base}/stats`, accessToken, {
    assetType: "PROFILE", fields: "VIEWS,VIEWERS,SUBSCRIBERS_GAINED,SHARES,INTERACTIONS", granularity: "TOTAL", startTime: utcDay(-28), endTime: utcDay(0),
  })), {} as Record<string, Record<string, number>>);
  const spotlightStats = await safe("إحصائيات السبوتلايت", async () => parseProfileStats(await snapGet(BUSINESS_API, `${base}/stats`, accessToken, {
    assetType: "SPOTLIGHT", fields: "SPOTLIGHT_VIEWS,SPOTLIGHT_UNIQUES,SPOTLIGHT_SUBSCRIBES", limit: "50",
  })), {} as Record<string, Record<string, number>>);
  const pick = (record: Record<string, Record<string, number>>) => Object.values(record)[0] || {};
  return {
    ok: true,
    profile: { id: profileId, name: clean(row.account_name), username: clean(row.username), avatarUrl: clean(row.avatar_url) },
    lifetime: pick(lifetime),
    last28Days: pick(last28),
    spotlightStats,
    errors,
  };
}

async function adsOrganizationId(accessToken: string) {
  const configured = clean(process.env.SNAPCHAT_ORGANIZATION_ID);
  if (configured) return configured;
  const payload = await snapGet(ADS_API, "/v1/me/organizations", accessToken);
  const organization = object(object(array(payload?.organizations)[0]).organization);
  if (!clean(organization.id)) throw new Error("لا توجد منظمة إعلانية مرتبطة بحساب Snapchat");
  return clean(organization.id);
}

export async function snapchatAdsOverview(sql: Sql, adAccountId?: string) {
  const { accessToken } = await snapAccess(sql);
  const organizationId = await adsOrganizationId(accessToken);
  const accountsPayload = await snapGet(ADS_API, `/v1/organizations/${encodeURIComponent(organizationId)}/adaccounts`, accessToken);
  const accounts = array(accountsPayload?.adaccounts).map((item) => object(item?.adaccount)).filter((account) => clean(account.id)).map((account) => ({
    id: clean(account.id), name: clean(account.name), currency: clean(account.currency), timezone: clean(account.timezone), status: clean(account.status),
  }));
  const selected = accounts.find((account) => account.id === clean(adAccountId)) || accounts[0];
  if (!selected) return { ok: true, organizationId, accounts, campaigns: [] as any[] };
  const campaignsPayload = await snapGet(ADS_API, `/v1/adaccounts/${encodeURIComponent(selected.id)}/campaigns`, accessToken);
  const campaigns = array(campaignsPayload?.campaigns).map((item) => object(item?.campaign)).filter((campaign) => clean(campaign.id))
    .sort((a, b) => clean(b.updated_at).localeCompare(clean(a.updated_at))).slice(0, 25);
  const results: any[] = [];
  for (let index = 0; index < campaigns.length; index += 5) {
    const batch = campaigns.slice(index, index + 5);
    results.push(...await Promise.all(batch.map(async (campaign) => {
      let stats: Record<string, any> = {};
      let statsError = "";
      try {
        const payload = await snapGet(ADS_API, `/v1/campaigns/${encodeURIComponent(clean(campaign.id))}/stats`, accessToken, {
          granularity: "TOTAL", fields: "impressions,swipes,spend,video_views",
        });
        stats = object(object(object(array(payload?.total_stats)[0]).total_stat).stats);
      } catch (error: any) { statsError = clean(error?.message); }
      return {
        id: clean(campaign.id),
        name: clean(campaign.name),
        status: clean(campaign.status),
        objective: clean(campaign.objective),
        startTime: clean(campaign.start_time),
        endTime: clean(campaign.end_time),
        dailyBudget: campaign.daily_budget_micro == null ? null : Number(campaign.daily_budget_micro) / 1_000_000,
        impressions: Number(stats.impressions || 0),
        swipes: Number(stats.swipes || 0),
        videoViews: Number(stats.video_views || 0),
        spend: Number(stats.spend || 0) / 1_000_000,
        statsError,
      };
    })));
  }
  return { ok: true, organizationId, accounts, selectedAccountId: selected.id, currency: selected.currency, campaigns: results };
}

export async function disconnectSnapchat(sql: Sql, user: SessionUser) {
  await clearConnection(sql, "snapchat");
  await recordDirectEvent(sql, user, "snapchat", "disconnected", "success");
  return { ok: true };
}

/** Native Snapchat campaign hierarchy, strictly GET and scoped to the selected account.
 * Lifetime metrics match the existing Snapchat campaign list. Missing stats remain null.
 */
export async function snapchatAdsCampaignDetails(sql:Sql, query:{accountId:string;campaignId:string;identityOnly?:boolean}) {
  const accountId=clean(query.accountId),campaignId=clean(query.campaignId);
  if(!/^[a-zA-Z0-9-]{8,80}$/.test(accountId)||!/^[a-zA-Z0-9-]{8,80}$/.test(campaignId))throw new Error('معرف حملة سناب غير صالح');
  const {accessToken}=await snapAccess(sql);
  // Verify the chosen campaign directly. The public-profile connection may
  // expose several organizations or shared-in accounts; selecting the first
  // organization can incorrectly reject a permitted advertising account.
  const parentPayload=await snapGet(ADS_API,`/v1/campaigns/${encodeURIComponent(campaignId)}`,accessToken);
  const parent=object(object(array(parentPayload?.campaigns)[0]).campaign||parentPayload?.campaign);
  if(clean(parent.id)!==campaignId||clean(parent.ad_account_id)!==accountId)throw new Error('الحملة لا تتبع الحساب الإعلاني المحدد أو الحساب غير مصرح به');
  let account:Record<string,any>={};
  let incomplete=false;const warnings:string[]=[];
  if(!query.identityOnly){
    try{const accountPayload=await snapGet(ADS_API,`/v1/adaccounts/${encodeURIComponent(accountId)}`,accessToken);
      const found=object(object(array(accountPayload?.adaccounts)[0]).adaccount||accountPayload?.adaccount);
      if(clean(found.id)===accountId)account=found;else incomplete=true;
    }catch{incomplete=true;}
  }
  async function pages(path:string,key:string,entity:string){
    const result:any[]=[];let next=path;
    for(let page=0;page<5&&next;page++){
      const payload=await snapGet(ADS_API,next,accessToken);
      if(!Array.isArray(payload?.[key]))throw new Error('سناب شات لم يرجع قائمة معرفات صالحة');
      for(const item of array(payload[key])){
        const status=clean(item?.sub_request_status).toUpperCase();
        if(status&&status!=='SUCCESS'){incomplete=true;continue;}
        const value=object(item?.[entity]);if(clean(value.id))result.push(value);
      }
      const link=clean(payload?.paging?.next_link||payload?.next_link);
      if(!link){next='';break;}
      try{const url=new URL(link,ADS_API);if(url.origin!==ADS_API)throw new Error('invalid paging origin');next=url.href;}catch{incomplete=true;next='';}
    }
    if(next){incomplete=true;warnings.push('لم يتم تحميل جميع صفحات سناب شات.');}return result;
  }
  const squads=(await pages(`/v1/campaigns/${encodeURIComponent(campaignId)}/adsquads`,'adsquads','adsquad'))
    .filter(g=>!clean(g.campaign_id)||clean(g.campaign_id)===campaignId);
  const adRows:any[]=[];
  for(let i=0;i<squads.length;i+=5){
    const batch=await Promise.allSettled(squads.slice(i,i+5).map(async g=>{
      const gid=clean(g.id);
      const rows=await pages(`/v1/adsquads/${encodeURIComponent(gid)}/ads`,'ads','ad');
      // The scoped endpoint itself establishes the parent if Snap omits the
      // redundant field. Reject an explicit contradictory parent.
      return rows.flatMap(ad=>{if(clean(ad.ad_squad_id)&&clean(ad.ad_squad_id)!==gid){incomplete=true;return [];}return [{...ad,ad_squad_id:gid}];});
    }));
    for(const r of batch){if(r.status==='fulfilled')adRows.push(...r.value);else incomplete=true;}
  }
  // Some accessible campaigns expose ads via campaign-wide listing even
  // when an individual group read is incomplete. Require the exact group.
  if(squads.some(g=>!adRows.some(ad=>clean(ad.ad_squad_id)===clean(g.id)))){
    try{const rows=await pages(`/v1/campaigns/${encodeURIComponent(campaignId)}/ads`,'ads','ad');
      for(const ad of rows)if(squads.some(g=>clean(g.id)===clean(ad.ad_squad_id))&&!adRows.some(old=>clean(old.id)===clean(ad.id)&&clean(old.ad_squad_id)===clean(ad.ad_squad_id)))adRows.push(ad);
    }catch{incomplete=true;}
  }
  const groups=squads.map(g=>({groupId:clean(g.id),groupName:clean(g.name)||clean(g.id),status:clean(g.status),adCount:0}));
  const groupById=new Map(groups.map(g=>[g.groupId,g]));
  const metric=(stats:any,k:string)=>stats[k]===null||stats[k]===undefined||stats[k]===''||!Number.isFinite(Number(stats[k]))?null:Number(stats[k]);
  const ads:any[]=[];
  // Bounded individual stats reads; keep identity for every returned ad even if reporting is incomplete.
  for(let i=0;i<adRows.length;i+=5){
    const batch=adRows.slice(i,i+5);
    ads.push(...await Promise.all(batch.map(async(ad,index)=>{
      const adId=clean(ad.id),groupId=clean(ad.ad_squad_id),group=groupById.get(groupId);
      if(group)group.adCount++;else {incomplete=true;return null;}
      let stats:Record<string,any>={};
      if(query.identityOnly){/* scheduled identity-only read */}
      else if(i+index<40){try{const payload=await snapGet(ADS_API,`/v1/ads/${encodeURIComponent(adId)}/stats`,accessToken,{granularity:'TOTAL',fields:'impressions,swipes,spend,video_views'});stats=object(object(object(array(payload?.total_stats)[0]).total_stat).stats);}catch{incomplete=true;}}
      else incomplete=true;
      const spend=metric(stats,'spend'),impressions=metric(stats,'impressions'),clicks=metric(stats,'swipes');
      return {adId,name:clean(ad.name)||adId,groupId,groupName:group.groupName,status:clean(ad.status),creativeId:clean(ad.creative_id),kind:'unknown',thumbnailUrl:'',mediaUrls:[],videoUrl:'',createdAt:clean(ad.created_at),updatedAt:clean(ad.updated_at),spend:spend===null?null:spend/1_000_000,impressions,clicks,reach:null,leads:null,results:null,resultLabel:'النتائج',videoViews:metric(stats,'video_views'),interactions:null,ctr:impressions&&clicks!==null?100*clicks/impressions:null,costPerResult:null};
    })));
  }
  if(incomplete)warnings.push('بعض مؤشرات أو تفاصيل سناب غير متاحة؛ القيم المفقودة ليست صفرًا.');
  warnings.push('معاينة الكرييتيف ورابط الوجهة غير متاحين في هذا المسار؛ استخدم الربط اليدوي الموثق عند الحاجة.');
  return {ok:true,platform:'snapchat',accountId,campaignId,currency:clean(account.currency),campaignName:clean(parent.name),objective:clean(parent.objective),period:{kind:'preset',preset:'maximum',lifetime:true},groups,ads:ads.filter(Boolean),warnings,incomplete};
}

/** Native Snapchat fallback when Windsor is not configured. No stats reads. */
export async function snapchatCatalogAccounts(sql:Sql,consume:(catalog:AccountCatalog)=>Promise<void>,canStart:()=>boolean){
  const {accessToken}=await snapAccess(sql),organizationId=await adsOrganizationId(accessToken);
  const payload=await snapGet(ADS_API,`/v1/organizations/${encodeURIComponent(organizationId)}/adaccounts`,accessToken);
  const accounts=array(payload?.adaccounts).map(item=>object(item?.adaccount));
  let errors=0,incomplete=Boolean(payload?.paging?.next_link||payload?.next_link);
  for(const account of rotateCatalogWork(accounts,a=>clean(a.id))){
    if(!canStart()){incomplete=true;break;}
    const accountId=clean(account.id);if(!accountId)continue;
    let next=`/v1/adaccounts/${encodeURIComponent(accountId)}/campaigns`;
    const campaigns:any[]=[];
    try{
      for(let page=0;page<5&&next;page++){
        const result=await snapGet(ADS_API,next,accessToken);
        campaigns.push(...array(result?.campaigns).map(item=>object(item?.campaign)));
        const link=clean(result?.paging?.next_link||result?.next_link);next='';
        if(link){const url=new URL(link,ADS_API);if(url.origin!==ADS_API){incomplete=true;break;}next=url.href;}
      }
      if(next)incomplete=true;
      for(const campaign of rotateCatalogWork(campaigns,c=>clean(c.id))){
        if(!canStart()){incomplete=true;break;}
        const campaignId=clean(campaign.id);if(!campaignId)continue;
        try{const details=await snapchatAdsCampaignDetails(sql,{accountId,campaignId,identityOnly:true});
          const catalog=catalogHierarchy([{accountId,id:campaignId,name:details.campaignName,objective:details.objective}],details.groups.map(g=>({...g,campaignId})),details.ads.map(a=>({...a,campaignId})));
          catalog.incomplete||=details.incomplete;await consume(catalog);incomplete||=catalog.incomplete;
        }catch{errors++;}
      }
    }catch{errors++;}
  }
  return {errors,incomplete};
}
