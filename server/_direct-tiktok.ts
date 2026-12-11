import type { VercelRequest } from "@vercel/node";
import type { SessionUser } from "./_auth.js";
import { createDownloadUrl, headMediaObject } from "./_media-storage.js";
import {
  addSeconds, array, clean, clearConnection, consumeOAuthState, createOAuthState, decryptJson, decryptSecret,
  ensureDirectProviderConfigured, fetchJson, loadConnection, loadPost, markConnectionError, object, parseScopes,
  publicPost, recordDirectEvent, saveConnection, tokenNearExpiry, updateConnectionTokens, updatePost,
  type DirectPostRow, type Sql,
} from "./_direct-social.js";

// TikTok Content Posting API (Direct Post, FILE_UPLOAD) + Display API.
// Uses TIKTOK_DIRECT_CLIENT_KEY / TIKTOK_DIRECT_CLIENT_SECRET — never the
// TIKTOK_CLIENT_KEY used by the existing "ربط المنصات" TikTok connection.

const API = "https://open.tiktokapis.com";
const MB = 1024 * 1024;
const SINGLE_CHUNK_MAX = 64 * MB;
const CHUNK_SIZE = 32 * MB;
const MAX_VIDEO_BYTES = 4 * 1024 * MB;
const ALLOWED_VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const PRIVACY_LEVELS = new Set(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"]);

const TIKTOK_ERRORS: Record<string, string> = {
  unaudited_client_can_only_post_to_private_accounts: "تطبيق TikTok لم يُعتمد بعد: النشر متاح فقط لحسابات خاصة وبخصوصية «أنا فقط» حتى تتم الموافقة على التطبيق.",
  privacy_level_option_mismatch: "مستوى الخصوصية المختار غير متاح لهذا الحساب. حدّث بيانات الحساب واختر من القائمة.",
  spam_risk_too_many_posts: "تم الوصول للحد اليومي للنشر عبر API على هذا الحساب. حاول لاحقًا.",
  spam_risk_user_banned_from_posting: "الحساب ممنوع مؤقتًا من النشر على TikTok.",
  reached_active_user_cap: "تم الوصول للحد اليومي لعدد المستخدمين للتطبيق. حاول لاحقًا.",
  url_ownership_unverified: "النطاق غير موثق في TikTok.",
  access_token_invalid: "انتهت صلاحية ربط TikTok. أعد ربط الحساب.",
  scope_not_authorized: "الحساب لم يمنح صلاحية النشر. أعد الربط ووافق على كل الصلاحيات.",
  rate_limit_exceeded: "طلبات كثيرة على TikTok في وقت قصير. انتظر دقيقة ثم حاول.",
};

function tiktokMessage(code: unknown, fallback: unknown) {
  const key = clean(code);
  return TIKTOK_ERRORS[key] || clean(fallback) || key || "تعذر تنفيذ طلب TikTok";
}

export function tiktokScopes() {
  return parseScopes(process.env.TIKTOK_DIRECT_SCOPES || "user.info.basic,user.info.profile,user.info.stats,video.list,video.publish");
}

async function tokenRequest(body: Record<string, string>) {
  const result = await fetchJson(`${API}/v2/oauth/token/`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "cache-control": "no-cache" },
    body: new URLSearchParams({ client_key: clean(process.env.TIKTOK_DIRECT_CLIENT_KEY), client_secret: clean(process.env.TIKTOK_DIRECT_CLIENT_SECRET), ...body }),
  });
  const payload = result.payload;
  if (!result.ok || payload.error || !payload.access_token) throw new Error(tiktokMessage(payload.error, payload.error_description || `TikTok token ${result.status}`));
  return payload;
}

export async function startTikTokOAuth(sql: Sql, user: SessionUser, request: VercelRequest) {
  const config = ensureDirectProviderConfigured("tiktok", request);
  const state = await createOAuthState(sql, user, "tiktok", request);
  const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
  url.searchParams.set("client_key", clean(process.env.TIKTOK_DIRECT_CLIENT_KEY));
  url.searchParams.set("scope", tiktokScopes().join(","));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("disable_auto_auth", "1");
  await recordDirectEvent(sql, user, "tiktok", "oauth_started", "success", { redirectUri: config.redirectUri });
  return { ok: true, authorizationUrl: url.toString() };
}

function userFields(scopes: string[]) {
  const fields = ["open_id", "union_id", "avatar_url", "display_name"];
  if (scopes.includes("user.info.profile")) fields.push("username", "bio_description", "profile_deep_link", "is_verified");
  if (scopes.includes("user.info.stats")) fields.push("follower_count", "following_count", "likes_count", "video_count");
  return fields;
}

async function fetchTikTokUser(accessToken: string, scopes: string[]) {
  const url = new URL(`${API}/v2/user/info/`);
  url.searchParams.set("fields", userFields(scopes).join(","));
  const result = await fetchJson(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });
  const error = object(result.payload.error);
  if (!result.ok || (clean(error.code) && clean(error.code) !== "ok")) throw new Error(tiktokMessage(error.code, error.message));
  const profile = object(object(result.payload.data).user);
  if (!clean(profile.open_id)) throw new Error("تعذر قراءة بيانات حساب TikTok");
  return profile;
}

export async function completeTikTokCallback(sql: Sql, user: SessionUser, request: VercelRequest) {
  const query = request.query || {};
  const state = clean(query.state);
  const { returnOrigin } = await consumeOAuthState(sql, user, "tiktok", state);
  try {
    if (clean(query.error)) throw new Error(clean(query.error_description) || "تم إلغاء الربط من TikTok");
    const code = clean(query.code);
    if (!code) throw new Error("لم يتم استلام كود التفويض من TikTok");
    const config = ensureDirectProviderConfigured("tiktok", request);
    const token = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: config.redirectUri });
    const scopes = parseScopes(token.scope);
    for (const required of ["user.info.basic", "video.publish"]) {
      if (!scopes.includes(required)) throw new Error(`لم يتم منح الصلاحية المطلوبة ${required}. أعد الربط ووافق على كل الصلاحيات.`);
    }
    const profile = await fetchTikTokUser(clean(token.access_token), scopes);
    await saveConnection(sql, user, "tiktok", {
      accountId: clean(profile.open_id),
      accountName: clean(profile.display_name),
      username: clean(profile.username),
      avatarUrl: clean(profile.avatar_url),
      profile: { unionId: clean(profile.union_id), profileUrl: clean(profile.profile_deep_link), verified: Boolean(profile.is_verified) },
      scopes,
      accessToken: clean(token.access_token),
      refreshToken: clean(token.refresh_token),
      tokenExpiresAt: addSeconds(token.expires_in),
      refreshTokenExpiresAt: addSeconds(token.refresh_expires_in),
    });
    await recordDirectEvent(sql, user, "tiktok", "connected", "success", { openId: clean(profile.open_id), scopes });
    return { returnOrigin, status: "connected" as const, message: `تم ربط حساب TikTok (${clean(profile.display_name) || clean(profile.username)}) للنشر المباشر`, accountName: clean(profile.display_name) };
  } catch (error: any) {
    await recordDirectEvent(sql, user, "tiktok", "connect_failed", "error", { message: clean(error?.message) });
    return { returnOrigin, status: "error" as const, message: clean(error?.message) || "تعذر ربط TikTok" };
  }
}

async function tiktokAccess(sql: Sql) {
  const row = await loadConnection(sql, "tiktok");
  if (!row?.connected || !row.access_token_encrypted) throw new Error("حساب TikTok غير مربوط في النشر المباشر");
  let scopes = array(row.scopes).map(clean);
  let accessToken = decryptSecret(row.access_token_encrypted);
  if (tokenNearExpiry(row.token_expires_at)) {
    const refreshToken = decryptSecret(row.refresh_token_encrypted);
    if (!refreshToken) { await markConnectionError(sql, "tiktok", "انتهت صلاحية الربط", true); throw new Error("انتهت صلاحية ربط TikTok. أعد ربط الحساب."); }
    try {
      const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
      accessToken = clean(refreshed.access_token);
      scopes = parseScopes(refreshed.scope || scopes.join(","));
      await updateConnectionTokens(sql, "tiktok", row.access_token_encrypted, {
        accessToken, refreshToken: clean(refreshed.refresh_token) || refreshToken, scopes,
        tokenExpiresAt: addSeconds(refreshed.expires_in), refreshTokenExpiresAt: addSeconds(refreshed.refresh_expires_in),
      });
    } catch (error: any) {
      await markConnectionError(sql, "tiktok", clean(error?.message), true);
      throw new Error(`تعذر تجديد ربط TikTok: ${clean(error?.message)}. أعد ربط الحساب.`);
    }
  }
  return { accessToken, scopes, row };
}

async function tiktokPost(accessToken: string, path: string, body: unknown, timeoutMs = 20000) {
  const result = await fetchJson(`${API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body ?? {}),
    timeoutMs,
  });
  const error = object(result.payload.error);
  if (!result.ok || (clean(error.code) && clean(error.code) !== "ok")) {
    const failure = new Error(tiktokMessage(error.code, error.message || `TikTok ${result.status}`)) as Error & { code?: string };
    failure.code = clean(error.code);
    throw failure;
  }
  return object(result.payload.data);
}

export async function tiktokCreatorInfo(sql: Sql) {
  const { accessToken } = await tiktokAccess(sql);
  const data = await tiktokPost(accessToken, "/v2/post/publish/creator_info/query/", {});
  return {
    ok: true,
    creator: {
      avatarUrl: clean(data.creator_avatar_url),
      username: clean(data.creator_username),
      nickname: clean(data.creator_nickname),
      privacyLevelOptions: array(data.privacy_level_options).map(clean).filter((value) => PRIVACY_LEVELS.has(value)),
      commentDisabled: Boolean(data.comment_disabled),
      duetDisabled: Boolean(data.duet_disabled),
      stitchDisabled: Boolean(data.stitch_disabled),
      maxVideoPostDurationSec: Number(data.max_video_post_duration_sec || 0) || null,
    },
  };
}

export type TikTokPublishInput = {
  title: string;
  privacyLevel: string;
  disableComment: boolean;
  disableDuet: boolean;
  disableStitch: boolean;
  brandContentToggle: boolean;
  brandOrganicToggle: boolean;
  isAigc: boolean;
  coverTimestampMs: number;
  consent: boolean;
};

export function normalizeTikTokPublishInput(body: Record<string, any>): TikTokPublishInput {
  const input: TikTokPublishInput = {
    title: clean(body.title).slice(0, 2200),
    privacyLevel: clean(body.privacyLevel),
    disableComment: body.allowComment !== true,
    disableDuet: body.allowDuet !== true,
    disableStitch: body.allowStitch !== true,
    brandContentToggle: body.brandedContent === true,
    brandOrganicToggle: body.yourBrand === true,
    isAigc: body.isAigc === true,
    coverTimestampMs: Math.max(0, Math.round(Number(body.coverTimestampMs || 0))),
    consent: body.consent === true,
  };
  if (!input.consent) throw new Error("يجب الموافقة على سياسة استخدام الموسيقى في TikTok قبل النشر");
  if (!PRIVACY_LEVELS.has(input.privacyLevel)) throw new Error("اختر من يمكنه مشاهدة الفيديو");
  if (body.commercialDisclosure === true && !input.brandContentToggle && !input.brandOrganicToggle) {
    throw new Error("حدد هل المحتوى يروّج لعلامتك التجارية أو لطرف ثالث أو للاثنين");
  }
  if (input.brandContentToggle && input.privacyLevel === "SELF_ONLY") throw new Error("المحتوى المدفوع (Branded content) لا يمكن أن يكون خاصًا");
  return input;
}

export async function startTikTokPublish(sql: Sql, user: SessionUser, post: DirectPostRow, input: TikTokPublishInput) {
  if (post.status !== "draft") throw new Error("هذا المنشور تم إرساله مسبقًا");
  const { accessToken } = await tiktokAccess(sql);
  // Re-check the creator right before sending anything to TikTok.
  const creator = (await tiktokCreatorInfo(sql)).creator;
  if (!creator.privacyLevelOptions.includes(input.privacyLevel)) throw new Error("مستوى الخصوصية المختار غير متاح لهذا الحساب الآن");
  if (input.disableComment === false && creator.commentDisabled) input.disableComment = true;
  if (input.disableDuet === false && creator.duetDisabled) input.disableDuet = true;
  if (input.disableStitch === false && creator.stitchDisabled) input.disableStitch = true;
  const duration = Number(post.duration_sec || 0);
  if (creator.maxVideoPostDurationSec && duration > creator.maxVideoPostDurationSec) {
    throw new Error(`مدة الفيديو (${Math.round(duration)} ث) أطول من المسموح لهذا الحساب (${creator.maxVideoPostDurationSec} ث)`);
  }

  const head = await headMediaObject(post.media_key);
  if (!head.exists || head.size <= 0) throw new Error("ملف الفيديو غير موجود في التخزين. ارفعه من جديد.");
  const size = head.size;
  if (size > MAX_VIDEO_BYTES) throw new Error("حجم الفيديو أكبر من 4GB");
  const mimeType = clean(post.media_type).toLowerCase();
  if (!ALLOWED_VIDEO_TYPES.has(mimeType)) throw new Error("صيغة الفيديو غير مدعومة في TikTok (MP4 / MOV / WebM)");

  const chunkSize = size <= SINGLE_CHUNK_MAX ? size : CHUNK_SIZE;
  const totalChunks = size <= SINGLE_CHUNK_MAX ? 1 : Math.floor(size / CHUNK_SIZE);
  const postInfo: Record<string, unknown> = {
    title: input.title,
    privacy_level: input.privacyLevel,
    disable_duet: input.disableDuet,
    disable_comment: input.disableComment,
    disable_stitch: input.disableStitch,
    video_cover_timestamp_ms: input.coverTimestampMs,
    brand_content_toggle: input.brandContentToggle,
    brand_organic_toggle: input.brandOrganicToggle,
  };
  if (input.isAigc) postInfo.is_aigc = true;
  try {
    const data = await tiktokPost(accessToken, "/v2/post/publish/video/init/", {
      post_info: postInfo,
      source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: totalChunks },
    });
    const publishId = clean(data.publish_id);
    const uploadUrl = clean(data.upload_url);
    if (!publishId || !uploadUrl) throw new Error("TikTok لم يرجع رابط الرفع");
    await sql`
      update marketing.direct_social_posts set title=${input.title},media_size=${size},
        settings=${sql.json({ ...object(post.settings), privacyLevel: input.privacyLevel, allowComment: !input.disableComment, allowDuet: !input.disableDuet, allowStitch: !input.disableStitch, yourBrand: input.brandOrganicToggle, brandedContent: input.brandContentToggle, isAigc: input.isAigc, creatorNickname: creator.nickname, progress: { percent: 0 } })},
        updated_at=now()
      where id=${post.id}::uuid
    `;
    await updatePost(sql, post.id, {
      status: "uploading", providerStatus: "UPLOADING", error: null, externalId: publishId,
      uploadState: { uploadUrl, size, chunkSize, totalChunks, nextChunk: 0, mimeType, startedAt: new Date().toISOString() },
    });
    await recordDirectEvent(sql, user, "tiktok", "publish_started", "success", { postId: post.id, publishId, size, totalChunks });
  } catch (error: any) {
    await updatePost(sql, post.id, { status: "failed", error: clean(error?.message), providerStatus: clean(error?.code) || "INIT_FAILED" });
    await recordDirectEvent(sql, user, "tiktok", "publish_failed", "error", { postId: post.id, message: clean(error?.message) });
    throw error;
  }
  return continueTikTokUpload(sql, user, post.id, 45000);
}

export async function continueTikTokUpload(sql: Sql, user: SessionUser | null, postId: string, budgetMs = 70000) {
  const started = Date.now();
  let post = await loadPost(sql, "tiktok", postId);
  if (post.status !== "uploading") return { ok: true, post: publicPost(post), done: post.status !== "uploading" };
  const state = decryptJson(post.upload_state_encrypted);
  const size = Number(state.size);
  const chunkSize = Number(state.chunkSize);
  const totalChunks = Number(state.totalChunks);
  let nextChunk = Number(state.nextChunk || 0);
  const uploadUrl = clean(state.uploadUrl);
  if (!uploadUrl || !size || !chunkSize || !totalChunks) {
    await updatePost(sql, postId, { status: "failed", error: "بيانات الرفع غير مكتملة" });
    throw new Error("بيانات الرفع غير مكتملة");
  }
  if (Date.now() - new Date(String(state.startedAt || 0)).getTime() > 55 * 60 * 1000) {
    await updatePost(sql, postId, { status: "failed", error: "انتهت صلاحية رابط الرفع من TikTok (ساعة). أعد النشر.", uploadState: null });
    throw new Error("انتهت صلاحية رابط الرفع من TikTok. أعد النشر.");
  }
  try {
    while (nextChunk < totalChunks && Date.now() - started < budgetMs) {
      const first = nextChunk * chunkSize;
      const last = nextChunk === totalChunks - 1 ? size - 1 : first + chunkSize - 1;
      const source = await fetch(createDownloadUrl(post.media_key, 900), { headers: { Range: `bytes=${first}-${last}` }, signal: AbortSignal.timeout(60000) });
      if (!(source.status === 206 || (source.status === 200 && first === 0 && last === size - 1))) throw new Error(`تعذر قراءة جزء الفيديو من التخزين (${source.status})`);
      const bytes = new Uint8Array(await source.arrayBuffer());
      if (bytes.byteLength !== last - first + 1) throw new Error("حجم جزء الفيديو المقروء غير مطابق");
      const upload = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": clean(state.mimeType) || "video/mp4", "Content-Length": String(bytes.byteLength), "Content-Range": `bytes ${first}-${last}/${size}` },
        body: bytes,
        signal: AbortSignal.timeout(90000),
      });
      if (!(upload.status === 201 || upload.status === 206 || upload.status === 200)) {
        const text = await upload.text().catch(() => "");
        throw new Error(`رفض TikTok جزء الفيديو (${upload.status}) ${text.slice(0, 160)}`);
      }
      nextChunk += 1;
      await updatePost(sql, postId, { uploadState: { ...state, nextChunk }, progressPercent: (nextChunk / totalChunks) * 100 });
    }
  } catch (error: any) {
    await updatePost(sql, postId, { status: "failed", error: clean(error?.message), providerStatus: "UPLOAD_FAILED", uploadState: null });
    await recordDirectEvent(sql, user, "tiktok", "upload_failed", "error", { postId, message: clean(error?.message) });
    throw error;
  }
  if (nextChunk >= totalChunks) {
    await updatePost(sql, postId, { status: "processing", providerStatus: "PROCESSING_UPLOAD", uploadState: null, progressPercent: 100 });
  }
  post = await loadPost(sql, "tiktok", postId);
  return { ok: true, post: publicPost(post), done: post.status !== "uploading" };
}

export async function refreshTikTokPostStatus(sql: Sql, postId: string) {
  const post = await loadPost(sql, "tiktok", postId);
  if (!["processing", "published"].includes(post.status) || !post.external_id) return { ok: true, post: publicPost(post) };
  const { accessToken } = await tiktokAccess(sql);
  const data = await tiktokPost(accessToken, "/v2/post/publish/status/fetch/", { publish_id: post.external_id });
  const status = clean(data.status);
  const postIds = array(data.publicaly_available_post_id ?? data.publicly_available_post_id).map(clean).filter(Boolean);
  if (status === "FAILED") {
    await updatePost(sql, postId, { status: "failed", providerStatus: status, error: tiktokMessage(data.fail_reason, data.fail_reason) });
  } else if (status === "PUBLISH_COMPLETE") {
    const conn = await loadConnection(sql, "tiktok");
    const username = clean(conn?.username);
    const videoId = postIds[0] || "";
    await updatePost(sql, postId, {
      status: "published", providerStatus: status, error: null, published: true,
      externalPostId: videoId || null,
      externalUrl: videoId && username ? `https://www.tiktok.com/@${username}/video/${videoId}` : null,
    });
  } else if (status) {
    await updatePost(sql, postId, { providerStatus: status });
  }
  return { ok: true, post: publicPost(await loadPost(sql, "tiktok", postId)) };
}

export async function tiktokOverview(sql: Sql) {
  const { accessToken, scopes } = await tiktokAccess(sql);
  const profile = await fetchTikTokUser(accessToken, scopes);
  let videos: any[] = [];
  let videosError = "";
  if (scopes.includes("video.list")) {
    try {
      const url = new URL(`${API}/v2/video/list/`);
      url.searchParams.set("fields", "id,title,video_description,duration,cover_image_url,share_url,embed_link,create_time,like_count,comment_count,share_count,view_count");
      const result = await fetchJson(url.toString(), {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ max_count: 20 }),
      });
      const error = object(result.payload.error);
      if (!result.ok || (clean(error.code) && clean(error.code) !== "ok")) throw new Error(tiktokMessage(error.code, error.message));
      videos = array(object(result.payload.data).videos).map((video) => ({
        id: clean(video.id),
        title: clean(video.title || video.video_description),
        coverUrl: clean(video.cover_image_url),
        shareUrl: clean(video.share_url),
        durationSec: Number(video.duration || 0),
        createdAtIso: video.create_time ? new Date(Number(video.create_time) * 1000).toISOString() : "",
        views: Number(video.view_count || 0),
        likes: Number(video.like_count || 0),
        comments: Number(video.comment_count || 0),
        shares: Number(video.share_count || 0),
      }));
    } catch (error: any) {
      videosError = clean(error?.message);
    }
  } else {
    videosError = "صلاحية video.list غير ممنوحة؛ أعد الربط لعرض الفيديوهات.";
  }
  return {
    ok: true,
    profile: {
      displayName: clean(profile.display_name),
      username: clean(profile.username),
      avatarUrl: clean(profile.avatar_url),
      bio: clean(profile.bio_description),
      profileUrl: clean(profile.profile_deep_link),
      verified: Boolean(profile.is_verified),
      followers: profile.follower_count == null ? null : Number(profile.follower_count),
      following: profile.following_count == null ? null : Number(profile.following_count),
      likes: profile.likes_count == null ? null : Number(profile.likes_count),
      videos: profile.video_count == null ? null : Number(profile.video_count),
    },
    videos,
    videosError,
  };
}

export async function disconnectTikTok(sql: Sql, user: SessionUser) {
  const row = await loadConnection(sql, "tiktok");
  if (row?.access_token_encrypted) {
    try {
      const token = decryptSecret(row.access_token_encrypted);
      await fetchJson(`${API}/v2/oauth/revoke/`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_key: clean(process.env.TIKTOK_DIRECT_CLIENT_KEY), client_secret: clean(process.env.TIKTOK_DIRECT_CLIENT_SECRET), token }),
      });
    } catch { /* local disconnect must still succeed */ }
  }
  await clearConnection(sql, "tiktok");
  await recordDirectEvent(sql, user, "tiktok", "disconnected", "success");
  return { ok: true };
}

export const TIKTOK_ALLOWED_VIDEO_TYPES = ALLOWED_VIDEO_TYPES;
