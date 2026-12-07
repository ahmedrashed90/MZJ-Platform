import { readFile } from "node:fs/promises";
import crypto from "node:crypto";

// Direct TikTok / Snapchat / Meta / YouTube publishing must stay independent from the existing integrations.
const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");
const files = {
  social: await read("server/_direct-social.ts"),
  tiktok: await read("server/_direct-tiktok.ts"),
  snapchat: await read("server/_direct-snapchat.ts"),
  meta: await read("server/_direct-meta.ts"),
  youtube: await read("server/_direct-youtube.ts"),
  handler: await read("server/marketing/direct-publish.ts"),
  api: await read("api/index.ts"),
  permissions: await read("server/_api-permissions.ts"),
  page: await read("src/marketing/pages/DirectPublishPage.tsx"),
  app: await read("src/App.tsx"),
  layout: await read("src/marketing/MarketingLayout.tsx"),
  sidebar: await read("src/components/Sidebar.tsx"),
  legacy: await read("server/_platform-connections.ts"),
  tiktokAds: await read("server/_direct-tiktok-ads.ts"),
  legacyTikTokAds: await read("server/_marketing-tiktok-ads.ts"),
};
const failures = [];
const expect = (label, condition) => { if (!condition) failures.push(label); };

expect("separate tables", files.social.includes("marketing.direct_social_connections") && !files.social.includes("insert into marketing.platform_connections"));
expect("TikTok uses dedicated keys", files.tiktok.includes("TIKTOK_DIRECT_CLIENT_KEY") && !/process\.env\.TIKTOK_CLIENT_KEY\b/.test(files.tiktok));
expect("Meta uses dedicated app", files.meta.includes("META_DIRECT_APP_ID") && !/process\.env\.META_APP_ID\b/.test(files.meta));
expect("Snapchat keys", files.snapchat.includes("SNAPCHAT_CLIENT_ID") && files.snapchat.includes("snapchat-profile-api"));
expect("legacy TikTok connection untouched", files.legacy.includes('process.env.TIKTOK_CLIENT_KEY') && !files.legacy.includes("direct_social"));
for (const route of ["marketing/direct-publish", "tiktok/callback", "snapchat/callback", "meta/callback", "youtube/callback", "meta/data-deletion"]) {
  expect(`api route ${route}`, files.api.includes(`["${route}"`));
}
expect("callbacks are public routes", files.permissions.includes('route === "tiktok/callback"') && files.permissions.includes('route === "meta/data-deletion"'));
expect("publish requires publish.now", files.permissions.includes('"marketing.publish.now", "marketing", "publish_prep", "direct_publish"'));
expect("connect requires connections.manage", files.permissions.includes('"marketing.connections.manage", "marketing", "platforms", "direct_publish_connect"'));
expect("page route", files.app.includes('path="direct-publish"') && files.app.includes('"/data-deletion"'));
expect("nav links", files.layout.includes("/marketing/direct-publish") && files.sidebar.includes("/marketing/direct-publish"));

// TikTok Direct Post UX requirements.
expect("TikTok creator info fetched", files.page.includes("tiktok_creator_info"));
expect("TikTok privacy has no default", files.page.includes('useState("")') && files.page.includes('<option value="" disabled>'));
expect("TikTok interactions unchecked by default", files.page.includes("const [allowComment, setAllowComment] = useState(false)"));
expect("TikTok disclosure texts", files.page.includes("You need to indicate if your content promotes yourself, a third party, or both.")
  && files.page.includes("Branded content visibility cannot be set to private.")
  && files.page.includes("Music Usage Confirmation") && files.page.includes("Branded Content Policy")
  && files.page.includes("Paid partnership") && files.page.includes("Promotional content"));
expect("TikTok processing notice", files.page.includes("It may take a few minutes for the content to process and be visible on your profile"));
expect("TikTok server requires consent", files.tiktok.includes("input.consent") && files.tiktok.includes('privacyLevel === "SELF_ONLY"'));
expect("TikTok chunk plan", files.tiktok.includes("SINGLE_CHUNK_MAX = 64 * MB") && files.tiktok.includes("Math.floor(size / CHUNK_SIZE)"));

// Snapchat chained CBC encryption must equal one-shot encryption of the whole file.
const partSize = 31 * 16 * 64; // scaled-down part size, still a multiple of the AES block
const key = crypto.randomBytes(32);
const iv = crypto.randomBytes(16);
for (const size of [1, 15, 16, partSize, partSize + 1, partSize * 3, partSize * 3 + 7]) {
  const plain = crypto.randomBytes(size);
  const oneShot = (() => { const c = crypto.createCipheriv("aes-256-cbc", key, iv); return Buffer.concat([c.update(plain), c.final()]); })();
  const parts = Math.max(1, Math.ceil(size / partSize));
  let chain = iv;
  const out = [];
  for (let index = 0; index < parts; index += 1) {
    const chunk = plain.subarray(index * partSize, Math.min(size, (index + 1) * partSize));
    const cipher = crypto.createCipheriv("aes-256-cbc", key, chain);
    cipher.setAutoPadding(index === parts - 1);
    const encrypted = Buffer.concat([cipher.update(chunk), cipher.final()]);
    out.push(encrypted);
    chain = encrypted.subarray(encrypted.length - 16);
  }
  expect(`Snapchat CBC chaining size=${size}`, Buffer.concat(out).equals(oneShot));
}
expect("Snapchat part size is AES aligned", (31 * 1024 * 1024) % 16 === 0 && 31 * 1024 * 1024 + 16 <= 32 * 1024 * 1024);

// Meta campaigns: every ad account, full paging, custom ranges, filters in the UI.
expect("Meta ads follow Graph paging", files.meta.includes("async function graphAll(") && files.meta.includes("paging") && files.meta.includes("cursors"));
expect("Meta ads support all accounts", files.meta.includes('requested === "all"') && files.page.includes('<option value="all">كل الحسابات'));
expect("Meta ads support custom date range", files.meta.includes("time_range") && files.handler.includes("since: clean(body.since)"));
expect("Meta ads totals are per currency", files.meta.includes("byCurrency"));
expect("Meta ads UI filters", ["statusFilter", "objectiveFilter", "deliveryOnly", "exportCsv"].every((token) => files.page.includes(token)));
// Meta stories for Facebook Page + Instagram.
expect("Meta story format accepted", files.meta.includes('clean(body.format) === "story"'));
expect("Instagram story container", files.meta.includes('media_type: "STORIES"'));
expect("Facebook photo + video stories", files.meta.includes("/photo_stories") && files.meta.includes("/video_stories") && files.meta.includes('upload_phase: "finish"'));
expect("Story composer switch", files.page.includes('setFormat("story")'));

// TikTok campaigns through a separate TikTok for Business app (read-only).
expect("TikTok ads uses its own env", files.tiktokAds.includes("TIKTOK_ADS_DIRECT_APP_ID") && files.tiktokAds.includes("TIKTOK_ADS_DIRECT_SECRET"));
expect("TikTok ads is read-only", !/method:\s*"POST"/.test(files.tiktokAds.replace(/oauth2\/access_token[\s\S]*?timeoutMs: 25000,\s*\}\);/, "")));
expect("TikTok ads follows paging", files.tiktokAds.includes("page_info") && files.tiktokAds.includes("total_page"));
expect("TikTok ads lifetime + ranges", files.tiktokAds.includes("query_lifetime") && files.tiktokAds.includes("MAX_RANGE_DAYS"));
expect("TikTok ads callback route", files.api.includes('["tiktok-ads/callback", directSocialCallback("tiktok_ads")]') && files.permissions.includes('route === "tiktok-ads/callback"'));
expect("TikTok ads schema v2", files.social.includes("DIRECT_SOCIAL_SCHEMA_VERSION = 3") && files.social.includes("'tiktok_ads'"));
expect("Legacy TikTok Ads MCP untouched", !files.legacyTikTokAds.includes("direct_social") && !files.tiktokAds.includes("tiktok_ads_mcp_credentials"));
expect("Campaigns tab on TikTok", files.page.includes('<CampaignsPanel key={tab} provider={tab} />') && files.page.includes("TikTokAdsConnection"));

// YouTube direct publishing (separate Google OAuth client, resumable upload, no campaigns tab).
expect("YouTube uses dedicated client", files.youtube.includes("YOUTUBE_DIRECT_CLIENT_ID") && files.youtube.includes("YOUTUBE_DIRECT_CLIENT_SECRET") && !/process\.env\.(GOOGLE|YOUTUBE)_CLIENT_ID\b/.test(files.youtube));
expect("YouTube only the two approved scopes", files.youtube.includes("youtube.upload") && files.youtube.includes("youtube.readonly") && !files.youtube.includes("youtube.force-ssl") && !/auth\/youtube["`\s]/.test(files.youtube));
expect("YouTube OAuth offline + PKCE", files.youtube.includes('"access_type", "offline"') && files.youtube.includes("code_challenge_method"));
expect("YouTube resumable upload", files.youtube.includes("uploadType") && files.youtube.includes("resumable") && files.youtube.includes("Content-Range") && files.youtube.includes("CHUNK_SIZE = 16 * MB") && (16 * 1024 * 1024) % (256 * 1024) === 0);
expect("YouTube requires made-for-kids + consent", files.youtube.includes("selfDeclaredMadeForKids") && files.youtube.includes("body.consent !== true") && files.youtube.includes('typeof body.madeForKids !== "boolean"'));
expect("YouTube callback route", files.api.includes('["youtube/callback", directSocialCallback("youtube")]') && files.permissions.includes('route === "youtube/callback"'));
expect("YouTube schema allows provider", files.social.includes("'tiktok','snapchat','meta','youtube'") && files.social.includes('"youtube"'));
expect("YouTube wired in handler", ["startYouTubeOAuth", "startYouTubePublish", "continueYouTubeUpload", "refreshYouTubePostStatus", "youtubeOverview", "disconnectYouTube", "completeYouTubeCallback"].every((token) => files.handler.includes(token)));
expect("YouTube has no campaigns", files.handler.includes("الحملات غير متاحة لليوتيوب") && files.page.includes('if (tab !== "youtube") list.push'));
expect("YouTube tab UI", files.page.includes("<YouTubeComposer") && files.page.includes("<YouTubeInsights") && files.page.includes('youtube: { label: "YouTube"'));
expect("YouTube does not touch legacy connection", !files.youtube.includes("platform_connections") && !files.legacy.includes("direct_social"));

if (failures.length) {
  console.error("Direct social publish check failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log("Direct social publish check passed.");
