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

// YouTube Data API v3 direct publishing (resumable upload) + channel results.
// Uses YOUTUBE_DIRECT_CLIENT_ID / YOUTUBE_DIRECT_CLIENT_SECRET — never the Google/YouTube
// credentials used by the existing "ربط المنصات" connection.

const MB = 1024 * 1024;
// Resumable chunks must be a multiple of 256 KiB; 16 MiB keeps each serverless step short.
const CHUNK_SIZE = 16 * MB;
const MAX_VIDEO_BYTES = 4 * 1024 * MB;
const UPLOAD_SESSION_TTL_MS = 6 * 24 * 60 * 60 * 1000;
export const YOUTUBE_VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const PRIVACY = new Set(["private", "unlisted", "public"]);
const SCOPE_UPLOAD = "https://www.googleapis.com/auth/youtube.upload";
const SCOPE_READONLY = "https://www.googleapis.com/auth/youtube.readonly";

const YOUTUBE_ERRORS: Record<string, string> = {
  quotaExceeded: "تم استهلاك حصة YouTube API اليومية للتطبيق (الرفع الواحد يستهلك 1600 وحدة من 10,000). حاول غدًا أو اطلب زيادة الحصة.",
  uploadLimitExceeded: "وصلت القناة للحد اليومي لعدد الفيديوهات المرفوعة. حاول لاحقًا.",
  youtubeSignupRequired: "الحساب المربوط ليس لديه قناة YouTube. أنشئ قناة ثم أعد الربط.",
  forbidden: "YouTube رفض الطلب. تأكد من منح كل الصلاحيات وأن الحساب هو مالك القناة.",
  insufficientPermissions: "الصلاحيات الممنوحة ناقصة. أعد الربط ووافق على كل الصلاحيات.",
  authError: "انتهت صلاحية ربط YouTube. أعد ربط الحساب.",
  unauthorized: "انتهت صلاحية ربط YouTube. أعد ربط الحساب.",
  invalidTitle: "عنوان الفيديو غير صالح (الحد 100 حرف ولا يحتوي < أو >).",
  invalidDescription: "وصف الفيديو غير صالح (الحد 5000 بايت ولا يحتوي < أو >).",
  invalidTags: "الوسوم غير صالحة (إجمالي 500 حرف كحد أقصى).",
  invalidCategoryId: "تصنيف الفيديو غير متاح لهذه القناة/الدولة. اختر تصنيفًا آخر.",
  mediaBodyRequired: "ملف الفيديو فارغ أو لم يصل كاملًا.",
  invalid_grant: "انتهت صلاحية ربط YouTube أو تم إلغاؤه من حساب Google. أعد ربط الحساب.",
  access_denied: "تم إلغاء الربط من Google.",
  rateLimitExceeded: "طلبات كثيرة على YouTube في وقت قصير. انتظر دقيقة ثم حاول.",
  videoNotFound: "الفيديو غير موجود على YouTube (ربما حُذف).",
};

function youtubeMessage(payload: any, status: number) {
  const body = object(payload);
  if (typeof body.error === "string") return YOUTUBE_ERRORS[body.error] || clean(body.error_description) || body.error;
  const error = object(body.error);
  const first = object(array(error.errors)[0]);
  const reason = clean(first.reason || error.status);
  return YOUTUBE_ERRORS[reason] || clean(error.message || first.message) || (reason ? `YouTube: ${reason}` : `YouTube ${status}`);
}

export function youtubeScopes() {
  return parseScopes(process.env.YOUTUBE_DIRECT_SCOPES || `${SCOPE_UPLOAD} ${SCOPE_READONLY}`);
}

function codeChallenge(verifier: string) { return crypto.createHash("sha256").update(verifier).digest("base64url"); }

async function tokenRequest(body: Record<string, string>) {
  const result = await fetchJson("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clean(process.env.YOUTUBE_DIRECT_CLIENT_ID), client_secret: clean(process.env.YOUTUBE_DIRECT_CLIENT_SECRET), ...body }),
  });
  if (!result.ok || result.payload.error || !result.payload.access_token) throw new Error(youtubeMessage(result.payload, result.status));
  return result.payload;
}

export async function startYouTubeOAuth(sql: Sql, user: SessionUser, request: VercelRequest) {
  const config = ensureDirectProviderConfigured("youtube", request);
  const verifier = crypto.randomBytes(48).toString("base64url");
  const state = await createOAuthState(sql, user, "youtube", request, verifier);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clean(process.env.YOUTUBE_DIRECT_CLIENT_ID));
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", youtubeScopes().join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "false");
  url.searchParams.set("code_challenge", codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  await recordDirectEvent(sql, user, "youtube", "oauth_started", "success", { redirectUri: config.redirectUri });
  return { ok: true, authorizationUrl: url.toString() };
}

async function googleGet(accessToken: string, path: string, params: Record<string, string>) {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const result = await fetchJson(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!result.ok) throw new Error(youtubeMessage(result.payload, result.status));
  return result.payload;
}

async function fetchChannel(accessToken: string) {
  const payload = await googleGet(accessToken, "channels", { part: "snippet,statistics,contentDetails", mine: "true" });
  const channel = object(array(payload.items)[0]);
  if (!clean(channel.id)) throw new Error(YOUTUBE_ERRORS.youtubeSignupRequired);
  return channel;
}

function channelUsername(channel: Record<string, any>) {
  return clean(object(channel.snippet).customUrl).replace(/^@/, "");
}

function channelAvatar(channel: Record<string, any>) {
  const thumbnails = object(object(channel.snippet).thumbnails);
  return clean(object(thumbnails.default).url || object(thumbnails.medium).url);
}

export async function completeYouTubeCallback(sql: Sql, user: SessionUser, request: VercelRequest) {
  const query = request.query || {};
  const { returnOrigin, codeVerifier } = await consumeOAuthState(sql, user, "youtube", clean(query.state));
  try {
    if (clean(query.error)) throw new Error(YOUTUBE_ERRORS[clean(query.error)] || clean(query.error_description) || "تم إلغاء الربط من Google");
    const code = clean(query.code);
    if (!code) throw new Error("لم يتم استلام كود التفويض من Google");
    const config = ensureDirectProviderConfigured("youtube", request);
    const token = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: config.redirectUri, code_verifier: codeVerifier });
    const scopes = parseScopes(token.scope);
    for (const required of [SCOPE_UPLOAD, SCOPE_READONLY]) {
      if (!scopes.includes(required)) throw new Error("لم يتم منح كل الصلاحيات المطلوبة (رفع الفيديو وقراءة القناة). أعد الربط وفعّل كل الخيارات في شاشة الموافقة.");
    }
    const refreshToken = clean(token.refresh_token);
    if (!refreshToken) throw new Error("Google لم يرجع refresh token. احذف وصول التطبيق من حساب Google ثم أعد الربط.");
    const channel = await fetchChannel(clean(token.access_token));
    const snippet = object(channel.snippet);
    await saveConnection(sql, user, "youtube", {
      accountId: clean(channel.id),
      accountName: clean(snippet.title),
      username: channelUsername(channel),
      avatarUrl: channelAvatar(channel),
      profile: { uploadsPlaylistId: clean(object(object(channel.contentDetails).relatedPlaylists).uploads) },
      scopes,
      accessToken: clean(token.access_token),
      refreshToken,
      tokenExpiresAt: addSeconds(token.expires_in),
      refreshTokenExpiresAt: null,
    });
    await recordDirectEvent(sql, user, "youtube", "connected", "success", { channelId: clean(channel.id), scopes });
    return { returnOrigin, status: "connected" as const, message: `تم ربط قناة YouTube (${clean(snippet.title)}) للنشر المباشر`, accountName: clean(snippet.title) };
  } catch (error: any) {
    await recordDirectEvent(sql, user, "youtube", "connect_failed", "error", { message: clean(error?.message) });
    return { returnOrigin, status: "error" as const, message: clean(error?.message) || "تعذر ربط YouTube" };
  }
}

async function youtubeAccess(sql: Sql) {
  const row = await loadConnection(sql, "youtube");
  if (!row?.connected || !row.access_token_encrypted) throw new Error("قناة YouTube غير مربوطة في النشر المباشر");
  let accessToken = decryptSecret(row.access_token_encrypted);
  if (tokenNearExpiry(row.token_expires_at)) {
    const refreshToken = decryptSecret(row.refresh_token_encrypted);
    if (!refreshToken) { await markConnectionError(sql, "youtube", "انتهت صلاحية الربط", true); throw new Error("انتهت صلاحية ربط YouTube. أعد ربط الحساب."); }
    try {
      const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
      accessToken = clean(refreshed.access_token);
      await updateConnectionTokens(sql, "youtube", row.access_token_encrypted, {
        accessToken, refreshToken, scopes: refreshed.scope ? parseScopes(refreshed.scope) : undefined, tokenExpiresAt: addSeconds(refreshed.expires_in),
      });
    } catch (error: any) {
      await markConnectionError(sql, "youtube", clean(error?.message), true);
      throw new Error(`تعذر تجديد ربط YouTube: ${clean(error?.message)}`);
    }
  }
  return { accessToken, row };
}

/** The one YouTube credential used by every part of the system (agenda publishing, engagement): the direct-publishing connection. */
export async function getDirectYouTubeAccess(sql: Sql) {
  const { accessToken, row } = await youtubeAccess(sql);
  return { accessToken, connection: { scopes: row.scopes } };
}

export type YouTubePublishInput = {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: "private" | "unlisted" | "public";
  madeForKids: boolean;
  notifySubscribers: boolean;
  containsSyntheticMedia: boolean;
  language: "ar" | "en";
  consent: boolean;
};

function parseTags(value: unknown) {
  const raw = Array.isArray(value) ? value.map(clean) : clean(value).split(/[,\n،#]+/);
  const tags: string[] = [];
  let total = 0;
  for (const item of raw.map((tag) => tag.replace(/[<>"]/g, "").trim()).filter(Boolean)) {
    if (tags.includes(item) || tags.length >= 15) continue;
    const cost = item.length + (item.includes(" ") ? 2 : 0) + 1;
    if (total + cost > 450) break;
    tags.push(item); total += cost;
  }
  return tags;
}

export function normalizeYouTubePublishInput(body: Record<string, any>): YouTubePublishInput {
  const title = clean(body.title).replace(/[<>]/g, "").slice(0, 100);
  if (!title) throw new Error("اكتب عنوان الفيديو");
  const privacyStatus = clean(body.privacyStatus);
  if (!PRIVACY.has(privacyStatus)) throw new Error("اختر خصوصية الفيديو");
  if (typeof body.madeForKids !== "boolean") throw new Error("حدد هل الفيديو موجّه للأطفال (إلزامي من YouTube)");
  if (body.consent !== true) throw new Error("يجب تأكيد مطابقة المحتوى لشروط خدمة YouTube وإرشادات المجتمع");
  const categoryId = clean(body.categoryId) || "2";
  if (!/^\d{1,3}$/.test(categoryId)) throw new Error("تصنيف الفيديو غير صالح");
  return {
    title,
    description: clean(body.description).replace(/[<>]/g, "").slice(0, 4800),
    tags: parseTags(body.tags),
    categoryId,
    privacyStatus: privacyStatus as YouTubePublishInput["privacyStatus"],
    madeForKids: body.madeForKids,
    notifySubscribers: body.notifySubscribers !== false,
    containsSyntheticMedia: body.containsSyntheticMedia === true,
    language: clean(body.language) === "en" ? "en" : "ar",
    consent: true,
  };
}

export async function startYouTubePublish(sql: Sql, user: SessionUser, post: DirectPostRow, input: YouTubePublishInput) {
  if (post.status !== "draft") throw new Error("هذا المنشور تم إرساله مسبقًا");
  const { accessToken } = await youtubeAccess(sql);
  const head = await headMediaObject(post.media_key);
  if (!head.exists || head.size <= 0) throw new Error("ملف الفيديو غير موجود في التخزين. ارفعه من جديد.");
  const size = head.size;
  if (size > MAX_VIDEO_BYTES) throw new Error("حجم الفيديو أكبر من 4GB");
  const mimeType = clean(post.media_type).toLowerCase();
  if (!YOUTUBE_VIDEO_TYPES.has(mimeType)) throw new Error("صيغة الفيديو غير مدعومة في YouTube من هذه الصفحة (MP4 / MOV / WebM)");

  const snippet: Record<string, unknown> = {
    title: input.title, description: input.description, categoryId: input.categoryId,
    defaultLanguage: input.language, defaultAudioLanguage: input.language,
  };
  if (input.tags.length) snippet.tags = input.tags;
  const status: Record<string, unknown> = {
    privacyStatus: input.privacyStatus, selfDeclaredMadeForKids: input.madeForKids, embeddable: true, publicStatsViewable: true, license: "youtube",
  };
  if (input.containsSyntheticMedia) status.containsSyntheticMedia = true;

  try {
    const init = new URL("https://www.googleapis.com/upload/youtube/v3/videos");
    init.searchParams.set("uploadType", "resumable");
    init.searchParams.set("part", "snippet,status");
    init.searchParams.set("notifySubscribers", input.notifySubscribers ? "true" : "false");
    const response = await fetch(init.toString(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "content-type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(size),
        "X-Upload-Content-Type": mimeType,
      },
      body: JSON.stringify({ snippet, status }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      const text = await response.text();
      let payload: any = {}; try { payload = JSON.parse(text); } catch { payload = {}; }
      throw new Error(youtubeMessage(payload, response.status));
    }
    const sessionUri = clean(response.headers.get("location"));
    if (!sessionUri) throw new Error("YouTube لم يرجع رابط الرفع");
    await sql`
      update marketing.direct_social_posts set title=${input.title},media_size=${size},
        settings=${sql.json({ ...object(post.settings), description: input.description, tags: input.tags, categoryId: input.categoryId, privacyStatus: input.privacyStatus, madeForKids: input.madeForKids, notifySubscribers: input.notifySubscribers, containsSyntheticMedia: input.containsSyntheticMedia, language: input.language, progress: { percent: 0 } })},
        updated_at=now()
      where id=${post.id}::uuid
    `;
    await updatePost(sql, post.id, {
      status: "uploading", providerStatus: "UPLOADING", error: null,
      uploadState: { sessionUri, size, offset: 0, mimeType, startedAt: new Date().toISOString() },
    });
    await recordDirectEvent(sql, user, "youtube", "publish_started", "success", { postId: post.id, size, privacyStatus: input.privacyStatus });
  } catch (error: any) {
    await updatePost(sql, post.id, { status: "failed", error: clean(error?.message), providerStatus: "INIT_FAILED" });
    await recordDirectEvent(sql, user, "youtube", "publish_failed", "error", { postId: post.id, message: clean(error?.message) });
    throw error;
  }
  return continueYouTubeUpload(sql, user, post.id, 45000);
}

async function sendChunk(sessionUri: string, mimeType: string, size: number, first: number, bytes: Uint8Array<ArrayBuffer> | null) {
  const headers: Record<string, string> = { "Content-Type": mimeType };
  if (bytes) {
    headers["Content-Length"] = String(bytes.byteLength);
    headers["Content-Range"] = `bytes ${first}-${first + bytes.byteLength - 1}/${size}`;
  } else {
    headers["Content-Length"] = "0";
    headers["Content-Range"] = `bytes */${size}`;
  }
  return fetch(sessionUri, { method: "PUT", headers, body: bytes, redirect: "manual", signal: AbortSignal.timeout(90000) });
}

/** Offset (bytes already stored by YouTube) read from a 308 response; a finished upload returns null. */
function receivedOffset(response: Response) {
  const range = clean(response.headers.get("range"));
  const match = /bytes=0-(\d+)/.exec(range);
  return match ? Number(match[1]) + 1 : 0;
}

async function finishVideo(sql: Sql, user: SessionUser | null, postId: string, response: Response) {
  const text = await response.text();
  let video: any = {}; try { video = JSON.parse(text); } catch { video = {}; }
  const videoId = clean(video.id);
  if (!videoId) throw new Error("اكتمل الرفع لكن YouTube لم يرجع معرف الفيديو");
  await updatePost(sql, postId, {
    status: "processing", providerStatus: clean(object(video.status).uploadStatus) || "uploaded", uploadState: null, progressPercent: 100,
    externalId: videoId, externalPostId: videoId, externalUrl: `https://www.youtube.com/watch?v=${videoId}`,
  });
  await recordDirectEvent(sql, user, "youtube", "uploaded", "success", { postId, videoId });
}

export async function continueYouTubeUpload(sql: Sql, user: SessionUser | null, postId: string, budgetMs = 70000) {
  const started = Date.now();
  let post = await loadPost(sql, "youtube", postId);
  if (post.status !== "uploading") return { ok: true, post: publicPost(post), done: true };
  const state = decryptJson(post.upload_state_encrypted);
  const size = Number(state.size);
  const sessionUri = clean(state.sessionUri);
  const mimeType = clean(state.mimeType) || "video/mp4";
  let offset = Number(state.offset || 0);
  if (!sessionUri || !size) {
    await updatePost(sql, postId, { status: "failed", error: "بيانات الرفع غير مكتملة" });
    throw new Error("بيانات الرفع غير مكتملة");
  }
  if (Date.now() - new Date(String(state.startedAt || 0)).getTime() > UPLOAD_SESSION_TTL_MS) {
    await updatePost(sql, postId, { status: "failed", error: "انتهت صلاحية جلسة الرفع من YouTube. أعد النشر.", uploadState: null });
    throw new Error("انتهت صلاحية جلسة الرفع من YouTube. أعد النشر.");
  }
  let resynced = false;
  try {
    let finished = false;
    while (!finished && offset < size && Date.now() - started < budgetMs) {
      const last = Math.min(size, offset + CHUNK_SIZE) - 1;
      const source = await fetch(createDownloadUrl(post.media_key, 900), { headers: { Range: `bytes=${offset}-${last}` }, signal: AbortSignal.timeout(60000) });
      if (!(source.status === 206 || (source.status === 200 && offset === 0 && last === size - 1))) throw new Error(`تعذر قراءة جزء الفيديو من التخزين (${source.status})`);
      const bytes = new Uint8Array(await source.arrayBuffer());
      if (bytes.byteLength !== last - offset + 1) throw new Error("حجم جزء الفيديو المقروء غير مطابق");
      let response: Response | null = null;
      try { response = await sendChunk(sessionUri, mimeType, size, offset, bytes); } catch { response = null; }
      if (response && (response.status === 200 || response.status === 201)) {
        await finishVideo(sql, user, postId, response);
        finished = true;
        break;
      }
      if (response && response.status === 308) {
        offset = receivedOffset(response);
        resynced = false;
      } else {
        // Network error or 5xx: ask YouTube how much it really stored, once, then continue from there.
        if (resynced || (response && response.status >= 400 && response.status < 500)) {
          const detail = response ? clean((await response.text().catch(() => "")).slice(0, 200)) : "";
          throw new Error(`رفض YouTube جزء الفيديو (${response?.status || "انقطاع"}) ${detail}`);
        }
        resynced = true;
        const check = await sendChunk(sessionUri, mimeType, size, 0, null);
        if (check.status === 200 || check.status === 201) { await finishVideo(sql, user, postId, check); finished = true; break; }
        if (check.status !== 308) throw new Error(`تعذر استئناف رفع YouTube (${check.status})`);
        offset = receivedOffset(check);
      }
      await updatePost(sql, postId, { uploadState: { ...state, offset }, progressPercent: (offset / size) * 100 });
    }
    if (!finished && offset >= size) {
      // All bytes sent but the final response was lost: ask YouTube for the finished video.
      const check = await sendChunk(sessionUri, mimeType, size, 0, null);
      if (check.status === 200 || check.status === 201) await finishVideo(sql, user, postId, check);
      else throw new Error("اكتمل إرسال الملف لكن YouTube لم يؤكد الاستلام");
    }
  } catch (error: any) {
    await updatePost(sql, postId, { status: "failed", error: clean(error?.message), providerStatus: "UPLOAD_FAILED", uploadState: null });
    await recordDirectEvent(sql, user, "youtube", "upload_failed", "error", { postId, message: clean(error?.message) });
    throw error;
  }
  post = await loadPost(sql, "youtube", postId);
  return { ok: true, post: publicPost(post), done: post.status !== "uploading" };
}

export async function refreshYouTubePostStatus(sql: Sql, postId: string) {
  const post = await loadPost(sql, "youtube", postId);
  if (!["processing", "published"].includes(post.status) || !post.external_post_id) return { ok: true, post: publicPost(post) };
  const { accessToken } = await youtubeAccess(sql);
  const payload = await googleGet(accessToken, "videos", { part: "status,processingDetails", id: post.external_post_id });
  const video = object(array(payload.items)[0]);
  if (!clean(video.id)) {
    await updatePost(sql, postId, { status: "failed", providerStatus: "NOT_FOUND", error: YOUTUBE_ERRORS.videoNotFound });
    return { ok: true, post: publicPost(await loadPost(sql, "youtube", postId)) };
  }
  const status = object(video.status);
  const uploadStatus = clean(status.uploadStatus);
  const actualPrivacy = clean(status.privacyStatus);
  const requested = clean(object(post.settings).privacyStatus);
  await sql`
    update marketing.direct_social_posts set settings=settings || ${sql.json({ actualPrivacy, privacyLocked: Boolean(requested && actualPrivacy && requested !== actualPrivacy) })}::jsonb where id=${post.id}::uuid
  `;
  if (uploadStatus === "failed" || uploadStatus === "rejected" || uploadStatus === "deleted") {
    const reason = clean(status.failureReason || status.rejectionReason) || uploadStatus;
    await updatePost(sql, postId, { status: "failed", providerStatus: uploadStatus.toUpperCase(), error: `YouTube: ${reason}` });
  } else if (uploadStatus === "processed") {
    await updatePost(sql, postId, { status: "published", providerStatus: actualPrivacy ? actualPrivacy.toUpperCase() : "PROCESSED", error: null, published: true });
  } else if (uploadStatus) {
    await updatePost(sql, postId, { providerStatus: uploadStatus.toUpperCase() });
  }
  return { ok: true, post: publicPost(await loadPost(sql, "youtube", postId)) };
}

export async function youtubeOverview(sql: Sql) {
  const { accessToken, row } = await youtubeAccess(sql);
  const channel = await fetchChannel(accessToken);
  const snippet = object(channel.snippet);
  const statistics = object(channel.statistics);
  const uploads = clean(object(object(channel.contentDetails).relatedPlaylists).uploads) || clean(object(row.profile).uploadsPlaylistId);
  let videos: any[] = [];
  let videosError = "";
  if (uploads) {
    try {
      const list = await googleGet(accessToken, "playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: "20" });
      const ids = array(list.items).map((item) => clean(object(item.contentDetails).videoId)).filter(Boolean);
      if (ids.length) {
        const details = await googleGet(accessToken, "videos", { part: "snippet,statistics,status,contentDetails", id: ids.join(",") });
        videos = array(details.items).map((video) => {
          const stats = object(video.statistics);
          const thumbnails = object(object(video.snippet).thumbnails);
          return {
            id: clean(video.id),
            title: clean(object(video.snippet).title),
            coverUrl: clean(object(thumbnails.medium).url || object(thumbnails.default).url),
            shareUrl: `https://www.youtube.com/watch?v=${clean(video.id)}`,
            createdAtIso: clean(object(video.snippet).publishedAt),
            privacy: clean(object(video.status).privacyStatus),
            views: Number(stats.viewCount || 0),
            likes: Number(stats.likeCount || 0),
            comments: Number(stats.commentCount || 0),
          };
        });
      }
    } catch (error: any) {
      videosError = clean(error?.message);
    }
  }
  return {
    ok: true,
    profile: {
      displayName: clean(snippet.title),
      username: channelUsername(channel),
      avatarUrl: channelAvatar(channel),
      bio: clean(snippet.description),
      profileUrl: `https://www.youtube.com/channel/${clean(channel.id)}`,
      subscribers: statistics.hiddenSubscriberCount ? null : (statistics.subscriberCount == null ? null : Number(statistics.subscriberCount)),
      views: statistics.viewCount == null ? null : Number(statistics.viewCount),
      videos: statistics.videoCount == null ? null : Number(statistics.videoCount),
    },
    videos,
    videosError,
  };
}

export async function disconnectYouTube(sql: Sql, user: SessionUser) {
  const row = await loadConnection(sql, "youtube");
  const encrypted = row?.refresh_token_encrypted || row?.access_token_encrypted;
  if (encrypted) {
    try {
      await fetchJson("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: decryptSecret(encrypted) }),
      });
    } catch { /* local disconnect must still succeed */ }
  }
  await clearConnection(sql, "youtube");
  await recordDirectEvent(sql, user, "youtube", "disconnected", "success");
  return { ok: true };
}
