import crypto from "node:crypto";
import type { VercelRequest } from "@vercel/node";
import type { SessionUser } from "./_auth.js";
import { createDownloadUrl, headMediaObject } from "./_media-storage.js";
import {
  array, clean, clearConnection, consumeOAuthState, createOAuthState, decryptSecret,
  ensureDirectProviderConfigured, fetchJson, loadConnection, loadPost, object, publicPost, recordDirectEvent,
  saveConnection, updatePost, dbJson, type DirectPostRow, type Sql,
} from "./_direct-social.js";

// New, independent Meta app for direct Facebook Page + Instagram publishing,
// results and read-only ads. Uses META_DIRECT_APP_ID / META_DIRECT_APP_SECRET;
// the existing META_APP_ID connection under "ربط المنصات" is not read or changed.

export const META_VIDEO_TYPES = new Set(["video/mp4", "video/quicktime"]);
export const META_IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);
export const META_TARGETS = new Set(["facebook", "instagram"]);
const MAX_MEDIA_BYTES = 1024 * 1024 * 1024;

function graphVersion() { return clean(process.env.META_DIRECT_GRAPH_VERSION) || "v25.0"; }
function appSecret() { return clean(process.env.META_DIRECT_APP_SECRET); }
function proof(token: string) { return crypto.createHmac("sha256", appSecret()).update(token).digest("hex"); }

export function metaDirectScopes() {
  return clean(process.env.META_DIRECT_SCOPES || [
    "pages_show_list", "pages_read_engagement", "pages_manage_posts", "pages_read_user_content", "read_insights",
    "instagram_basic", "instagram_content_publish", "instagram_manage_insights", "business_management", "ads_read",
  ].join(",")).split(/[\s,]+/).filter(Boolean);
}

function metaErrorMessage(payload: any, status: number) {
  const error = object(payload?.error);
  const message = clean(error.error_user_msg || error.message || payload?.raw);
  const code = Number(error.code || 0);
  if (code === 190) return "انتهت صلاحية ربط Meta. أعد ربط الحساب.";
  if (code === 10 || code === 200) return `صلاحية Meta غير ممنوحة: ${message}`;
  if (code === 4 || code === 17 || code === 32 || code === 613) return "طلبات كثيرة على Meta في وقت قصير. انتظر قليلاً ثم حاول.";
  return message || `Meta ${status}`;
}

async function graph(method: "GET" | "POST", path: string, token: string, params: Record<string, unknown> = {}, host = "graph.facebook.com") {
  const url = new URL(`https://${host}/${graphVersion()}${path}`);
  const body = new URLSearchParams();
  const target = method === "GET" ? url.searchParams : body;
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    target.set(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  target.set("access_token", token);
  target.set("appsecret_proof", proof(token));
  const result = await fetchJson(url.toString(), method === "GET" ? { timeoutMs: 25000 } : {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, timeoutMs: 60000,
  });
  if (!result.ok || result.payload?.error) throw new Error(metaErrorMessage(result.payload, result.status));
  return result.payload as any;
}

export async function startMetaOAuth(sql: Sql, user: SessionUser, request: VercelRequest) {
  const config = ensureDirectProviderConfigured("meta", request);
  const state = await createOAuthState(sql, user, "meta", request);
  const url = new URL(`https://www.facebook.com/${graphVersion()}/dialog/oauth`);
  url.searchParams.set("client_id", clean(process.env.META_DIRECT_APP_ID));
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("response_type", "code");
  const configId = clean(process.env.META_DIRECT_CONFIG_ID);
  if (configId) {
    url.searchParams.set("config_id", configId);
    url.searchParams.set("override_default_response_type", "true");
  } else {
    url.searchParams.set("scope", metaDirectScopes().join(","));
    url.searchParams.set("auth_type", "rerequest");
  }
  await recordDirectEvent(sql, user, "meta", "oauth_started", "success", { redirectUri: config.redirectUri, configId: Boolean(configId) });
  return { ok: true, authorizationUrl: url.toString() };
}

async function exchangeCode(code: string, redirectUri: string) {
  const shortUrl = new URL(`https://graph.facebook.com/${graphVersion()}/oauth/access_token`);
  shortUrl.searchParams.set("client_id", clean(process.env.META_DIRECT_APP_ID));
  shortUrl.searchParams.set("client_secret", appSecret());
  shortUrl.searchParams.set("redirect_uri", redirectUri);
  shortUrl.searchParams.set("code", code);
  const short = await fetchJson(shortUrl.toString());
  if (!short.ok || !short.payload.access_token) throw new Error(metaErrorMessage(short.payload, short.status));
  const longUrl = new URL(`https://graph.facebook.com/${graphVersion()}/oauth/access_token`);
  longUrl.searchParams.set("grant_type", "fb_exchange_token");
  longUrl.searchParams.set("client_id", clean(process.env.META_DIRECT_APP_ID));
  longUrl.searchParams.set("client_secret", appSecret());
  longUrl.searchParams.set("fb_exchange_token", clean(short.payload.access_token));
  const long = await fetchJson(longUrl.toString());
  if (!long.ok || !long.payload.access_token) throw new Error(metaErrorMessage(long.payload, long.status));
  return { accessToken: clean(long.payload.access_token), expiresIn: Number(long.payload.expires_in || 0) };
}

type MetaPage = { id: string; name: string; accessToken: string; pictureUrl: string; igId: string; igUsername: string; igPictureUrl: string };

async function loadPages(userToken: string): Promise<MetaPage[]> {
  const pages: MetaPage[] = [];
  let after = "";
  for (let page = 0; page < 5; page += 1) {
    const payload = await graph("GET", "/me/accounts", userToken, {
      fields: "id,name,access_token,picture{url},instagram_business_account{id,username,profile_picture_url}", limit: "100", after,
    });
    for (const item of array(payload?.data)) {
      const ig = object(item.instagram_business_account);
      if (!clean(item.id) || !clean(item.access_token)) continue;
      pages.push({
        id: clean(item.id), name: clean(item.name), accessToken: clean(item.access_token),
        pictureUrl: clean(object(object(item.picture).data).url),
        igId: clean(ig.id), igUsername: clean(ig.username), igPictureUrl: clean(ig.profile_picture_url),
      });
    }
    after = clean(object(object(payload?.paging).cursors).after);
    if (!clean(object(payload?.paging).next) || !after) break;
  }
  return pages;
}

function publicPages(pages: MetaPage[]) {
  return pages.map(({ accessToken: _token, ...page }) => page);
}

async function applyPage(sql: Sql, user: SessionUser, userToken: string, userExpiresIn: number, account: { id: string; name: string }, page: MetaPage, pages: MetaPage[]) {
  await saveConnection(sql, user, "meta", {
    accountId: page.id,
    accountName: page.name,
    username: page.igUsername,
    avatarUrl: page.pictureUrl || page.igPictureUrl,
    profile: { pageId: page.id, pageName: page.name, igId: page.igId, igUsername: page.igUsername, igPictureUrl: page.igPictureUrl, userId: account.id, userName: account.name, pages: publicPages(pages) },
    scopes: [],
    accessToken: page.accessToken,
    refreshToken: userToken,
    tokenExpiresAt: null,
    refreshTokenExpiresAt: userExpiresIn > 0 ? new Date(Date.now() + userExpiresIn * 1000).toISOString() : null,
  });
  const permissions = await graph("GET", "/me/permissions", userToken).catch(() => ({ data: [] }));
  const granted = array(permissions?.data).filter((item) => clean(item.status) === "granted").map((item) => clean(item.permission));
  await sql`update marketing.direct_social_connections set scopes=${sql.json(dbJson(granted))} where provider='meta'`;
  return granted;
}

export async function completeMetaCallback(sql: Sql, user: SessionUser, request: VercelRequest) {
  const query = request.query || {};
  const { returnOrigin } = await consumeOAuthState(sql, user, "meta", clean(query.state));
  try {
    if (clean(query.error)) throw new Error(clean(query.error_description || query.error_message) || "تم إلغاء الربط من Meta");
    const code = clean(query.code);
    if (!code) throw new Error("لم يتم استلام كود التفويض من Meta");
    const config = ensureDirectProviderConfigured("meta", request);
    const token = await exchangeCode(code, config.redirectUri);
    const me = await graph("GET", "/me", token.accessToken, { fields: "id,name" });
    const pages = await loadPages(token.accessToken);
    if (!pages.length) throw new Error("لم يتم العثور على أي صفحة فيسبوك تديرها بهذا الحساب. تأكد من اختيار الصفحة أثناء الربط.");
    const preferred = pages.find((page) => page.igId) || pages[0];
    await applyPage(sql, user, token.accessToken, token.expiresIn, { id: clean(me.id), name: clean(me.name) }, preferred, pages);
    await recordDirectEvent(sql, user, "meta", "connected", "success", { pageId: preferred.id, igId: preferred.igId, pages: pages.length });
    const extra = pages.length > 1 ? " يمكنك تغيير الصفحة من صفحة النشر المباشر." : "";
    return { returnOrigin, status: "connected" as const, message: `تم ربط صفحة ${preferred.name}${preferred.igUsername ? ` وحساب إنستجرام @${preferred.igUsername}` : ""}.${extra}`, accountName: preferred.name };
  } catch (error: any) {
    await recordDirectEvent(sql, user, "meta", "connect_failed", "error", { message: clean(error?.message) });
    return { returnOrigin, status: "error" as const, message: clean(error?.message) || "تعذر ربط Meta" };
  }
}

async function metaAccess(sql: Sql) {
  const row = await loadConnection(sql, "meta");
  if (!row?.connected || !row.access_token_encrypted) throw new Error("حساب Meta غير مربوط في النشر المباشر");
  const profile = object(row.profile);
  return {
    row,
    pageToken: decryptSecret(row.access_token_encrypted),
    userToken: decryptSecret(row.refresh_token_encrypted),
    pageId: clean(profile.pageId || row.account_id),
    igId: clean(profile.igId),
    igUsername: clean(profile.igUsername),
  };
}

export async function selectMetaPage(sql: Sql, user: SessionUser, pageId: unknown) {
  const { userToken, row } = await metaAccess(sql);
  if (!userToken) throw new Error("أعد ربط Meta لتغيير الصفحة");
  const pages = await loadPages(userToken);
  const page = pages.find((item) => item.id === clean(pageId));
  if (!page) throw new Error("الصفحة المختارة غير متاحة لهذا الحساب");
  const profile = object(row.profile);
  const expires = row.refresh_token_expires_at ? Math.max(0, Math.floor((new Date(String(row.refresh_token_expires_at)).getTime() - Date.now()) / 1000)) : 0;
  await applyPage(sql, user, userToken, expires, { id: clean(profile.userId), name: clean(profile.userName) }, page, pages);
  await recordDirectEvent(sql, user, "meta", "page_selected", "success", { pageId: page.id, igId: page.igId });
  return { ok: true };
}

export function metaPublicProfile(row: any) {
  const profile = object(row?.profile);
  return {
    pageId: clean(profile.pageId), pageName: clean(profile.pageName), igId: clean(profile.igId), igUsername: clean(profile.igUsername),
    pages: array(profile.pages).map((page) => ({ id: clean(page.id), name: clean(page.name), igUsername: clean(page.igUsername) })),
  };
}

export type MetaPublishInput = { targets: Array<"facebook" | "instagram">; caption: string; title: string };

export function normalizeMetaPublishInput(body: Record<string, any>, mediaType: string): MetaPublishInput {
  const targets = [...new Set(array(body.targets).map(clean))].filter((target) => META_TARGETS.has(target)) as MetaPublishInput["targets"];
  if (!targets.length) throw new Error("اختر فيسبوك أو إنستجرام أو الاثنين");
  const isVideo = META_VIDEO_TYPES.has(mediaType);
  if (!isVideo && !META_IMAGE_TYPES.has(mediaType)) throw new Error("صيغة الملف غير مدعومة (MP4/MOV أو JPG/PNG)");
  if (targets.includes("instagram") && !isVideo && mediaType !== "image/jpeg") throw new Error("إنستجرام يقبل الصور بصيغة JPG فقط");
  if (body.consent !== true) throw new Error("أكد مراجعة المحتوى قبل النشر");
  return { targets, caption: clean(body.caption).slice(0, 2200), title: clean(body.title).slice(0, 255) };
}

async function cloneDraftForTarget(sql: Sql, post: DirectPostRow, kind: string) {
  const [row] = await sql<DirectPostRow[]>`
    insert into marketing.direct_social_posts(provider,kind,status,title,settings,media_key,media_name,media_type,media_size,duration_sec,created_by)
    values('meta',${kind},'draft',${post.title},${sql.json(dbJson(post.settings))},${post.media_key},${post.media_name},${post.media_type},${post.media_size},${post.duration_sec},${post.created_by})
    returning *
  `;
  return row;
}

export async function startMetaPublish(sql: Sql, user: SessionUser, post: DirectPostRow, input: MetaPublishInput) {
  if (post.status !== "draft") throw new Error("هذا المنشور تم إرساله مسبقًا");
  const access = await metaAccess(sql);
  if (input.targets.includes("instagram") && !access.igId) throw new Error("الصفحة المربوطة ليس لها حساب إنستجرام احترافي مرتبط");
  const head = await headMediaObject(post.media_key);
  if (!head.exists || head.size <= 0) throw new Error("الملف غير موجود في التخزين. ارفعه من جديد.");
  if (head.size > MAX_MEDIA_BYTES) throw new Error("حجم الملف أكبر من 1GB");
  const mediaType = clean(post.media_type).toLowerCase();
  const isVideo = META_VIDEO_TYPES.has(mediaType);
  const duration = Number(post.duration_sec || 0);
  if (isVideo && input.targets.includes("instagram") && duration && (duration < 3 || duration > 900)) throw new Error("مدة فيديو إنستجرام (Reels) يجب أن تكون بين 3 ثوانٍ و15 دقيقة");
  // Meta servers fetch the file directly from a time-limited private R2 link.
  const mediaUrl = createDownloadUrl(post.media_key, 24 * 60 * 60);
  const results: any[] = [];
  for (const [index, target] of input.targets.entries()) {
    const kind = `${target}_${isVideo ? (target === "instagram" ? "reel" : "video") : "photo"}`;
    const row = index === 0 ? post : await cloneDraftForTarget(sql, post, kind);
    await sql`
      update marketing.direct_social_posts set kind=${kind},title=${input.caption || input.title || null},media_size=${head.size},
        settings=${sql.json({ ...object(post.settings), target, caption: input.caption, title: input.title, pageId: access.pageId, igId: access.igId })},updated_at=now()
      where id=${row.id}::uuid
    `;
    try {
      if (target === "facebook") {
        if (isVideo) {
          const payload = await graph("POST", `/${access.pageId}/videos`, access.pageToken, { file_url: mediaUrl, description: input.caption, title: input.title || undefined, published: "true" }, "graph-video.facebook.com");
          await updatePost(sql, row.id, { status: "processing", providerStatus: "UPLOADED", externalId: clean(payload.id), error: null, progressPercent: 100 });
        } else {
          const payload = await graph("POST", `/${access.pageId}/photos`, access.pageToken, { url: mediaUrl, caption: input.caption, published: "true" });
          const postId = clean(payload.post_id || payload.id);
          await updatePost(sql, row.id, { status: "published", providerStatus: "PUBLISHED", externalId: clean(payload.id), externalPostId: postId, externalUrl: postId ? `https://www.facebook.com/${postId}` : null, published: true, error: null, progressPercent: 100 });
        }
      } else {
        const payload = await graph("POST", `/${access.igId}/media`, access.pageToken, isVideo
          ? { media_type: "REELS", video_url: mediaUrl, caption: input.caption, share_to_feed: "true" }
          : { image_url: mediaUrl, caption: input.caption });
        await updatePost(sql, row.id, { status: "processing", providerStatus: "IN_PROGRESS", externalId: clean(payload.id), error: null, progressPercent: 100 });
      }
      await recordDirectEvent(sql, user, "meta", "publish_started", "success", { postId: row.id, target, kind });
    } catch (error: any) {
      await updatePost(sql, row.id, { status: "failed", error: clean(error?.message), providerStatus: "CREATE_FAILED" });
      await recordDirectEvent(sql, user, "meta", "publish_failed", "error", { postId: row.id, target, message: clean(error?.message) });
    }
    results.push(publicPost(await loadPost(sql, "meta", row.id)));
  }
  return { ok: true, posts: results, done: true };
}

export async function refreshMetaPostStatus(sql: Sql, postId: string) {
  const post = await loadPost(sql, "meta", postId);
  if (post.status !== "processing" || !post.external_id) return { ok: true, post: publicPost(post) };
  const access = await metaAccess(sql);
  const settings = object(post.settings);
  if (clean(settings.target) === "facebook") {
    const video = await graph("GET", `/${post.external_id}`, access.pageToken, { fields: "status,permalink_url,post_id" });
    const status = object(video.status);
    const videoStatus = clean(status.video_status).toLowerCase();
    if (videoStatus === "ready") {
      const permalink = clean(video.permalink_url);
      await updatePost(sql, postId, { status: "published", providerStatus: "READY", published: true, externalPostId: clean(video.post_id) || null, externalUrl: permalink ? (permalink.startsWith("http") ? permalink : `https://www.facebook.com${permalink}`) : null });
    } else if (videoStatus === "error") {
      await updatePost(sql, postId, { status: "failed", providerStatus: "ERROR", error: clean(object(array(object(status.processing_phase).errors)[0]).message) || "فشلت معالجة الفيديو على فيسبوك" });
    } else if (videoStatus) {
      await updatePost(sql, postId, { providerStatus: videoStatus.toUpperCase() });
    }
  } else {
    const container = await graph("GET", `/${post.external_id}`, access.pageToken, { fields: "status_code,status" });
    const code = clean(container.status_code).toUpperCase();
    if (code === "FINISHED") {
      const published = await graph("POST", `/${access.igId}/media_publish`, access.pageToken, { creation_id: post.external_id });
      const mediaId = clean(published.id);
      const media = mediaId ? await graph("GET", `/${mediaId}`, access.pageToken, { fields: "permalink" }).catch(() => ({})) : {};
      await updatePost(sql, postId, { status: "published", providerStatus: "PUBLISHED", published: true, externalPostId: mediaId || null, externalUrl: clean((media as any).permalink) || null });
    } else if (code === "ERROR" || code === "EXPIRED") {
      await updatePost(sql, postId, { status: "failed", providerStatus: code, error: clean(container.status) || "رفض إنستجرام معالجة الملف" });
    } else if (code === "PUBLISHED") {
      await updatePost(sql, postId, { status: "published", providerStatus: code, published: true });
    } else if (code) {
      await updatePost(sql, postId, { providerStatus: code });
    }
  }
  return { ok: true, post: publicPost(await loadPost(sql, "meta", postId)) };
}

export async function metaOverview(sql: Sql) {
  const access = await metaAccess(sql);
  const errors: string[] = [];
  const safe = async <T,>(label: string, work: () => Promise<T>, fallback: T) => {
    try { return await work(); } catch (error: any) { errors.push(`${label}: ${clean(error?.message)}`); return fallback; }
  };
  const page = await safe("بيانات الصفحة", () => graph("GET", `/${access.pageId}`, access.pageToken, { fields: "id,name,followers_count,fan_count,link,picture{url}" }), {} as any);
  const facebookPosts = await safe("منشورات فيسبوك", async () => array((await graph("GET", `/${access.pageId}/published_posts`, access.pageToken, {
    fields: "id,message,created_time,permalink_url,full_picture,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares", limit: "15",
  }))?.data).map((item) => ({
    id: clean(item.id), text: clean(item.message), createdAtIso: clean(item.created_time), url: clean(item.permalink_url), imageUrl: clean(item.full_picture),
    reactions: Number(object(object(item.reactions).summary).total_count || 0), comments: Number(object(object(item.comments).summary).total_count || 0), shares: Number(object(item.shares).count || 0),
  })), [] as any[]);
  let instagram: any = null;
  let instagramMedia: any[] = [];
  if (access.igId) {
    instagram = await safe("حساب إنستجرام", () => graph("GET", `/${access.igId}`, access.pageToken, { fields: "id,username,followers_count,follows_count,media_count,profile_picture_url" }), null);
    instagramMedia = await safe("منشورات إنستجرام", async () => array((await graph("GET", `/${access.igId}/media`, access.pageToken, {
      fields: "id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,thumbnail_url,media_url", limit: "15",
    }))?.data).map((item) => ({
      id: clean(item.id), text: clean(item.caption), type: clean(item.media_product_type || item.media_type), url: clean(item.permalink), createdAtIso: clean(item.timestamp),
      imageUrl: clean(item.thumbnail_url || item.media_url), likes: Number(item.like_count || 0), comments: Number(item.comments_count || 0), views: null as number | null, reach: null as number | null, saved: null as number | null, shares: null as number | null,
    })), [] as any[]);
    await Promise.all(instagramMedia.slice(0, 10).map(async (media) => {
      try {
        const insights = await graph("GET", `/${media.id}/insights`, access.pageToken, { metric: "reach,views,saved,shares" });
        for (const metric of array(insights?.data)) {
          const value = Number(object(array(metric.values)[0]).value ?? metric.total_value?.value);
          if (!Number.isFinite(value)) continue;
          if (metric.name === "reach") media.reach = value;
          if (metric.name === "views") media.views = value;
          if (metric.name === "saved") media.saved = value;
          if (metric.name === "shares") media.shares = value;
        }
      } catch { /* insights are optional per media */ }
    }));
  }
  return {
    ok: true,
    page: { id: clean(page.id) || access.pageId, name: clean(page.name), followers: page.followers_count ?? null, likes: page.fan_count ?? null, url: clean(page.link), pictureUrl: clean(object(object(page.picture).data).url) },
    instagram: instagram ? { id: clean(instagram.id), username: clean(instagram.username), followers: instagram.followers_count ?? null, following: instagram.follows_count ?? null, mediaCount: instagram.media_count ?? null, pictureUrl: clean(instagram.profile_picture_url) } : null,
    facebookPosts,
    instagramMedia,
    errors,
  };
}

export async function metaAdsOverview(sql: Sql, adAccountId?: string, datePreset = "last_30d") {
  const access = await metaAccess(sql);
  if (!access.userToken) throw new Error("أعد ربط Meta لقراءة الحسابات الإعلانية");
  const preset = ["today", "yesterday", "last_7d", "last_14d", "last_30d", "last_90d", "this_month", "last_month", "maximum"].includes(datePreset) ? datePreset : "last_30d";
  const accountsPayload = await graph("GET", "/me/adaccounts", access.userToken, { fields: "id,account_id,name,currency,account_status,timezone_name", limit: "50" });
  const accounts = array(accountsPayload?.data).map((item) => ({ id: clean(item.id), name: clean(item.name), currency: clean(item.currency), status: Number(item.account_status || 0), timezone: clean(item.timezone_name) }));
  const selected = accounts.find((account) => account.id === clean(adAccountId)) || accounts[0];
  if (!selected) return { ok: true, accounts, campaigns: [] as any[], datePreset: preset };
  const campaignsPayload = await graph("GET", `/${selected.id}/campaigns`, access.userToken, {
    fields: `id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time,insights.date_preset(${preset}){impressions,reach,clicks,spend,ctr,cpm,actions}`,
    limit: "25",
  });
  const campaigns = array(campaignsPayload?.data).map((item) => {
    const insight = object(array(object(item.insights).data)[0]);
    const actions = array(insight.actions);
    const action = (type: string) => Number(object(actions.find((entry) => clean(entry.action_type) === type)).value || 0);
    return {
      id: clean(item.id), name: clean(item.name), status: clean(item.effective_status || item.status), objective: clean(item.objective),
      dailyBudget: item.daily_budget == null ? null : Number(item.daily_budget) / 100,
      lifetimeBudget: item.lifetime_budget == null ? null : Number(item.lifetime_budget) / 100,
      startTime: clean(item.start_time), stopTime: clean(item.stop_time),
      impressions: Number(insight.impressions || 0), reach: Number(insight.reach || 0), clicks: Number(insight.clicks || 0),
      spend: Number(insight.spend || 0), ctr: Number(insight.ctr || 0), cpm: Number(insight.cpm || 0),
      leads: action("lead") || action("onsite_conversion.lead_grouped"),
      messages: action("onsite_conversion.messaging_conversation_started_7d"),
    };
  });
  return { ok: true, accounts, selectedAccountId: selected.id, currency: selected.currency, campaigns, datePreset: preset };
}

export async function disconnectMeta(sql: Sql, user: SessionUser) {
  const row = await loadConnection(sql, "meta");
  if (row?.refresh_token_encrypted) {
    try {
      const userToken = decryptSecret(row.refresh_token_encrypted);
      await graph("POST", "/me/permissions", userToken, { method: "delete" });
    } catch { /* local disconnect must still succeed */ }
  }
  await clearConnection(sql, "meta");
  await recordDirectEvent(sql, user, "meta", "disconnected", "success");
  return { ok: true };
}

// Meta data-deletion callback (signed_request). Removes the stored connection when the
// Facebook user who connected removes the app, and returns a confirmation code.
export async function handleMetaDataDeletion(sql: Sql, signedRequest: string, origin: string) {
  const [encodedSig, payloadPart] = clean(signedRequest).split(".");
  if (!encodedSig || !payloadPart) throw new Error("signed_request غير صالح");
  const expected = crypto.createHmac("sha256", appSecret()).update(payloadPart).digest();
  const actual = Buffer.from(encodedSig.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw new Error("توقيع signed_request غير صحيح");
  const data = object(JSON.parse(Buffer.from(payloadPart.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")));
  const userId = clean(data.user_id);
  const row = await loadConnection(sql, "meta");
  if (row && clean(object(row.profile).userId) === userId) await clearConnection(sql, "meta");
  const code = crypto.randomBytes(8).toString("hex");
  await recordDirectEvent(sql, null, "meta", "data_deletion", "success", { code, userIdHash: crypto.createHash("sha256").update(userId).digest("hex") });
  return { url: `${origin}/data-deletion?code=${code}`, confirmation_code: code };
}

