const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createLoader } = require("./marketing-workflow-test-support.cjs");
const root = path.resolve(__dirname, "..");
const readFileSync = fs.readFileSync;
const mod = createLoader(root)("server/_direct-windsor-ads.ts");

(async () => {
const calls = [];
let responder = () => ({ ok: true, status: 200, json: async () => ({ data: [] }) });
globalThis.fetch = async (url, options) => { calls.push({ url: new URL(String(url)), options }); return responder(new URL(String(url))); };
const reply = (rows) => ({ ok: true, status: 200, json: async () => ({ data: rows }) });

// 1. Not configured: no network request, clear note.
delete process.env.WINDSOR_TWITTER_API_KEY; delete process.env.WINDSOR_LINKEDIN_API_KEY;
let r = await mod.windsorAdsOverview({ platform: "x", datePreset: "last_30d" });
assert.equal(r.configured, false); assert.match(r.note, /WINDSOR_TWITTER_API_KEY/); assert.equal(calls.length, 0);
assert.throws(() => mod.windsorAdsPlatform("tiktok"));
assert.equal(mod.windsorAdsPlatform("twitter"), "x");

// 2. X overview from Windsor rows.
process.env.WINDSOR_TWITTER_API_KEY = "SECRET-X-KEY";
responder = (url) => {
  const fields = url.searchParams.get("fields").split(",");
  if (fields.includes("campaign")) return reply([
    { account_id: "18ce55h9pw0", account_name: "MZJ", campaign_id: "c1", campaign: "حملة أ", campaign_status: "ACTIVE", objective: "WEBSITE_CLICKS", currency: "SAR", spend: 120.5, impressions: 5000 },
    { account_id: "18ce55h9pw0", account_name: "MZJ", campaign_id: "c2", campaign: "حملة ب", campaign_status: "PAUSED", objective: "", currency: "SAR", spend: 0, impressions: 0 },
  ]);
  return reply([{ account_id: "18ce55h9pw0", campaign_id: "c1", clicks: 100, url_clicks: 80, engagements: 250, video_total_views: 40 }]);
};
r = await mod.windsorAdsOverview({ platform: "x", datePreset: "last_30d" });
assert.equal(r.configured, true); assert.equal(r.selectedAccountId, "18ce55h9pw0"); assert.equal(r.currency, "SAR");
assert.equal(r.campaigns.length, 2); assert.equal(r.campaigns[0].id, "c1");
assert.equal(r.campaigns[0].spend, 120.5); assert.equal(r.campaigns[0].clicks, 100); assert.equal(r.campaigns[0].engagements, 250);
assert.equal(r.campaigns[0].leads, null, "X has no lead field: unknown, not zero");
assert.equal(r.campaigns[1].clicks, null, "missing metrics stay null, not zero");
assert.ok(calls.every((c) => c.url.hostname === "connectors.windsor.ai" && c.url.pathname === "/twitter"));
assert.ok(calls.every((c) => c.url.searchParams.get("fields").split(",").length <= 9));
assert.ok(calls.every((c) => !c.options || !c.options.method || c.options.method === "GET"));

// 3. Unknown currency hides spend; conflicting duplicate values are unknown, never summed.
responder = (url) => url.searchParams.get("fields").includes("campaign,") || url.searchParams.get("fields").includes(",campaign")
  ? reply([{ account_id: "a", campaign_id: "c1", campaign: "x", spend: 10, impressions: 100 }, { account_id: "a", campaign_id: "c1", campaign: "x", spend: 15, impressions: 100 }])
  : reply([]);
r = await mod.windsorAdsOverview({ platform: "x", datePreset: "last_7d" });
assert.equal(r.campaigns[0].spend, null); assert.equal(r.campaigns[0].impressions, 100);
assert.ok(r.warnings.some((w) => /عملة/.test(w)));

// 4. LinkedIn maps leads from oneclickleads and uses its own key and connector.
process.env.WINDSOR_LINKEDIN_API_KEY = "SECRET-LI-KEY";
calls.length = 0;
responder = (url) => url.searchParams.get("fields").includes("campaign_objective_type")
  ? reply([{ account_id: "L1", account_name: "MZJ LI", campaign_id: "k1", campaign: "ليدز", campaign_status: "ACTIVE", campaign_objective_type: "LEAD_GENERATION", currency: "USD", spend: 50, impressions: 2000 }])
  : reply([{ account_id: "L1", campaign_id: "k1", clicks: 40, oneclickleads: 5, video_views: 9 }]);
r = await mod.windsorAdsOverview({ platform: "linkedin", datePreset: "this_month" });
assert.equal(r.campaigns[0].leads, 5); assert.equal(r.campaigns[0].costPerLead, 10); assert.equal(r.campaigns[0].objective, "LEAD_GENERATION");
assert.ok(calls.every((c) => c.url.pathname === "/linkedin" && c.url.searchParams.get("api_key") === "SECRET-LI-KEY"));

// 5. Upstream failure never leaks the key or URL.
responder = () => ({ ok: false, status: 401, json: async () => ({}) });
await assert.rejects(() => mod.windsorAdsOverview({ platform: "x", datePreset: "last_30d", fresh: true }), (e) => /HTTP 401/.test(e.message) && !/SECRET|api_key|connectors\.windsor/.test(e.message));

// 6. Details: exact campaign only, keyed by creative id, rows without an id are omitted.
responder = (url) => {
  const f = url.searchParams.get("fields");
  if (f.includes("promoted_tweet_id")) return reply([
    { account_id: "a", campaign_id: "c1", adgroup: "مجموعة", promoted_tweet_id: "t1", ad_name: "تغريدة 1", spend: 30, impressions: 900, clicks: 20, engagements: 50 },
    { account_id: "a", campaign_id: "c1", adgroup: "مجموعة", promoted_tweet_id: "", ad_name: "بلا معرف", spend: 5, impressions: 10, clicks: 1, engagements: 1 },
    { account_id: "a", campaign_id: "other", adgroup: "g", promoted_tweet_id: "t9", ad_name: "حملة أخرى", spend: 99, impressions: 1, clicks: 1, engagements: 1 },
  ]);
  return reply([{ account_id: "a", account_name: "A", campaign_id: "c1", campaign: "حملة أ", campaign_status: "ACTIVE", objective: "", currency: "SAR", spend: 35, impressions: 910 }]);
};
const d = await mod.windsorAdsCampaignDetails({ platform: "x", accountId: "a", campaignId: "c1", datePreset: "last_30d", fresh: true });
assert.equal(d.campaignName, "حملة أ"); assert.equal(d.ads.length, 1); assert.equal(d.ads[0].adId, "t1"); assert.equal(d.ads[0].spend, 30);
assert.ok(d.warnings.some((w) => /بلا معرّف/.test(w)));
await assert.rejects(() => mod.windsorAdsCampaignDetails({ platform: "x", accountId: "a", campaignId: "nope", datePreset: "last_30d", fresh: true }), /لم تظهر/);

// 7. Wiring: read-only action, own permission path, UI tabs, no Windsor write verbs.
const handler = readFileSync("server/marketing/direct-publish.ts", "utf8");
assert.match(handler, /action === "windsor_ads" \|\| action === "windsor_ads_details"/);
assert.ok(handler.indexOf('"windsor_ads"') < handler.indexOf("providerFrom(body.provider)"));
assert.doesNotMatch(handler, /DIRECT_PUBLISH_(CONNECT|POST)_ACTIONS = new Set\([^)]*windsor_ads/);
const source = readFileSync("server/_direct-windsor-ads.ts", "utf8");
assert.doesNotMatch(source, /method:\s*['"](POST|PUT|PATCH|DELETE)/);
assert.doesNotMatch(source, /_direct-snapchat\.js|marketing\.direct_social/);
const ui = readFileSync("src/marketing/pages/DirectPublishPage.tsx", "utf8");
for (const text of ["WindsorAdsPanel", "windsor_ads_details", "WINDSOR_TWITTER_API_KEY", "WINDSOR_LINKEDIN_API_KEY", "قراءة فقط · عبر Windsor.ai"]) assert.ok(ui.includes(text), text);
console.log("direct windsor x/linkedin checks OK");

})().catch((error) => { console.error(error); process.exit(1); });
