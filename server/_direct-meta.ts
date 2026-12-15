import crypto from "node:crypto";
import { catalogHierarchy, rotateCatalogWork, catalogId, type AccountCatalog } from "./_ad-catalog-normalize.js";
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

export type MetaPublishFormat = "post" | "story";
export type MetaPublishInput = { targets: Array<"facebook" | "instagram">; format: MetaPublishFormat; caption: string; title: string };

export function normalizeMetaPublishInput(body: Record<string, any>, mediaType: string): MetaPublishInput {
  const targets = [...new Set(array(body.targets).map(clean))].filter((target) => META_TARGETS.has(target)) as MetaPublishInput["targets"];
  if (!targets.length) throw new Error("اختر فيسبوك أو إنستجرام أو الاثنين");
  const format: MetaPublishFormat = clean(body.format) === "story" ? "story" : "post";
  const isVideo = META_VIDEO_TYPES.has(mediaType);
  if (!isVideo && !META_IMAGE_TYPES.has(mediaType)) throw new Error("صيغة الملف غير مدعومة (MP4/MOV أو JPG/PNG)");
  if (targets.includes("instagram") && !isVideo && mediaType !== "image/jpeg") throw new Error("إنستجرام يقبل الصور بصيغة JPG فقط");
  if (body.consent !== true) throw new Error("أكد مراجعة المحتوى قبل النشر");
  // Stories carry no caption on either platform.
  return { targets, format, caption: format === "story" ? "" : clean(body.caption).slice(0, 2200), title: format === "story" ? "" : clean(body.title).slice(0, 255) };
}

async function cloneDraftForTarget(sql: Sql, post: DirectPostRow, kind: string) {
  const [row] = await sql<DirectPostRow[]>`
    insert into marketing.direct_social_posts(provider,kind,status,title,settings,media_key,media_name,media_type,media_size,duration_sec,created_by)
    values('meta',${kind},'draft',${post.title},${sql.json(dbJson(post.settings))},${post.media_key},${post.media_name},${post.media_type},${post.media_size},${post.duration_sec},${post.created_by})
    returning *
  `;
  return row;
}

// Facebook Page stories: photos go through an unpublished photo + /photo_stories;
// videos use the three-phase /video_stories flow with Meta pulling the file by URL.
async function publishFacebookStory(sql: Sql, postId: string, access: { pageId: string; pageToken: string }, mediaUrl: string, isVideo: boolean) {
  if (!isVideo) {
    const photo = await graph("POST", `/${access.pageId}/photos`, access.pageToken, { url: mediaUrl, published: "false" });
    const photoId = clean(photo.id);
    if (!photoId) throw new Error("لم يرجع فيسبوك معرف الصورة");
    const storyPayload = await graph("POST", `/${access.pageId}/photo_stories`, access.pageToken, { photo_id: photoId });
    const storyId = clean(storyPayload.post_id || storyPayload.id);
    await updatePost(sql, postId, { status: "published", providerStatus: "PUBLISHED", externalId: photoId, externalPostId: storyId || null, externalUrl: `https://www.facebook.com/stories/${access.pageId}`, published: true, error: null, progressPercent: 100 });
    return;
  }
  const start = await graph("POST", `/${access.pageId}/video_stories`, access.pageToken, { upload_phase: "start" });
  const videoId = clean(start.video_id);
  const uploadUrl = clean(start.upload_url);
  if (!videoId || !uploadUrl) throw new Error("لم يبدأ فيسبوك رفع فيديو الستوري");
  const upload = await fetchJson(uploadUrl, { method: "POST", headers: { Authorization: `OAuth ${access.pageToken}`, file_url: mediaUrl }, timeoutMs: 60000 });
  if (!upload.ok || upload.payload?.success === false || upload.payload?.error) throw new Error(metaErrorMessage(upload.payload, upload.status));
  const finish = await graph("POST", `/${access.pageId}/video_stories`, access.pageToken, { upload_phase: "finish", video_id: videoId });
  const storyId = clean(finish.post_id);
  await updatePost(sql, postId, { status: "processing", providerStatus: "UPLOADED", externalId: videoId, externalPostId: storyId || null, externalUrl: `https://www.facebook.com/stories/${access.pageId}`, error: null, progressPercent: 100 });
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
  const story = input.format === "story";
  if (isVideo && duration) {
    if (story && (duration < 3 || duration > 60)) throw new Error("مدة فيديو الستوري يجب أن تكون بين 3 و60 ثانية");
    if (!story && input.targets.includes("instagram") && (duration < 3 || duration > 900)) throw new Error("مدة فيديو إنستجرام (Reels) يجب أن تكون بين 3 ثوانٍ و15 دقيقة");
  }
  // Meta servers fetch the file directly from a time-limited private R2 link.
  const mediaUrl = createDownloadUrl(post.media_key, 24 * 60 * 60);
  const results: any[] = [];
  for (const [index, target] of input.targets.entries()) {
    const kind = story
      ? `${target}_story_${isVideo ? "video" : "photo"}`
      : `${target}_${isVideo ? (target === "instagram" ? "reel" : "video") : "photo"}`;
    const row = index === 0 ? post : await cloneDraftForTarget(sql, post, kind);
    await sql`
      update marketing.direct_social_posts set kind=${kind},title=${input.caption || input.title || (story ? "ستوري" : null)},media_size=${head.size},
        settings=${sql.json({ ...object(post.settings), target, format: input.format, caption: input.caption, title: input.title, pageId: access.pageId, igId: access.igId })},updated_at=now()
      where id=${row.id}::uuid
    `;
    try {
      if (target === "facebook" && story) await publishFacebookStory(sql, row.id, access, mediaUrl, isVideo);
      else if (target === "facebook") {
        if (isVideo) {
          const payload = await graph("POST", `/${access.pageId}/videos`, access.pageToken, { file_url: mediaUrl, description: input.caption, title: input.title || undefined, published: "true" }, "graph-video.facebook.com");
          await updatePost(sql, row.id, { status: "processing", providerStatus: "UPLOADED", externalId: clean(payload.id), error: null, progressPercent: 100 });
        } else {
          const payload = await graph("POST", `/${access.pageId}/photos`, access.pageToken, { url: mediaUrl, caption: input.caption, published: "true" });
          const postId = clean(payload.post_id || payload.id);
          await updatePost(sql, row.id, { status: "published", providerStatus: "PUBLISHED", externalId: clean(payload.id), externalPostId: postId, externalUrl: postId ? `https://www.facebook.com/${postId}` : null, published: true, error: null, progressPercent: 100 });
        }
      } else {
        const params = story
          ? (isVideo ? { media_type: "STORIES", video_url: mediaUrl } : { media_type: "STORIES", image_url: mediaUrl })
          : (isVideo ? { media_type: "REELS", video_url: mediaUrl, caption: input.caption, share_to_feed: "true" } : { image_url: mediaUrl, caption: input.caption });
        const payload = await graph("POST", `/${access.igId}/media`, access.pageToken, params);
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
      const isStory = clean(settings.format) === "story";
      await updatePost(sql, postId, {
        status: "published", providerStatus: "READY", published: true,
        externalPostId: (isStory ? clean(post.external_post_id) : clean(video.post_id)) || null,
        externalUrl: isStory ? clean(post.external_url) || null : permalink ? (permalink.startsWith("http") ? permalink : `https://www.facebook.com${permalink}`) : null,
      });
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
    views: null as number | null, reach: null as number | null, saved: null as number | null,
  })), [] as any[]);
  // Facebook post views/reach come from the post insights. Meta renamed these metrics, so each name is tried on its own and the first one
  // that answers is used; an unknown value stays null (shown as «—»), never zero. Facebook exposes no «saves» number for page posts.
  await Promise.all(facebookPosts.slice(0, 10).map(async (post) => {
    const wanted: [string, "views" | "reach"][] = [["post_media_view", "views"], ["post_impressions", "views"], ["post_total_media_view_unique", "reach"], ["post_impressions_unique", "reach"]];
    for (const [metric, key] of wanted) {
      if (post[key] !== null) continue;
      try {
        const insights = await graph("GET", `/${post.id}/insights`, access.pageToken, { metric });
        const entry = array(insights?.data)[0];
        const value = Number(object(array(entry?.values)[0]).value ?? entry?.total_value?.value);
        if (Number.isFinite(value)) post[key] = value;
      } catch { /* this metric is not available for this post */ }
    }
  }));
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

const META_AD_PRESETS = ["today", "yesterday", "last_7d", "last_14d", "last_30d", "last_90d", "this_month", "last_month", "this_year", "maximum"];
const META_ACCOUNT_STATUS: Record<number, string> = {
  1: "نشط", 2: "معطّل", 3: "غير مسدد", 7: "قيد المراجعة", 8: "قيد التسوية", 9: "فترة سماح", 100: "قيد الإغلاق", 101: "مغلق", 201: "نشط", 202: "مغلق",
};
const META_PAGE_LIMIT = 30; // safety cap on followed pages per list (30 x 100 rows)

// Follows Graph cursor paging so lists are never cut at the first page.
async function graphAll(path: string, token: string, params: Record<string, unknown>) {
  const rows: any[] = [];
  let after = "";
  for (let page = 0; page < META_PAGE_LIMIT; page += 1) {
    const payload = await graph("GET", path, token, { ...params, limit: "100", ...(after ? { after } : {}) });
    rows.push(...array(payload?.data));
    const next = clean(object(object(payload?.paging).cursors).after);
    if (!payload?.paging?.next || !next || next === after) break;
    after = next;
  }
  return rows;
}

function actionValue(list: unknown, ...types: string[]) {
  const entries = array(list);
  for (const type of types) {
    const found = entries.find((entry) => clean(object(entry).action_type) === type);
    if (found) return Number(object(found).value || 0);
  }
  return 0;
}

// The "result" Meta Ads Manager shows depends on the campaign objective.
function campaignResult(objective: string, metrics: { leads: number; messages: number; linkClicks: number; reach: number; videoViews: number; engagement: number; purchases: number }) {
  const goal = objective.toUpperCase();
  if (["OUTCOME_LEADS", "LEAD_GENERATION"].includes(goal)) return { label: "عملاء محتملون", value: metrics.leads || metrics.messages };
  if (goal === "MESSAGES") return { label: "محادثات", value: metrics.messages };
  if (["OUTCOME_SALES", "CONVERSIONS", "PRODUCT_CATALOG_SALES"].includes(goal)) return metrics.purchases ? { label: "مشتريات", value: metrics.purchases } : metrics.leads ? { label: "عملاء محتملون", value: metrics.leads } : { label: "محادثات", value: metrics.messages };
  if (["OUTCOME_TRAFFIC", "LINK_CLICKS"].includes(goal)) return { label: "نقرات الرابط", value: metrics.linkClicks };
  if (["OUTCOME_AWARENESS", "REACH", "BRAND_AWARENESS"].includes(goal)) return { label: "الوصول", value: metrics.reach };
  if (goal === "VIDEO_VIEWS") return { label: "مشاهدات الفيديو", value: metrics.videoViews };
  if (["OUTCOME_ENGAGEMENT", "POST_ENGAGEMENT", "PAGE_LIKES", "EVENT_RESPONSES"].includes(goal)) return metrics.messages ? { label: "محادثات", value: metrics.messages } : { label: "تفاعلات", value: metrics.engagement };
  if (metrics.leads) return { label: "عملاء محتملون", value: metrics.leads };
  if (metrics.messages) return { label: "محادثات", value: metrics.messages };
  return { label: "نقرات الرابط", value: metrics.linkClicks };
}

function insightMetrics(insight: Record<string, any>) {
  const actions = insight.actions;
  const metrics = {
    impressions: Number(insight.impressions || 0), reach: Number(insight.reach || 0), frequency: Number(insight.frequency || 0),
    clicks: Number(insight.clicks || 0), linkClicks: Number(insight.inline_link_clicks || 0), spend: Number(insight.spend || 0),
    ctr: Number(insight.ctr || 0), cpm: Number(insight.cpm || 0), cpc: Number(insight.cpc || 0),
    leads: actionValue(actions, "lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead"),
    messages: actionValue(actions, "onsite_conversion.messaging_conversation_started_7d"),
    videoViews: actionValue(actions, "video_view"),
    engagement: actionValue(actions, "post_engagement", "page_engagement"),
    purchases: actionValue(actions, "purchase", "offsite_conversion.fb_pixel_purchase", "omni_purchase"),
  };
  return metrics;
}

const INSIGHT_FIELDS = "impressions,reach,frequency,clicks,inline_link_clicks,spend,ctr,cpm,cpc,actions";

export type MetaAdsQuery = { adAccountId?: string; datePreset?: string; since?: string; until?: string };

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function metaTimeParams(query: MetaAdsQuery) {
  const since = clean(query.since);
  const until = clean(query.until);
  if (since || until) {
    if (!ISO_DAY.test(since) || !ISO_DAY.test(until)) throw new Error("حدد تاريخ البداية والنهاية بصيغة صحيحة");
    if (since > until) throw new Error("تاريخ البداية بعد تاريخ النهاية");
    return { params: { time_range: { since, until } }, period: { kind: "range", since, until } };
  }
  const preset = META_AD_PRESETS.includes(clean(query.datePreset)) ? clean(query.datePreset) : "last_30d";
  return { params: { date_preset: preset }, period: { kind: "preset", preset } };
}

type MetaAdAccount = { id: string; accountId: string; name: string; currency: string; status: number; statusLabel: string; active: boolean; business: string; timezone: string; lifetimeSpend: number };

async function loadAccountCampaigns(token: string, account: MetaAdAccount, timeParams: Record<string, unknown>) {
  const [campaignRows, insightRows, accountInsight] = await Promise.all([
    graphAll(`/${account.id}/campaigns`, token, { fields: "id,name,status,effective_status,objective,daily_budget,lifetime_budget,budget_remaining,start_time,stop_time,created_time,updated_time" }),
    graphAll(`/${account.id}/insights`, token, { level: "campaign", ...timeParams, fields: `campaign_id,${INSIGHT_FIELDS}` }),
    graph("GET", `/${account.id}/insights`, token, { level: "account", ...timeParams, fields: INSIGHT_FIELDS }),
  ]);
  const insightsByCampaign = new Map(insightRows.map((row) => [clean(row.campaign_id), object(row)]));
  const campaigns = campaignRows.map((item) => {
    const objective = clean(item.objective);
    const metrics = insightMetrics(object(insightsByCampaign.get(clean(item.id))));
    const result = campaignResult(objective, metrics);
    return {
      id: clean(item.id), name: clean(item.name), status: clean(item.effective_status || item.status), objective,
      accountId: account.id, accountName: account.name, currency: account.currency,
      dailyBudget: item.daily_budget == null ? null : Number(item.daily_budget) / 100,
      lifetimeBudget: item.lifetime_budget == null ? null : Number(item.lifetime_budget) / 100,
      startTime: clean(item.start_time), stopTime: clean(item.stop_time), updatedTime: clean(item.updated_time),
      ...metrics,
      resultLabel: result.label, results: result.value,
      costPerResult: result.value > 0 ? metrics.spend / result.value : null,
      hasDelivery: insightsByCampaign.has(clean(item.id)),
    };
  });
  return { campaigns, totals: insightMetrics(object(array(object(accountInsight).data)[0])) };
}

// Runs per-account loads a few at a time so many ad accounts stay inside the Graph rate limits.
async function mapLimited<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  }));
  return results;
}

export async function metaAdsOverview(sql: Sql, query: MetaAdsQuery = {}) {
  const access = await metaAccess(sql);
  if (!access.userToken) throw new Error("أعد ربط Meta لقراءة الحسابات الإعلانية");
  const time = metaTimeParams(query);
  const accountRows = await graphAll("/me/adaccounts", access.userToken, { fields: "id,account_id,name,currency,account_status,timezone_name,amount_spent,business{name}" });
  const accounts: MetaAdAccount[] = accountRows.map((item) => {
    const status = Number(item.account_status || 0);
    return {
      id: clean(item.id), accountId: clean(item.account_id), name: clean(item.name) || clean(item.account_id), currency: clean(item.currency),
      status, statusLabel: META_ACCOUNT_STATUS[status] || String(status || "—"), active: status === 1 || status === 201,
      business: clean(object(item.business).name), timezone: clean(item.timezone_name),
      lifetimeSpend: Number(item.amount_spent || 0) / 100,
    };
  });
  accounts.sort((a, b) => Number(b.active) - Number(a.active) || b.lifetimeSpend - a.lifetimeSpend || a.name.localeCompare(b.name));
  const requested = clean(query.adAccountId) || "all";
  const scope = requested === "all" ? accounts : accounts.filter((account) => account.id === requested);
  if (!scope.length) return { ok: true, accounts, selectedAccountId: requested, campaigns: [] as any[], totals: [] as any[], accountErrors: [] as any[], period: time.period };

  const accountErrors: Array<{ accountId: string; accountName: string; error: string }> = [];
  const loaded = await mapLimited(scope, 4, async (account) => {
    try { return { account, ...(await loadAccountCampaigns(access.userToken, account, time.params)) }; } catch (failure: any) {
      accountErrors.push({ accountId: account.id, accountName: account.name, error: clean(failure?.message) || "تعذر القراءة" });
      return null;
    }
  });
  const campaigns = loaded.flatMap((entry) => entry?.campaigns || []);
  const statusRank = (status: string) => (status === "ACTIVE" ? 0 : status.includes("PAUSED") ? 2 : 1);
  campaigns.sort((a, b) => statusRank(a.status) - statusRank(b.status) || b.spend - a.spend || b.updatedTime.localeCompare(a.updatedTime));

  // Money cannot be added across currencies, so totals are grouped by account currency.
  const byCurrency = new Map<string, any>();
  for (const entry of loaded) {
    if (!entry) continue;
    const key = entry.account.currency || "—";
    const bucket = byCurrency.get(key) || { currency: key, accounts: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, spend: 0, leads: 0, messages: 0, videoViews: 0, engagement: 0, purchases: 0, campaigns: 0, activeCampaigns: 0, deliveredCampaigns: 0 };
    bucket.accounts += 1;
    for (const field of ["impressions", "reach", "clicks", "linkClicks", "spend", "leads", "messages", "videoViews", "engagement", "purchases"]) bucket[field] += Number((entry.totals as any)[field] || 0);
    bucket.campaigns += entry.campaigns.length;
    bucket.activeCampaigns += entry.campaigns.filter((campaign) => campaign.status === "ACTIVE").length;
    bucket.deliveredCampaigns += entry.campaigns.filter((campaign) => campaign.hasDelivery).length;
    byCurrency.set(key, bucket);
  }
  const totals = [...byCurrency.values()].map((bucket) => ({
    ...bucket,
    ctr: bucket.impressions ? (bucket.clicks / bucket.impressions) * 100 : 0,
    cpm: bucket.impressions ? (bucket.spend / bucket.impressions) * 1000 : 0,
    reachIsSummed: scope.length > 1,
  })).sort((a, b) => b.spend - a.spend);
  // Campaign counts let the UI separate accounts that actually run ads from empty/shared ones.
  const counts = new Map<string, number>();
  for (const entry of loaded) if (entry) counts.set(entry.account.id, entry.campaigns.length);
  const accountsWithCounts = accounts.map((account) => ({ ...account, campaignCount: counts.has(account.id) ? counts.get(account.id) : null }));
  return { ok: true, accounts: accountsWithCounts, selectedAccountId: requested === "all" ? "all" : scope[0].id, campaigns, totals, accountErrors, period: time.period };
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


/* ------------------------------------------------------------ campaign drill-down
 * Meta ads in Direct Publish use the existing direct Meta user token only.
 * All requests below are GET, scoped to a verified account and campaign.
 */
export type DirectMetaCampaignDetailsQuery = MetaAdsQuery & { accountId: string; campaignId: string };

function directMetaMedia(value: unknown) {
  const raw = clean(value);
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return "";
    if (["access_token", "appsecret_proof", "secret"].some((key) => url.searchParams.has(key))) return "";
    return raw;
  } catch { return ""; }
}

function directMetaMetric(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

async function graphDetailsPages(path: string, token: string, params: Record<string, unknown>, maxPages = 8) {
  const rows: Record<string, any>[] = [];
  let after = "";
  let incomplete = false;
  for (let page = 0; page < maxPages; page += 1) {
    const response = await graph("GET", path, token, { ...params, limit: 100, ...(after ? { after } : {}) });
    rows.push(...array(response.data));
    const next = clean(object(object(response.paging).cursors).after);
    if (!response.paging?.next || !next || next === after) break;
    if (page === maxPages - 1) { incomplete = true; break; }
    after = next;
  }
  return { rows, incomplete };
}

export async function metaAdsCampaignDetails(sql: Sql, query: DirectMetaCampaignDetailsQuery) {
  const accountId = clean(query.accountId);
  const campaignId = clean(query.campaignId);
  if (!/^act_\d{5,32}$/.test(accountId) || !/^\d{5,32}$/.test(campaignId)) throw new Error("معرف الحملة أو الحساب الإعلاني في Meta غير صالح");
  const { userToken } = await metaAccess(sql);
  if (!userToken) throw new Error("أعد ربط Meta بصلاحية ads_read من النشر المباشر");
  const accounts = await graphAll("/me/adaccounts", userToken, { fields: "id,name,currency" });
  const account = accounts.find((item) => clean(item.id) === accountId);
  if (!account) throw new Error("حساب Meta الإعلاني غير مصرح به في الاتصال الحالي");
  const parent = await graph("GET", `/${campaignId}`, userToken, { fields: "id,account_id,name,objective" });
  if (clean(parent.id) !== campaignId || `act_${clean(parent.account_id).replace(/^act_/, "")}` !== accountId) {
    throw new Error("الحملة لا تتبع حساب Meta الإعلاني المحدد");
  }
  const time = metaTimeParams(query);
  const warnings: string[] = [];
  let incomplete = false;
  let groupRows: Record<string, any>[] = [];
  try {
    const result = await graphDetailsPages(`/${campaignId}/adsets`, userToken, {
      fields: "id,name,status,effective_status,daily_budget,lifetime_budget,start_time,end_time",
    });
    groupRows = result.rows;
    incomplete ||= result.incomplete;
  } catch {
    warnings.push("تعذر جلب تفاصيل بعض المجموعات الإعلانية من Meta؛ سيتم استخدام المجموعات المرتبطة بالإعلانات.");
  }
  let adRead: { rows: Record<string, any>[]; incomplete: boolean };
  try {
    adRead = await graphDetailsPages(`/${campaignId}/ads`, userToken, {
      fields: "id,name,status,effective_status,created_time,updated_time,adset{id,name},creative{id,name,thumbnail_url,object_type,object_story_spec,asset_feed_spec}",
    });
  } catch {
    adRead = await graphDetailsPages(`/${campaignId}/ads`, userToken, {
      fields: "id,name,status,effective_status,created_time,updated_time,adset{id,name},creative{id,name,thumbnail_url}",
    });
    warnings.push("بعض تفاصيل الوسائط غير متاحة من Meta، وسيتم عرض المعاينات المتوفرة فقط.");
  }
  incomplete ||= adRead.incomplete;
  let insightRows: Record<string, any>[] = [];
  try {
    const result = await graphDetailsPages(`/${campaignId}/insights`, userToken, {
      level: "ad", ...time.params, fields: `ad_id,${INSIGHT_FIELDS}`,
    });
    insightRows = result.rows;
    incomplete ||= result.incomplete;
  } catch {
    warnings.push("تعذر قراءة إحصائيات بعض الإعلانات لهذه الفترة، ولن يتم افتراض أن أرقامها صفر.");
  }
  const insightById = new Map(insightRows.map((insight) => [clean(insight.ad_id), insight]));
  const groupMap = new Map<string, { groupId: string; groupName: string; status: string; adCount: number; dailyBudget: number | null; lifetimeBudget: number | null; startTime: string; endTime: string }>();
  for (const item of groupRows) {
    const groupId = clean(item.id);
    if (!groupId) continue;
    groupMap.set(groupId, {
      groupId, groupName: clean(item.name) || groupId, status: clean(item.effective_status || item.status), adCount: 0,
      dailyBudget: item.daily_budget == null ? null : Number(item.daily_budget) / 100,
      lifetimeBudget: item.lifetime_budget == null ? null : Number(item.lifetime_budget) / 100,
      startTime: clean(item.start_time), endTime: clean(item.end_time),
    });
  }
  const unique = new Map<string, Record<string, any>>();
  for (const ad of adRead.rows) if (clean(ad.id)) unique.set(clean(ad.id), ad);
  const videoIds = [...new Set([...unique.values()].map((ad) => {
    const creative = object(ad.creative);
    const feedVideos = array(object(creative.asset_feed_spec).videos);
    return clean(object(object(creative.object_story_spec).video_data).video_id || creative.video_id || object(feedVideos[0]).video_id);
  }).filter(Boolean))];
  const videoMeta = new Map<string, Record<string, any>>();
  if (videoIds.length > 24) warnings.push("تم تحديد معاينات الفيديو المباشرة إلى 24 حفاظًا على سرعة القراءة؛ بقية الإعلانات تحتفظ بصورها المصغرة.");
  // Multi-ID Graph lookup prevents N extra API calls for N videos. This is optional:
  // ads, images and metrics must remain visible if video-source access is denied.
  const videoBatches: string[][] = [];
  for (let offset = 0; offset < Math.min(24, videoIds.length); offset += 12) videoBatches.push(videoIds.slice(offset, offset + 12));
  await Promise.all(videoBatches.map(async (ids) => {
    try {
      const payload = await graph("GET", "/", userToken, { ids: ids.join(","), fields: "source,picture,length" });
      for (const id of ids) {
        const info = object(payload[id]);
        if (Object.keys(info).length) videoMeta.set(id, info);
      }
    } catch { /* An ad preview can still render its creative thumbnail. */ }
  }));
  const ads = [...unique.values()].map((ad) => {
    const adId = clean(ad.id);
    const groupId = clean(object(ad.adset).id);
    if (groupId && !groupMap.has(groupId)) {
      groupMap.set(groupId, { groupId, groupName: clean(object(ad.adset).name) || groupId, status: "", adCount: 0,
        dailyBudget: null, lifetimeBudget: null, startTime: "", endTime: "" });
    }
    const creative = object(ad.creative);
    const story = object(creative.object_story_spec);
    const link = object(story.link_data);
    const video = object(story.video_data);
    const photo = object(story.photo_data);
    const feed = object(creative.asset_feed_spec);
    const attachments = array(link.child_attachments);
    const feedImages = array(feed.images);
    const feedVideos = array(feed.videos);
    const videoId = clean(video.video_id || creative.video_id || object(feedVideos[0]).video_id);
    const videoInfo = videoMeta.get(videoId) || {};
    const mediaUrls = [...new Set([
      ...attachments.map((item) => directMetaMedia(item.picture || item.image_url)),
      ...feedImages.map((item) => directMetaMedia(item.url || item.image_url)),
      ...feedVideos.map((item) => directMetaMedia(item.thumbnail_url || item.image_url)),
      directMetaMedia(link.picture), directMetaMedia(photo.url), directMetaMedia(video.image_url),
      directMetaMedia(videoInfo.picture), directMetaMedia(creative.thumbnail_url),
    ].filter(Boolean))];
    const carousel = attachments.length > 1 || feedImages.length > 1 || feedVideos.length > 1;
    const kind = carousel ? "carousel" : videoId || feedVideos.length || clean(creative.object_type).toUpperCase() === "VIDEO" ? "video" : mediaUrls.length ? "image" : "unknown";
    const insight = insightById.get(adId);
    const metric = insight ? insightMetrics(insight) : null;
    const result = metric ? campaignResult(clean(parent.objective), metric) : null;
    const spend = directMetaMetric(insight?.spend);
    return {
      adId, name: clean(ad.name) || adId, groupId, groupName: groupMap.get(groupId)?.groupName || groupId,
      status: clean(ad.effective_status || ad.status), creativeId: clean(creative.id), creativeName: clean(creative.name),
      kind, thumbnailUrl: directMetaMedia(creative.thumbnail_url) || mediaUrls[0] || "", mediaUrls,
      videoUrl: directMetaMedia(videoInfo.source), postId: clean(creative.effective_object_story_id),
      adText: clean(link.message || video.message || photo.message || object(story.text_data).message),
      callToAction: clean(link.call_to_action?.type || video.call_to_action?.type),
      destinationUrl: directMetaMedia(link.link || object(video.call_to_action).value?.link),
      createdAt: clean(ad.created_time), updatedAt: clean(ad.updated_time),
      spend, impressions: directMetaMetric(insight?.impressions), clicks: directMetaMetric(insight?.clicks),
      reach: directMetaMetric(insight?.reach), ctr: directMetaMetric(insight?.ctr),
      leads: metric ? directMetaMetric(metric.leads) : null,
      results: result ? directMetaMetric(result.value) : null, resultLabel: result?.label || "نتائج",
      videoViews: metric ? directMetaMetric(metric.videoViews) : null,
      interactions: metric ? directMetaMetric(metric.engagement) : null,
      costPerResult: spend !== null && result && result.value > 0 ? spend / result.value : null,
    };
  });
  for (const ad of ads) {
    const group = groupMap.get(ad.groupId);
    if (group) group.adCount += 1;
  }
  if (incomplete) warnings.push("هناك صفحات إضافية من إعلانات أو مجموعات Meta لم تُحمّل؛ البيانات المعروضة جزئية.");
  return { ok: true, platform: "meta" as const, accountId, campaignId, campaignName:clean(parent.name), objective:clean(parent.objective), currency: clean(account.currency), period: time.period,
    groups: [...groupMap.values()], ads, warnings, incomplete };
}

/** Scheduled account-level identity discovery; no insights or video previews. */
export async function metaCatalogAccounts(sql:Sql, consume:(catalog:AccountCatalog)=>Promise<void>, canStart:()=>boolean) {
  const {userToken}=await metaAccess(sql);if(!userToken)throw new Error('Meta ads_read unavailable');
  const accounts=await graphDetailsPages('/me/adaccounts',userToken,{fields:'id'},8);
  let errors=0,incomplete=accounts.incomplete;
  for(const account of rotateCatalogWork(accounts.rows,a=>catalogId(a.id))){
    if(!canStart()){incomplete=true;break;}
    const accountId=catalogId(account.id);if(!/^act_\d{5,32}$/.test(accountId))continue;
    try{
      const [campaigns,groups,ads]=await Promise.all([
        graphDetailsPages(`/${accountId}/campaigns`,userToken,{fields:'id,name,objective'}),
        graphDetailsPages(`/${accountId}/adsets`,userToken,{fields:'id,name,campaign_id'}),
        graphDetailsPages(`/${accountId}/ads`,userToken,{fields:'id,name,campaign_id,adset_id,creative{id,object_story_spec}'})
          .catch(()=>graphDetailsPages(`/${accountId}/ads`,userToken,{fields:'id,name,campaign_id,adset_id,creative{id}'})),
      ]);
      const catalog=catalogHierarchy(campaigns.rows.map(c=>({accountId,id:catalogId(c.id),name:clean(c.name),objective:clean(c.objective)})),
        groups.rows.map(g=>({campaignId:catalogId(g.campaign_id),groupId:catalogId(g.id),groupName:clean(g.name)})),
        ads.rows.map(a=>{const creative=object(a.creative),story=object(creative.object_story_spec),link=object(story.link_data),video=object(story.video_data);return {campaignId:catalogId(a.campaign_id),groupId:catalogId(a.adset_id),groupName:'',adId:catalogId(a.id),name:clean(a.name),creativeId:catalogId(creative.id),destinationUrl:directMetaMedia(link.link||object(video.call_to_action).value?.link)};}));
      catalog.incomplete||=campaigns.incomplete||groups.incomplete||ads.incomplete;
      await consume(catalog);incomplete||=catalog.incomplete;
    }catch{errors++;}
  }
  return {errors,incomplete};
}

/** Paid metrics for the unified report: one total plus actual publisher-platform
 * splits at each level. No media fetching, no publishing, no allocation by name. */
export async function metaUnifiedReportMetrics(sql:Sql, accountId:string,campaignId:string,from:string,to:string){
  const {adMetric,adMoneySar}=await import('../shared/campaign-ad-details.js');
  accountId=`act_${accountId.replace(/^act_/,'')}`;
  if(!/^act_\d{5,32}$/.test(accountId)||!/^\d{5,32}$/.test(campaignId))throw new Error('معرف Meta غير صالح');
  const {userToken}=await metaAccess(sql);if(!userToken)throw new Error('Meta غير متصل');
  const accounts=await graphAll('/me/adaccounts',userToken,{fields:'id,currency'});
  const account=accounts.find(a=>clean(a.id)===accountId);if(!account)throw new Error('الحساب غير مصرح به');
  const parent=await graph('GET',`/${campaignId}`,userToken,{fields:'id,account_id'});
  if(clean(parent.id)!==campaignId||`act_${clean(parent.account_id).replace(/^act_/,'')}`!==accountId)throw new Error('الحملة لا تتبع الحساب');
  const query={time_range:{since:from,until:to}};
  const levels=['campaign','adset','ad'] as const;
  const reads=await Promise.allSettled([graphDetailsPages(`/${campaignId}/insights`,userToken,{...query,level:'campaign',fields:'campaign_id,spend,actions'}),...levels.map(level=>graphDetailsPages(`/${campaignId}/insights`,userToken,{...query,level,breakdowns:'publisher_platform',fields:level==='campaign'?'campaign_id,spend,actions':level==='adset'?'campaign_id,adset_id,adset_name,spend,actions':'campaign_id,adset_id,adset_name,ad_id,ad_name,spend,actions'}))]);
  const metrics=(row:Record<string,any>)=>({spend:adMoneySar(row.spend,account.currency),interactions:Array.isArray(row.actions)?adMetric(insightMetrics(row).engagement):null});
  let incomplete=false;const warnings:string[]=[];
  const totalRead=reads[0];let total:{spend:number|null;interactions:number|null}={spend:null,interactions:null};
  if(totalRead.status==='fulfilled'&&!totalRead.value.incomplete){const r=totalRead.value.rows.filter(x=>clean(x.campaign_id)===campaignId);if(r.length===1)total=metrics(r[0]);else if(!r.length)total={spend:0,interactions:0};else incomplete=true;}else incomplete=true;
  const rows:import('../shared/marketing-unified-report.js').ReportMetricRow[]=[];
  for(let i=0;i<levels.length;i++){
    const read=reads[i+1];if(read.status!=='fulfilled'||read.value.incomplete){incomplete=true;continue;}
    const buckets=new Map<string,Array<import('../shared/marketing-unified-report.js').ReportMetricRow & {raw:string}>>();
    for(const r of read.value.rows){if(clean(r.campaign_id)!==campaignId)continue;const raw=clean(r.publisher_platform);if(!raw){incomplete=true;continue;}
      const platform=raw==='facebook'?'facebook':raw==='instagram'?'instagram':'meta';
      const groupId=i?clean(r.adset_id):'',adId=i===2?clean(r.ad_id):'';if(i&&!groupId||i===2&&!adId){incomplete=true;continue;}
      const item={platform,groupId,adId,name:clean(r.ad_name||r.adset_name),raw,...metrics(r)};
      const k=JSON.stringify([platform,groupId,adId]);const prior=buckets.get(k)||[];prior.push(item);buckets.set(k,prior);
    }
    // For other placements the disjoint publisher_platform values can be added,
    // but duplicate rows for the same original placement are not assumed valid.
    for(const list of buckets.values()){
      if(new Set(list.map(r=>r.raw)).size!==list.length){incomplete=true;rows.push({...list[0],spend:null,interactions:null});}else rows.push({...list[0],spend:list.every(r=>r.spend!==null)?list.reduce((n,r)=>n+r.spend!,0):null,interactions:list.every(r=>r.interactions!==null)?list.reduce((n,r)=>n+r.interactions!,0):null});
    }
  }
  if(incomplete)warnings.push('Meta: بعض تفاصيل توزيع Facebook/Instagram غير مكتملة؛ إجمالي الحملة مستقل ولا يُكرر.');
  return {total,rows,warnings,incomplete};
}
