import crypto from "node:crypto";
import { applyCampaignExclusions, listCampaignExclusions, setCampaignExclusions } from "../_marketing-campaign-exclusions.js";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { completeGoogleAdsCallback, disconnectGoogleAds, googleAdsCampaignDetails, startGoogleAdsOAuth } from "../_direct-google-ads.js";
import { completeTikTokAdsCallback, disconnectTikTokAds, startTikTokAdsOAuth, tiktokAdsCampaignDetails } from "../_direct-tiktok-ads.js";
import { getSql } from "../_db.js";
import { windsorDirectEnabled, windsorDirectCampaignDetails } from "../_direct-windsor-snapchat.js";
import { windsorAdsConfigured, windsorAdsOverview, windsorAdsCampaignDetails } from "../_direct-windsor-ads.js";
import { mergeXDetails, mergeXOverview } from "../_x-sources.js";
import { includeDirectCatalog, includeAdsCatalogCampaigns,includeDirectCatalogDetails,readDirectCatalogDetails } from "../_direct-campaign-catalog.js";
import { refreshSnapchatLinkCatalog } from "./refresh-snapchat-link-catalog.js";
import { completeXAdsCallback, disconnectXAds, startXAdsOAuth, xAdsCampaignDetails, xAdsConnected, xAdsOverview, xAdsProbe } from "../_direct-x-ads.js";
import { adCampaignOverview } from "../_ad-tracking-auto-sync.js";
import { bindTrackingLink, campaignTrackingRows, syncTrackingCatalog, trackingPeriod } from "../_forward-ad-tracking.js";
import { getSessionUser, requireUser, type SessionUser } from "../_auth.js";
import { hasPermission } from "../../shared/system-access.js";
import { ensureAccessControlSchema } from "../_access-control-schema.js";
import { createDeleteUrl, createDownloadUrl, createUploadUrl, mediaStorageConfigured } from "../_media-storage.js";
import {
  clean, directProviderConfig, ensureDirectSocialSchema, listPosts, loadConnection, loadPost, popupHtml, providerFrom,
  publicConnection, publicPost, requestOrigin, type DirectProvider, type DirectStoreKey, type Sql,
} from "../_direct-social.js";
import {
  completeTikTokCallback, continueTikTokUpload, disconnectTikTok, normalizeTikTokPublishInput, refreshTikTokPostStatus,
  startTikTokOAuth, startTikTokPublish, tiktokCreatorInfo, tiktokOverview, TIKTOK_ALLOWED_VIDEO_TYPES,
} from "../_direct-tiktok.js";
import {
  completeSnapchatCallback, continueSnapchatUpload, disconnectSnapchat, normalizeSnapchatPublishInput, refreshSnapchatPostStatus,
  snapchatAdsCampaignDetails, snapchatOverview, startSnapchatOAuth, startSnapchatPublish, SNAPCHAT_IMAGE_TYPES, SNAPCHAT_VIDEO_TYPES,
} from "../_direct-snapchat.js";
import {
  completeYouTubeCallback, continueYouTubeUpload, disconnectYouTube, normalizeYouTubePublishInput, refreshYouTubePostStatus,
  startYouTubeOAuth, startYouTubePublish, youtubeOverview, YOUTUBE_VIDEO_TYPES,
} from "../_direct-youtube.js";
import {
  completeMetaCallback, disconnectMeta, handleMetaDataDeletion, META_IMAGE_TYPES, META_VIDEO_TYPES, metaOverview,
  metaPublicProfile, metaAdsCampaignDetails, normalizeMetaPublishInput, refreshMetaPostStatus, selectMetaPage, startMetaOAuth, startMetaPublish,
} from "../_direct-meta.js";

export const DIRECT_PUBLISH_CONNECT_ACTIONS = new Set(["start_oauth", "disconnect", "meta_select_page", "tiktok_ads_connect", "tiktok_ads_disconnect", "google_ads_connect", "google_ads_disconnect", "x_ads_connect", "x_ads_disconnect", "x_ads_probe"]);
export const DIRECT_PUBLISH_POST_ACTIONS = new Set(["prepare_media", "cancel_draft", "tiktok_creator_info", "publish", "continue_upload"]);

const PROVIDERS: DirectProvider[] = ["tiktok", "snapchat", "meta", "youtube"];
const MEDIA_LIMITS: Record<DirectProvider, { types: Set<string>; maxBytes: number }> = {
  tiktok: { types: TIKTOK_ALLOWED_VIDEO_TYPES, maxBytes: 4 * 1024 * 1024 * 1024 },
  snapchat: { types: new Set([...SNAPCHAT_VIDEO_TYPES, ...SNAPCHAT_IMAGE_TYPES]), maxBytes: 1024 * 1024 * 1024 },
  meta: { types: new Set([...META_VIDEO_TYPES, ...META_IMAGE_TYPES]), maxBytes: 1024 * 1024 * 1024 },
  youtube: { types: YOUTUBE_VIDEO_TYPES, maxBytes: 4 * 1024 * 1024 * 1024 },
};

function bodyObject(request: VercelRequest) {
  if (request.body && typeof request.body === "object") return request.body as Record<string, any>;
  if (typeof request.body === "string") { try { return JSON.parse(request.body || "{}"); } catch { return {}; } }
  return {};
}

function safeFileName(value: unknown) {
  const name = clean(value).normalize("NFKC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/-+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  return (name || "media").slice(-120);
}

async function status(sql: Sql, request: VercelRequest) {
  const providers: Record<string, unknown> = {};
  for (const provider of PROVIDERS) {
    const row = await loadConnection(sql, provider);
    const config = directProviderConfig(provider, request);
    providers[provider] = {
      configured: config.configured,
      missing: config.missing,
      redirectUri: config.redirectUri,
      connection: publicConnection(row),
      ...(provider === "meta" ? { meta: metaPublicProfile(row) } : {}),
      ...(provider === "snapchat" ? { windsorAdsConfigured: windsorDirectEnabled() } : {}),
      posts: await listPosts(sql, provider, 30),
    };
  }
  return { ok: true, storageConfigured: mediaStorageConfigured(), providers, xAds: { ...(()=>{const c=directProviderConfig("x_ads",request);return {configured:c.configured,missing:c.missing,redirectUri:c.redirectUri};})(), connection: publicConnection(await loadConnection(sql, "x_ads")) }, windsorAds: { x: { configured: windsorAdsConfigured("x") }, linkedin: { configured: windsorAdsConfigured("linkedin") } } };
}

async function prepareMedia(sql: Sql, user: SessionUser, provider: DirectProvider, body: Record<string, any>) {
  if (!mediaStorageConfigured()) throw new Error("تخزين R2 غير مضبوط؛ لا يمكن رفع الملفات للنشر المباشر");
  const mimeType = clean(body.mimeType).toLowerCase();
  const fileSize = Number(body.fileSize);
  const limits = MEDIA_LIMITS[provider];
  if (!limits.types.has(mimeType)) throw new Error(`صيغة الملف (${mimeType || "غير معروفة"}) غير مدعومة لهذه المنصة`);
  if (!Number.isFinite(fileSize) || fileSize <= 0) throw new Error("حجم الملف غير صالح");
  if (fileSize > limits.maxBytes) throw new Error("حجم الملف أكبر من الحد المسموح لهذه المنصة");
  const duration = Number(body.durationSec);
  const id = crypto.randomUUID();
  const now = new Date();
  const key = `marketing/direct-publish/${provider}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${id}/${safeFileName(body.fileName)}`;
  await sql`delete from marketing.direct_social_posts where status='draft' and created_at<now()-interval '2 days'`;
  await sql`
    insert into marketing.direct_social_posts(id,provider,kind,status,media_key,media_name,media_type,media_size,duration_sec,created_by,settings)
    values(${id}::uuid,${provider},${mimeType.startsWith("video/") ? "video" : "image"},'draft',${key},${clean(body.fileName).slice(0, 200) || null},${mimeType},${Math.round(fileSize)},${Number.isFinite(duration) && duration > 0 ? duration : null},${user.id}::uuid,${sql.json({ width: Number(body.width) || null, height: Number(body.height) || null })})
  `;
  return { ok: true, postId: id, uploadUrl: createUploadUrl(key, 3600) };
}

async function cancelDraft(sql: Sql, provider: DirectProvider, postId: unknown) {
  const post = await loadPost(sql, provider, postId);
  if (post.status !== "draft") throw new Error("لا يمكن حذف منشور تم إرساله");
  await sql`delete from marketing.direct_social_posts where id=${post.id}::uuid and status='draft'`;
  const [shared] = await sql<{ count: number }[]>`select count(*)::int as count from marketing.direct_social_posts where media_key=${post.media_key}`;
  if (!shared?.count) await fetch(createDeleteUrl(post.media_key), { method: "DELETE" }).catch(() => undefined);
  return { ok: true };
}

async function publish(sql: Sql, user: SessionUser, provider: DirectProvider, body: Record<string, any>) {
  const post = await loadPost(sql, provider, body.postId);
  if (provider === "tiktok") return startTikTokPublish(sql, user, post, normalizeTikTokPublishInput(body));
  if (provider === "snapchat") return startSnapchatPublish(sql, user, post, normalizeSnapchatPublishInput(body, clean(post.media_type).toLowerCase()));
  if (provider === "youtube") return startYouTubePublish(sql, user, post, normalizeYouTubePublishInput(body));
  return startMetaPublish(sql, user, post, normalizeMetaPublishInput(body, clean(post.media_type).toLowerCase()));
}

async function continueUpload(sql: Sql, user: SessionUser, provider: DirectProvider, postId: string) {
  if (provider === "tiktok") return continueTikTokUpload(sql, user, postId);
  if (provider === "snapchat") return continueSnapchatUpload(sql, user, postId);
  if (provider === "youtube") return continueYouTubeUpload(sql, user, postId);
  const post = await loadPost(sql, provider, postId);
  return { ok: true, post: publicPost(post), done: true };
}

async function refreshStatus(sql: Sql, provider: DirectProvider, postId: string) {
  if (provider === "tiktok") return refreshTikTokPostStatus(sql, postId);
  if (provider === "snapchat") return refreshSnapchatPostStatus(sql, postId);
  if (provider === "youtube") return refreshYouTubePostStatus(sql, postId);
  return refreshMetaPostStatus(sql, postId);
}

async function refreshPending(sql: Sql, provider: DirectProvider) {
  const rows = await sql<{ id: string }[]>`
    select id::text from marketing.direct_social_posts
    where provider=${provider} and status in ('processing','submitted') and created_at>now()-interval '7 days'
    order by created_at desc limit 10
  `;
  const errors: string[] = [];
  for (const row of rows) {
    try { await refreshStatus(sql, provider, row.id); } catch (error: any) { errors.push(clean(error?.message)); }
  }
  return { ok: true, refreshed: rows.length, errors, posts: await listPosts(sql, provider, 30) };
}

async function overview(sql: Sql, provider: DirectProvider) {
  if (provider === "tiktok") return tiktokOverview(sql);
  if (provider === "snapchat") return snapchatOverview(sql);
  if (provider === "youtube") return youtubeOverview(sql);
  return metaOverview(sql);
}


async function disconnect(sql: Sql, user: SessionUser, provider: DirectProvider) {
  if (provider === "tiktok") return disconnectTikTok(sql, user);
  if (provider === "snapchat") return disconnectSnapchat(sql, user);
  if (provider === "youtube") return disconnectYouTube(sql, user);
  return disconnectMeta(sql, user);
}

async function startOAuth(sql: Sql, user: SessionUser, provider: DirectProvider, request: VercelRequest) {
  if (provider === "tiktok") return startTikTokOAuth(sql, user, request);
  if (provider === "snapchat") return startSnapchatOAuth(sql, user, request);
  if (provider === "youtube") return startYouTubeOAuth(sql, user, request);
  return startMetaOAuth(sql, user, request);
}

export function requiredDirectPublishPermission(method: string, action: string) {
  if (method === "GET") return "marketing.platforms.view";
  if (action === "tracking_bind") return "marketing.lead_forms.edit";
  if (action === "set_campaign_exclusions") return "marketing.campaign.edit";
  if (DIRECT_PUBLISH_CONNECT_ACTIONS.has(action)) return "marketing.connections.manage";
  if (DIRECT_PUBLISH_POST_ACTIONS.has(action)) return "marketing.publish.now";
  return "marketing.platforms.view";
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  try {
    await ensureAccessControlSchema();
    await ensureDirectSocialSchema();
    const user = await requireUser(request, response);
    if (!user) return;
    const sql = getSql();
    if (request.method === "GET") {
      if (!hasPermission(user, "marketing.platforms.view")) return response.status(403).json({ ok: false, error: "لا توجد صلاحية لمشاهدة النشر المباشر" });
      return response.status(200).json(await status(sql, request));
    }
    if (request.method !== "POST") return response.status(405).json({ ok: false, error: "Method not allowed" });
    const body = bodyObject(request);
    const action = clean(body.action);
    const permission = requiredDirectPublishPermission("POST", action);
    if (!hasPermission(user, permission)) return response.status(403).json({ ok: false, error: "لا توجد صلاحية لتنفيذ هذا الإجراء" });
    if (action === "set_campaign_exclusions") {
      return response.status(200).json(await setCampaignExclusions(sql, { items: body.items, excluded: body.excluded !== false }, user.id));
    }
    // X and LinkedIn Ads are read-only reports from Windsor.ai. They have no OAuth,
    // publishing or database state, so they never go through the DirectProvider flow.
    if (action === "windsor_ads" || action === "windsor_ads_details") {
      const windsorQuery = {
        platform: body.platform, accountId: clean(body.adAccountId), campaignId: clean(body.campaignId),
        datePreset: clean(body.datePreset), since: clean(body.since), until: clean(body.until), fresh: body.forceRefresh === true,
      };
      // X: read straight from X Ads when it is connected; if that read fails, fall back to Windsor and say why.
      let directFailure = "";
      const exclusions = action === "windsor_ads" ? await listCampaignExclusions(sql) : [];
      const listedOverview = async (result: any) => {
        const platform = String(windsorQuery.platform);
        const shown: any = applyCampaignExclusions(platform, await includeAdsCatalogCampaigns(sql, platform, result, windsorQuery.accountId), exclusions);
        // A hidden account must not stay selected.
        if (shown.accounts?.length && !shown.accounts.some((a: any) => a.id === shown.selectedAccountId)) {
          const next = shown.accounts[0].id;
          return { ...applyCampaignExclusions(platform, await includeAdsCatalogCampaigns(sql, platform, result, next), exclusions), selectedAccountId: next };
        }
        return shown;
      };
      if (windsorQuery.platform === "x" && await xAdsConnected(sql)) {
        try {
          const direct: any = action === "windsor_ads" ? await xAdsOverview(sql, windsorQuery) : await xAdsCampaignDetails(sql, windsorQuery);
          // Windsor is the backup source: it only fills what X direct did not return, one source per campaign.
          let backup: any = null;
          if (windsorAdsConfigured("x")) {
            try { backup = action === "windsor_ads" ? await windsorAdsOverview({ ...windsorQuery, accountId: direct.selectedAccountId || windsorQuery.accountId }) : await windsorAdsCampaignDetails(windsorQuery); } catch { backup = null; }
          }
          return response.status(200).json(action === "windsor_ads" ? await listedOverview(mergeXOverview(direct, backup)) : mergeXDetails(direct, backup));
        }
        catch (error: any) { directFailure = clean(error?.message) || "تعذرت القراءة المباشرة من X"; }
      }
      const windsorResult: any = action === "windsor_ads" ? await windsorAdsOverview(windsorQuery) : await windsorAdsCampaignDetails(windsorQuery);
      if (directFailure) windsorResult.warnings = [...(windsorResult.warnings || []), `تعذرت القراءة المباشرة من X (${directFailure}) فعُرضت بيانات Windsor.ai.`];
      return response.status(200).json(action === "windsor_ads" ? await listedOverview(windsorResult) : windsorResult);
    }
    const provider = providerFrom(body.provider);
    const postId = clean(body.postId);
    // Campaign drill-down is a read-only operation under marketing.platforms.view.
    // Never use publishing permissions or update provider objects for this action.
    if (action === "tracking_bind") return response.status(200).json(await bindTrackingLink(sql,provider,body));
    if (action === "ads_details") {
      const query = {
        accountId: clean(body.adAccountId), campaignId: clean(body.campaignId),
        datePreset: clean(body.datePreset), since: clean(body.since), until: clean(body.until),
      };
      const useWindsor = provider === "snapchat" && windsorDirectEnabled();
      // Windsor may omit the whole campaign in a short period. Its saved, verified
      // identity is enough to request that period without borrowing old metrics.
      const saved = useWindsor ? await readDirectCatalogDetails(sql,provider,query.accountId,query.campaignId).catch(()=>null) : null;
      const details = provider === "snapchat"
        ? useWindsor ? await windsorDirectCampaignDetails({...query,fresh:body.forceRefresh===true,knownCampaign:saved?{name:saved.campaignName}:undefined}) : await snapchatAdsCampaignDetails(sql,query)
        : provider === "youtube"
        ? await googleAdsCampaignDetails(sql, query)
        : provider === "tiktok"
          ? await tiktokAdsCampaignDetails(sql, request, query)
          : await metaAdsCampaignDetails(sql, query);
      // Provider APIs remain read-only; the verified hierarchy is cached locally for attribution.
      let crmTracking:any={start:null,rows:[]};
      try {
        await syncTrackingCatalog(sql,provider,query.accountId,query.campaignId,details,clean(details.campaignName),clean(details.objective));
        if(useWindsor){
          const known=await readDirectCatalogDetails(sql,provider,query.accountId,query.campaignId).catch(()=>null);
          if(known&&(body.forceRefresh===true||!known.ads.length||known.groups.some(g=>!known.ads.some(a=>a.groupId===g.groupId)))){
            try{await refreshSnapchatLinkCatalog(sql,query.accountId,query.campaignId);}catch{/* keep verified identities and exact-period metrics */}
          }
        }
        const range=trackingPeriod(provider==='snapchat'&&!useWindsor?'maximum':query.datePreset,query.since,query.until,details.period);
        crmTracking=await campaignTrackingRows(sql,provider,query.accountId,query.campaignId,range.from,range.to);
      } catch(error:any){crmTracking={start:null,rows:[],error:clean(error?.message)||'تعذر قراءة نتائج CRM'};}
      const display=await includeDirectCatalogDetails(sql,provider,query.accountId,query.campaignId,details);
      return response.status(200).json({...display,crmTracking,canBindTracking:hasPermission(user,'marketing.lead_forms.edit')});
    }
    switch (action) {
      case "start_oauth": return response.status(200).json(await startOAuth(sql, user, provider, request));
      case "disconnect": return response.status(200).json(await disconnect(sql, user, provider));
      case "meta_select_page": return response.status(200).json(await selectMetaPage(sql, user, body.pageId));
      case "prepare_media": return response.status(200).json(await prepareMedia(sql, user, provider, body));
      case "cancel_draft": return response.status(200).json(await cancelDraft(sql, provider, postId));
      case "tiktok_creator_info": return response.status(200).json(await tiktokCreatorInfo(sql));
      case "publish": return response.status(200).json(await publish(sql, user, provider, body));
      case "continue_upload": return response.status(200).json(await continueUpload(sql, user, provider, postId));
      case "refresh_status": return response.status(200).json(await refreshStatus(sql, provider, postId));
      case "refresh_pending": return response.status(200).json(await refreshPending(sql, provider));
      case "overview": return response.status(200).json(await overview(sql, provider));
      case "ads": {
        const payload=await adCampaignOverview(sql,request,provider,body);
        return response.status(200).json(applyCampaignExclusions(provider,await includeDirectCatalog(sql,provider,payload,body),await listCampaignExclusions(sql)));
      }
      case "tiktok_ads_connect": return response.status(200).json(await startTikTokAdsOAuth(sql, user, request));
      case "tiktok_ads_disconnect": return response.status(200).json(await disconnectTikTokAds(sql, user));
      case "x_ads_connect": return response.status(200).json(await startXAdsOAuth(sql, user, request));
      case "x_ads_disconnect": return response.status(200).json(await disconnectXAds(sql, user));
      case "x_ads_probe": return response.status(200).json(await xAdsProbe(sql));
      case "google_ads_connect": return response.status(200).json(await startGoogleAdsOAuth(sql, user, request));
      case "google_ads_disconnect": return response.status(200).json(await disconnectGoogleAds(sql, user));
      case "preview_url": {
        const post = await loadPost(sql, provider, postId);
        return response.status(200).json({ ok: true, url: createDownloadUrl(post.media_key, 900) });
      }
      default: return response.status(400).json({ ok: false, error: "الإجراء غير مدعوم" });
    }
  } catch (error: any) {
    console.error("Direct publish API failed", error);
    const message = clean(error?.message) || "تعذر تنفيذ العملية";
    if (!response.headersSent) return response.status(/صلاحية/.test(message) && /لا توجد/.test(message) ? 403 : 400).json({ ok: false, error: message });
  }
}

// OAuth return URLs: /api/tiktok/callback, /api/snapchat/callback, /api/meta/callback, /api/youtube/callback, /api/google-ads/callback
export function directSocialCallback(provider: DirectStoreKey) {
  return async (request: VercelRequest, response: VercelResponse) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    let origin = "";
    try { origin = requestOrigin(request); } catch { origin = ""; }
    try {
      if (request.method !== "GET") return response.status(405).send("Method not allowed");
      await ensureAccessControlSchema();
      await ensureDirectSocialSchema();
      const user = await getSessionUser(request);
      if (!user) throw new Error("انتهت جلسة الدخول. ارجع إلى المنصة وابدأ الربط من جديد.");
      if (!hasPermission(user, "marketing.connections.manage")) throw new Error("لا توجد صلاحية لإدارة ربط المنصات");
      const sql = getSql();
      const result = provider === "tiktok" ? await completeTikTokCallback(sql, user, request)
        : provider === "tiktok_ads" ? await completeTikTokAdsCallback(sql, user, request)
        : provider === "google_ads" ? await completeGoogleAdsCallback(sql, user, request)
        : provider === "x_ads" ? await completeXAdsCallback(sql, user, request)
        : provider === "snapchat" ? await completeSnapchatCallback(sql, user, request)
          : provider === "youtube" ? await completeYouTubeCallback(sql, user, request)
            : await completeMetaCallback(sql, user, request);
      return response.status(result.status === "error" ? 400 : 200).send(popupHtml({ provider, ...result }));
    } catch (error: any) {
      console.error("Direct social OAuth callback failed", { provider, error });
      return response.status(400).send(popupHtml({ provider, returnOrigin: origin, status: "error", message: clean(error?.message) || "تعذر إكمال الربط" }));
    }
  };
}

// Meta "Data Deletion Request Callback URL": POST /api/meta/data-deletion with signed_request.
export async function metaDataDeletionHandler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "POST") return response.status(405).json({ ok: false, error: "Method not allowed" });
  try {
    await ensureDirectSocialSchema();
    const body = bodyObject(request);
    const signed = clean(body.signed_request || request.query.signed_request);
    const result = await handleMetaDataDeletion(getSql(), signed, requestOrigin(request));
    return response.status(200).json(result);
  } catch (error: any) {
    return response.status(400).json({ ok: false, error: clean(error?.message) || "طلب غير صالح" });
  }
}
