/* MZJ V16 FORWARD ONLY - complete worker based on V15.1, compatible with V15.0.1 KV.
 * Keep existing bindings, variables, registry, seen keys and cron configuration.
 * Set MZJ_ATTRIBUTION_START_AT to the UTC timestamp returned by activation SQL.
 * Pause scheduled imports during deployment; enable only after timestamp is configured.
 * No historical advertising rows are sent after activation. Missing trustworthy dates are skipped in dynamic imports and visible in results. Check preview before re-enabling.
 * Do NOT reset KV or use restart endpoints. New leads with native IDs use a stable cross-sheet event key.
 * TikTok lead ID and timestamp alone cannot prove ad attribution. No fabricated IDs.
 */
/*
 * V15 OPERATOR QUICK GUIDE (THIS IS THE COMPLETE WORKER, NOT A PATCH)
 *
 * Cloudflare: keep all previous bindings/secrets exactly as configured.
 * 1) Publish/Deploy this whole file as a Cloudflare Worker (ES module).
 * 2) Visit https://YOUR-WORKER.DOMAIN/admin and sign in (existing credentials).
 * 3) Under "إضافة رابط شيت مستقل", choose Meta, Snapchat, or TikTok.
 * 4) Add one DIFFERENT Google Sheets URL per campaign/file, e.g.:
 *      https://docs.google.com/spreadsheets/d/FILE_A/edit#gid=0
 *      https://docs.google.com/spreadsheets/d/FILE_B/edit#gid=0
 *      https://docs.google.com/spreadsheets/d/e/PUB_C/pub?gid=123&single=true&output=tsv
 *    All may be assigned to the SAME platform and remain separate records.
 * 5) Pick the correct name/phone columns and whether row 1 is a header.
 * 6) Save, verify the preview. It is disabled at first for safety.
 * 7) Press "تشغيل" on the new link, only after confirming historical rows.
 *    The existing DYNAMIC_SCHEDULED_ENABLED + Cloudflare cron will import it.
 * 8) Deleting an existing sheet is NOT required. Never erase IMPORT_STATE_KV.
 * 9) For standard share links, "Anyone with link / Viewer" is required;
 *    otherwise use Google Sheets File > Share > Publish to web as TSV.
 * 10) If you use Apps Script automatic tab discovery with MULTIPLE published
 *     spreadsheet files, set MZJ_DISCOVERY_PUBLISHED_TSV_URL to the published
 *     TSV template for the SINGLE workbook that the Apps Script discovers.
 *     Separate spreadsheet files are always addable MANUALLY via /admin.
 *
 * SAFE MIGRATION: V15 preserves V5 legacy source states, V11 registry and all
 * seen-prefix ledgers. No automatic rescan, migration or cursor reset.
 */

/**
 * MZJ MULTISHEET ADMIN V15 — MULTIPLE INDEPENDENT SHEET LINKS
 *
 * NEW IN V15: MULTIPLE DIFFERENT GOOGLE SPREADSHEET FILES PER PLATFORM
 * - Add as many independent URLs as needed (up to existing 60-sheet cap).
 * - Different spreadsheet IDs / different campaign files work under the SAME
 *   Snapchat, Meta or TikTok source. Each URL has a separate registry entry,
 *   independent per-link KV seen ledger and independent last-run status.
 * - Accept Google Sheets share/edit links (including #gid), public TSV export
 *   links, and Publish-to-web TSV links. Links are canonicalized for dedup.
 * - Google Sheets must be viewable without authentication by Cloudflare Worker:
 *   choose Anyone with the link / Viewer, or Publish to web (TSV).
 * - Newly linked sheets start DISABLED: preview first, then enable explicitly.
 * - Existing registered sheets, legacy 3 source KV cursors, CRM API payloads,
 *   existing seen ledgers, and old scheduled flags are retained unchanged.
 * - Never replace an old sheet URL to add a different campaign: ADD A NEW ENTRY.
 * - Auto discovery is scoped to one explicitly selected published workbook;
 *   it does not combine gid values across unrelated Google Sheets files.
 * - META sheet can optionally select a fixed FB/IG platform if new campaign
 *   file has no Platform column. Existing dynamic sheet defaults are kept.
 *
 * ADD TO CLOUDFLARE (Secrets / Bindings):
 *   IMPORT_STATE_KV          existing KV Namespace binding (keep unchanged)
 *   IMPORT_SECRET            existing API import secret (keep unchanged)
 *   MZJ_GATEWAY_SECRET       existing CRM gateway secret (keep unchanged)
 *   SHEETS_ADMIN_PASSWORD    NEW: strong secret at least 16 characters
 *   DYNAMIC_SCHEDULED_ENABLED=true   after successful manual test
 *   SCHEDULED_V6_IMPORT_ENABLED=false (keep old V10 legacy cron off)
 *
 * ADD A CRON TRIGGER: every 5 minutes (see deployment instructions)
 * ADMIN PAGE: https://<worker-domain>/admin
 * Browser will request Basic login (username: admin, password: SHEETS_ADMIN_PASSWORD)
 *
 * New sheets: Publish-to-web TSV URL including gid and single=true,
 * choose the name and phone columns, source type and whether row 1 is a header.
 * Each newly created sheet has independent identity ledger in same KV namespace.
 * The V10 legacy 3 source cursors and Snapchat restart endpoint are preserved.
 * Rows can be reordered; an identical name+phone in a headerless sheet is
 * treated as the same lead, unless the sheet exposes a distinct lead_id / id.
 * No automation runs until a Cron trigger exists and the new flag is enabled.
 * Legacy source sourceCode defaults and CRM routing are preserved.
 * Never submit scientific-notation mobile numbers: they will be rejected.
 */
/**
 * ============================================================================
 * MZJ CRM - SNAPCHAT / META / TIKTOK - 3 TSV WORKER V10 CLEAN (COMPLETE SOURCE)
 * ============================================================================
 * Platform: Cloudflare Workers (ES module), Cloudflare KV, MZJ CRM API.
 *
 * THREE INDEPENDENT SHEETS
 *   Snapchat: SNAPCHAT_TSV_URL, NO HEADER, J=name, K=phone, start index 0.
 *   Meta:     META_TSV_URL, HEADER IN ROW 1, M=name, N=phone, start index 0.
 *   TikTok:   TIKTOK_TSV_URL, separate sheet, columns configured as variables.
 * Each has its own cursor, source code, display name and optional endpoint.
 * TikTok remains OFF until TIKTOK_V6_IMPORT_ENABLED=true.
 *

 * SNAPCHAT RESTART (V10)
 *   - Only POST /admin/snapchat/restart can explicitly restart Snapchat cursor.
 *   - Requires existing IMPORT_SECRET, additional SNAPCHAT_RESET_SECRET,
 *     exact current expectedCursor and confirmation string.
 *   - Scheduled imports must be disabled. META and TIKTOK state untouched.
 *   - Does not delete CRM customers or KV namespace, and does NOT change the
 *     standard monotonic writeState used by live imports.
 *   - Intended only after Snapchat TSV is REPLACED with a new dataset.
 *
 * CURSOR SAFETY (V9)
 *   - Fingerprint/URL/schema changes NEVER automatically reset stored progress.
 *   - A persisted cursor is monotonic: state writes cannot move it backwards.
 *   - META_CURSOR_FLOOR=7 can be set once to recover the known pre-reset
 *     Meta checkpoint after V8 already moved the stored cursor from 7 to 2.
 *     The floor is independent from legacy start-index configuration.
 *   - Never delete KV state or reset existing customers for this upgrade.
 *
 * META PLATFORM SPLIT (V8)
 *   META_PLATFORM_COLUMN=L (default). Each Meta TSV row determines its own origin:
 *   fb -> facebook_lead / فيسبوك ليد, ig -> instagram_lead / إنستجرام ليد.
 *   META_FB_SOURCE_CODE, META_IG_SOURCE_CODE and display names can be configured
 *   ONLY if the CRM endpoint understands a different source enumeration.
 *   Unknown/blank platform codes BLOCK that row; no silent attribution to Meta.
 *   META_NAME_COLUMN=M and META_PHONE_COLUMN=N remain unchanged.
 *   The existing Meta KV cursor and eventId format are deliberately retained.
 *   NOTE: The CRM gateway must recognize facebook_lead / instagram_lead.
 *   The worker cannot override server-side mapping of origin or branch.
 *
 * SOURCE AND PHONE CORRECTIONS IN V7
 *   - For all three sources, phone/mobile/phoneNumber/phone_number use ONLY
 *     the normalized Saudi mobile number 9665xxxxxxxx. No raw p:+/tel: value
 *     is sent in primary phone fields. The mapped phone column in raw payload
 *     is also sanitized (to prevent an API fallback to the unclean raw cell).
 *   - Every source is explicitly identified in source/sourceCode/source_code,
 *     leadSource/lead_source, channel/channelCode, platform/platformKey.
 *   - No waId, preferredContactChannel, communicationChannel or outboundChannel
 *     is set by a sheet import: WhatsApp contact metadata is NOT the lead origin.
 *   - x-mzj-source remains the *transport authentication/routing header*
 *     (legacy tiktok-snapchat by default), separate from the actual lead source.
 *     META_GATEWAY_SOURCE and META_PLATFORM_INBOUND_URL are optional ONLY if
 *     the CRM API supports separate Meta transport routing. Changing a header
 *     alone cannot change undocumented server-side source mapping.
 *   - CRM-created customer source, branch and agent must be verified in CRM.
 *     If the API still labels a NEW Meta lead as TikTok/WhatsApp or assigns
 *     a deleted online branch, that server-side default cannot be fixed by
 *     a worker-only change. V7 does not touch the CRM code or existing leads.
 *
 * COMPATIBILITY WITH LIVE V6 DEPLOYMENT
 *   - Keeps V5 KV namespace state keys, hash/fingerprint fields, event IDs,
 *     retry logic and per-row cursor checkpointing unchanged. Deploying V7
 *     does not intentionally reset Snapchat cursor 10 or Meta cursor 4.
 *   - Keeps V6 Cloudflare variable names, including V6 opt-in flags.
 *     No rename or re-import is required for the new code.
 *
 * IMPORTANT CRM ROUTING CHANGE FROM V5
 *   - This Worker does NOT send any branch, branchId, branchName, department,
 *     section, serviceKey, forced finance/payment type or agent assignment.
 *   - The CRM integration endpoint MUST select agents and the customer's real
 *     branch/department using its CURRENT sales rules (cash AND finance).
 *   - Removing a forced value on this side CANNOT remove server-side defaults.
 *     If CRM still sets 'online' or finance for all leads, fix the CRM handler.
 *   - Newly created leads request initialStatus='...' (default: Arabic
 *     'new customer'). No generic status fields are sent that could overwrite
 *     existing CRM customer statuses on duplicate/updated messages.
 *   - The CRM, not the Worker, is responsible for deduplication and assignment.
 *
 * RETRY / RESUME SAFETY
 *   - Process each source SEQUENTIALLY, STOP at the first failed record.
 *   - Retry transient HTTP 429 / 5xx, timeout and connection failures using
 *     the SAME stable eventId. The CRM must deduplicate by eventId/phone.
 *   - Advance the Cloudflare KV cursor AFTER EACH successful/terminal row,
 *     not only after the entire batch. Failed row remains at the cursor.
 *   - Cursor keys and fingerprint remain compatible with existing V5 state:
 *     V5 progress is preserved; previously accepted leads are not rewound
 *     merely by deploying V6.
 *   - A timeout can occur AFTER the CRM processed the request; do not assume
 *     that a failed HTTP call means a lead was never stored.
 *   - Rows must be APPENDED at the end; inserting or reordering old rows breaks
 *     row-index cursor tracking. Only one live importer per source at a time.
 *   - No auto-generating test leads unless ALLOW_TEST_LEADS=true.
 *
 * REQUIRED BINDINGS / SECRETS
 *   IMPORT_STATE_KV     KV Namespace binding, NOT text or secret
 *   IMPORT_SECRET       Request auth key for x-import-secret header
 *   MZJ_GATEWAY_SECRET  API auth secret, preferably Cloudflare Secret type
 *   SNAPCHAT_TSV_URL    Published TSV for Snapchat (the new 10-row sheet)
 *   META_TSV_URL        Published TSV for Meta 'Sheet 1'
 *   PLATFORM_INBOUND_URL (optional; default is MZJ integration endpoint)
 *
 * RECOMMENDED CONFIG - SNAPCHAT
 *   SNAPCHAT_HEADER_ROW=0
 *   SNAPCHAT_NAME_COLUMN=J
 *   SNAPCHAT_PHONE_COLUMN=K
 *   SNAPCHAT_LIVE_LIMIT=100
 *   SNAPCHAT_V6_START_INDEX=0
 *
 * RECOMMENDED CONFIG - META
 *   META_HEADER_ROW=1
 *   META_NAME_COLUMN=M
 *   META_PHONE_COLUMN=N
 *   META_LIVE_LIMIT=100
 *   META_V6_START_INDEX=1 (retain existing deployment value)
 *   META_CURSOR_FLOOR=7 (required for this deployment to recover V8 reset)
 *   META_CAR_COLUMN=D (optional, if D really holds the vehicle name)
 *
 * RECOMMENDED CONFIG - TIKTOK (DO NOT ENABLE UNTIL ITS NEW SHEET IS READY)
 *   TIKTOK_V6_IMPORT_ENABLED=false
 *   TIKTOK_TSV_URL=<new published TSV>
 *   TIKTOK_HEADER_ROW=1 (or 0 for headerless)
 *   TIKTOK_NAME_COLUMN=<letter or title>
 *   TIKTOK_PHONE_COLUMN=<letter or title>
 *   TIKTOK_V6_START_INDEX=0
 *
 * OTHER VARIABLES
 *   LEAD_INITIAL_STATUS       Default Arabic 'new customer'
 *   SCHEDULED_V6_IMPORT_ENABLED  Retained V6 variable; default false. Cron must ALSO be configured.
 *   PLATFORM_FETCH_TIMEOUT_MS Default 45000 ms, max 120000
 *   PLATFORM_MAX_RETRIES      Default 1, max 3 extra attempts
 *   PLATFORM_RETRY_DELAY_MS   Default 1500 ms, max 15000
 *   PLATFORM_ROW_DELAY_MS     Default 250 ms, max 5000
 *   IMPORT_RUN_BUDGET_MS      Default 120000 ms, max 600000
 *   FULL_SCAN_LIMIT          Default 1000, max 10000
 *   SHEET_FETCH_TIMEOUT_MS   Default 20000
 *   {SOURCE}_V6_CAR_COLUMN    New optional car mapping; old V5 mapping
 *                             remains supported for cursor compatibility
 *   {SOURCE}_SOURCE_CODE / {SOURCE}_SOURCE_NAME
 *   {SOURCE}_PLATFORM_INBOUND_URL / {SOURCE}_GATEWAY_SECRET
 *   {SOURCE}_GATEWAY_SOURCE / {SOURCE}_GENERATION
 *   {SOURCE}_IMPORT_ENABLED  For SNAPCHAT / META (TikTok uses V6 flag)
 *
 * OLD VARIABLES IGNORED FOR START INDEX AND ROUTING
 *   SNAPCHAT_START_INDEX=568 / TIKTOK_START_INDEX=20 (V2 values)
 *   {SOURCE}_V5_START_INDEX / SHARED_START_INDEX / LIVE_IMPORT_START
 *   SCHEDULED_IMPORT_ENABLED (V5 flag; V6 requires fresh opt-in)
 *   SNAPCHAT_CAR_COLUMN / TIKTOK_CAR_COLUMN (old V2 car mappings)
 *   SHARED_TSV_URL / SHARED_SOURCE_CODE
 *   Branch / finance variables are never copied into the outbound payload.
 *
 * ROUTES (requires x-import-secret except / and /health)
 *   GET        / or /health
 *   GET        /env-check
 *   GET        /preview/snapchat?limit=10
 *   GET        /preview/meta?limit=10
 *   GET        /preview/tiktok?limit=10
 *   GET        /debug/state
 *   POST|GET   /live/snapchat  (checkpointed)
 *   POST|GET   /live/meta      (checkpointed)
 *   POST|GET   /live/tiktok    (checkpointed when enabled)
 *   POST|GET   /live/all       (enabled sources sequentially)
 *   POST|GET   /import/snapchat?start=0&limit=10 (NO KV checkpoint)
 *   POST|GET   /import/meta?start=0&limit=10
 *   POST|GET   /import/tiktok?start=0&limit=10
 *   POST|GET   /test/{snapchat|meta|tiktok} (disabled by default)
 *
 * Responses labelled 'updated' are accepted existing leads, NOT proof of a
 * change in CRM source/status. HTTP 202 confirms gateway acceptance, NOT
 * independently verified PostgreSQL persistence or UI source attribution.
 * Inspect actual CRM source, branch, agent and status after importing a NEW lead.
 * ============================================================================
 */

const VERSION = "mzj-multisheet-v16-forward-ad-attribution";
const SERVICE = "mzj-multisheet-admin-import";
const WORKER_CODE = "mzj_multisheet_import";
const DEFAULT_PLATFORM_INBOUND_URL =
  "https://mzj-platform.vercel.app/api/integrations/tiktok-snapchat";
const STATE_PREFIX = "mzj:sheet-lead-import:v5:three-tsv";
const SOURCE_KEYS = ["snapchat", "meta", "tiktok"];

const SOURCE_CONFIGS = {
  snapchat: {
    key: "snapchat", variablePrefix: "SNAPCHAT", urlVariable: "SNAPCHAT_TSV_URL",
    defaultSourceCode: "snapchat_lead", defaultSourceName: "سناب شات ليد",
    defaultHeaderRow: 0, defaultNameColumn: "J", defaultPhoneColumn: "K",
    defaultEnabled: true,
  },
  meta: {
    key: "meta", variablePrefix: "META", urlVariable: "META_TSV_URL",
    defaultSourceCode: "meta_lead", defaultSourceName: "ميتا ليد",
    defaultHeaderRow: 1, defaultNameColumn: "M", defaultPhoneColumn: "N",
    defaultEnabled: true,
  },
  tiktok: {
    key: "tiktok", variablePrefix: "TIKTOK", urlVariable: "TIKTOK_TSV_URL",
    defaultSourceCode: "tiktok_lead", defaultSourceName: "تيك توك ليد",
    defaultHeaderRow: 1, defaultNameColumn: "", defaultPhoneColumn: "",
    defaultEnabled: false,
  },
};

const TRACKING_FIELDS = ["ACCOUNT_ID","CAMPAIGN_ID","AD_SET_ID","AD_GROUP_NAME","AD_ID","AD_NAME","CREATIVE_ID","FORM_ID","FORM_NAME","EXTERNAL_LEAD_ID","DATE"];
const FIELD_HEADERS = {
  NAME: [
    "customerName", "Customer Name", "Full Name", "fullName", "full_name",
    "Name", "name", "اسم العميل", "الاسم بالكامل", "الاسم كامل", "الاسم",
    "Lead Name", "lead_name",
  ],
  FIRST_NAME: [
    "firstName", "First Name", "first_name", "الاسم الأول", "الاسم الاول",
    "First name", "الاسم الشخصي",
  ],
  LAST_NAME: [
    "lastName", "Last Name", "last_name", "اسم العائلة", "الاسم الثاني",
    "Family Name", "Surname",
  ],
  PHONE: [
    "phoneNumber", "Phone Number", "phone_number", "Phone", "phone",
    "Mobile", "mobile", "mobile_number", "Phone number", "phone number",
    "رقم الجوال", "رقم الهاتف", "رقم الموبايل", "الجوال", "الهاتف",
    "رقم التواصل", "رقم جوال العميل", "Mobile Number",
  ],
  CAR: [
    "carName", "car_name", "Car", "car", "vehicleName", "vehicle_name",
    "Vehicle", "Vehicle Name", "اسم السيارة", "السيارة", "نوع السيارة",
    "السيارة المطلوبة", "السياره المطلوبه", "نوع السياره", "الموديل", "Car Model",
  ],
  CAMPAIGN: [
    "campaign_name", "campaignName", "Campaign Name", "Campaign name",
    "Campaign", "campaign", "اسم الحملة", "الحملة", "اسم الحمله",
  ],
  CAMPAIGN_ID: ["campaignId", "campaign_id", "Campaign ID", "campaign id"],
  ACCOUNT_ID: ["adAccountId", "ad_account_id", "accountId", "account_id", "advertiser_id"],
  AD_ID: ["adId", "ad_id", "Ad ID", "ad id"],
  AD_NAME: ["adName", "ad_name", "Ad Name"],
  AD_SET_ID: ["adSquadId", "adSquadID", "ad_squad_id", "adset_id", "adSetId", "ad_set_id", "ad_group_id", "adgroup_id", "Ad Group ID"],
  AD_GROUP_NAME: ["adSquadName", "ad_squad_name", "adset_name", "adSetName", "ad_set_name", "ad_group_name", "adgroup_name", "Ad Group Name"],
  CREATIVE_ID: ["creative_id", "creativeId", "Creative ID"],
  FORM_ID: ["formId", "form_id", "Form ID"],
  FORM_NAME: ["formName", "form_name", "Form Name"],
  EXTERNAL_LEAD_ID: ["leadId", "lead_id", "lead id", "TikTok Lead ID", "id", "Lead ID", "external_lead_id"],
  DATE: [
    "timestamp", "Timestamp", "createdAt", "created_at", "Created At",
    "التاريخ", "تاريخ التسجيل", "وقت الإرسال", "Submitted At", "submitted_at",
    "Date", "تاريخ الإنشاء", "Created Time", "created_time",
    "createTime", "Lead creation time", "Lead Creation Time", "lead_created_at",
  ],
};

function clean(value) {
  return String(value ?? "").trim();
}

function first(...values) {
  for (const value of values) {
    const item = clean(value);
    if (item) return item;
  }
  return "";
}

function nowIso() {
  return new Date().toISOString();
}

function boundedInt(value, fallback, minimum = 0, maximum = 1000000) {
  const raw = clean(value);
  if (!raw) return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(num)));
}

function parseBoolean(value, fallback = false) {
  const raw = clean(value).toLowerCase();
  if (!raw) return fallback;
  if (["true", "1", "yes", "on"].includes(raw)) return true;
  if (["false", "0", "no", "off"].includes(raw)) return false;
  return fallback;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers":
        "content-type,authorization,x-import-secret,x-webhook-secret",
    },
  });
}

function errorText(error) {
  return clean(error?.message || String(error));
}

function configFor(sourceKey) {
  const name = clean(sourceKey).toLowerCase();
  const result = SOURCE_CONFIGS[name] || (/^sheet_[a-f0-9]{24}$/.test(name) ? {
    key: name, variablePrefix: `DYN_${name.toUpperCase()}`,
    urlVariable: `DYN_${name.toUpperCase()}_TSV_URL`,
    defaultSourceCode: "snapchat_lead", defaultSourceName: "ورقة عملاء",
    defaultHeaderRow: 0, defaultNameColumn: "J", defaultPhoneColumn: "K",
    defaultEnabled: true,
  } : undefined);
  if (!result) throw new Error(`Unknown source: ${sourceKey}`);
  return result;
}

function sourceVariable(env, sourceKey, suffix) {
  const config = configFor(sourceKey);
  return env?.[`${config.variablePrefix}_${suffix}`];
}

function sourceUrl(env, sourceKey) {
  return clean(env?.[configFor(sourceKey).urlVariable]);
}

function enabledFlagVariable(sourceKey) {
  // V6 TikTok opt-in is isolated from any leftover V5/V2 enabled variables.
  return sourceKey === "tiktok" ? "TIKTOK_V6_IMPORT_ENABLED"
    : `${configFor(sourceKey).variablePrefix}_IMPORT_ENABLED`;
}

function sourceEnabled(env, sourceKey) {
  const config = configFor(sourceKey);
  return Boolean(sourceUrl(env, sourceKey)) && parseBoolean(
    env?.[enabledFlagVariable(sourceKey)], config.defaultEnabled);
}

function sourceDefinition(env, sourceKey) {
  const config = configFor(sourceKey);
  return {
    key: sourceKey,
    code: first(sourceVariable(env, sourceKey, "SOURCE_CODE"), config.defaultSourceCode),
    name: first(sourceVariable(env, sourceKey, "SOURCE_NAME"), config.defaultSourceName),
  };
}

/** Locate Platform by explicit sheet mapping or its header; old headerless Meta keeps column L. */
function metaPlatformColumn(env, sheet, sourceKey) {
  const explicit = clean(sourceVariable(env, sourceKey, "PLATFORM_COLUMN"));
  if (explicit) return resolveColumn(sheet, explicit);
  const auto = sheet.headers.findIndex((name) => ["platform", "المنصة", "نوع المنصة"].includes(normalizedHeading(name)));
  if (auto >= 0) return auto;
  return sourceKey === "meta" ? resolveColumn(sheet, "L") : -1;
}

function metaPlatformValue(env, sheet, row, sourceKey) {
  const index = metaPlatformColumn(env, sheet, sourceKey);
  return index < 0 ? "" : clean(row.cells[index]).toLowerCase();
}

function campaignForLead(env, sheet, row, sourceKey, source) {
  const sheetCampaignName = readLeadField(env, sheet, row, sourceKey, "CAMPAIGN").slice(0, 200);
  const isMeta = sourceKey === "meta" || source?.code === "meta_lead" ||
    ["fb", "ig"].includes(source?.marker);
  if (!isMeta) return { campaignName: sheetCampaignName, sheetCampaignName, metaPlatform: "" };
  const marker = source?.marker ||
    (sourceKey === "meta" ? "" : metaPlatformValue(env, sheet, row, sourceKey));
  // CRM campaign_name is the Facebook/Instagram distinction for Meta sheets.
  // The real ad campaign title, when present, is also sent separately for audit.
  const campaignName = marker === "fb" ? "فيسبوك" : marker === "ig" ? "انستجرام" : "";
  return { campaignName, sheetCampaignName, metaPlatform: marker };
}

/** Legacy Meta behavior is unchanged. Dynamic Meta sheets may opt into fixed FB/IG. */
function rowSourceDefinition(env, sheet, row, sourceKey) {
  const definition = sourceDefinition(env, sourceKey);
  const isLegacyMeta = sourceKey === "meta";
  const isDynamicMeta = isDynId(sourceKey) && definition.code === "meta_lead";
  if (!isLegacyMeta && !isDynamicMeta) return { ...definition, marker: "" };
  // Existing V11-V14 dynamic Meta URLs had no per-link mode. Preserve their
  // exact previous source code and gateway payload after this upgrade.
  if (isDynamicMeta && !clean(sourceVariable(env, sourceKey, "META_PLATFORM_MODE"))) {
    return { ...definition, marker: "" };
  }
  const platforms = {
    fb: { code: first(env?.META_FB_SOURCE_CODE, "facebook_lead"),
      name: first(env?.META_FB_SOURCE_NAME, "فيسبوك ليد") },
    ig: { code: first(env?.META_IG_SOURCE_CODE, "instagram_lead"),
      name: first(env?.META_IG_SOURCE_NAME, "إنستجرام ليد") },
  };
  const fixed = isDynamicMeta ? clean(sourceVariable(env, sourceKey, "META_FIXED_PLATFORM")).toLowerCase() : "";
  if (fixed && Object.prototype.hasOwnProperty.call(platforms, fixed)) {
    return { key: sourceKey, ...platforms[fixed], marker: fixed };
  }
  const columnIndex = metaPlatformColumn(env, sheet, sourceKey);
  if (columnIndex < 0) {
    // Keep existing dynamic Meta sheets that lack a Platform column working.
    if (isDynamicMeta) return { ...definition, marker: "" };
    return { invalid: true, marker: "", reason: "meta_platform_column_missing",
      message: "Meta Platform column was not found; configure META_PLATFORM_COLUMN or add a Platform header" };
  }
  const marker = clean(row.cells[columnIndex]).toLowerCase();
  if (isDynamicMeta && !marker) return { ...definition, marker: "" };
  if (!Object.prototype.hasOwnProperty.call(platforms, marker)) {
    const reference = clean(sourceVariable(env, sourceKey, "PLATFORM_COLUMN")) ||
      (isLegacyMeta ? "L / Platform" : "Platform");
    return { invalid: true, marker, reason: "unknown_meta_platform",
      message: `Unknown Meta platform value '${marker || "(blank)"}' in column ${reference}; expected fb or ig` };
  }
  return { key: sourceKey, ...platforms[marker], marker };
}

function sourceHeaderRow(env, sourceKey) {
  return boundedInt(sourceVariable(env, sourceKey, "HEADER_ROW"),
    configFor(sourceKey).defaultHeaderRow, 0, 100);
}

function sourceStartIndex(env, sourceKey) {
  // Ignore V2, V3, V4, and V5 start values. Actual last-progress remains in
  // the existing V5 KV state key, which V6 intentionally reuses.
  return boundedInt(sourceVariable(env, sourceKey, "V6_START_INDEX"), 0, 0);
}

function sourceLiveLimit(env, sourceKey) {
  return boundedInt(sourceVariable(env, sourceKey, "LIVE_LIMIT"), 100, 1, 10000);
}

function mappedColumn(env, sourceKey, fieldName) {
  const config = configFor(sourceKey);
  if (fieldName === "CAR") {
    // Explicit V6 mapping is first; V5 mapping is a backwards-compatible
    // fallback; old V2 car=car cannot poison a headerless Snapchat TSV.
    const v6 = clean(sourceVariable(env, sourceKey, "V6_CAR_COLUMN"));
    if (v6) return v6;
    const v5 = clean(sourceVariable(env, sourceKey, "V5_CAR_COLUMN"));
    if (v5) return v5;
    if (sourceKey === "meta") return clean(sourceVariable(env, sourceKey, "CAR_COLUMN"));
    return "";
  }
  const configured = clean(sourceVariable(env, sourceKey, `${fieldName}_COLUMN`));
  if (configured) return configured;
  if (fieldName === "NAME") return config.defaultNameColumn;
  if (fieldName === "PHONE") return config.defaultPhoneColumn;
  return "";
}

function platformEndpoint(env, sourceKey) {
  return first(sourceVariable(env, sourceKey, "PLATFORM_INBOUND_URL"),
    env?.PLATFORM_INBOUND_URL, DEFAULT_PLATFORM_INBOUND_URL);
}

function platformSecret(env, sourceKey) {
  return first(sourceVariable(env, sourceKey, "GATEWAY_SECRET"),
    env?.MZJ_GATEWAY_SECRET);
}

function gatewaySource(env, sourceKey) {
  return first(sourceVariable(env, sourceKey, "GATEWAY_SOURCE"),
    env?.PLATFORM_GATEWAY_SOURCE, "tiktok-snapchat");
}

function stateKv(env) {
  return env?.IMPORT_STATE_KV || null;
}

function stateKey(sourceKey) {
  return `${STATE_PREFIX}:${sourceKey}:state`;
}

function toEnglishDigits(value) {
  return clean(value)
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

function normalizeKsaPhone(input) {
  let value = toEnglishDigits(input);
  if (!value) return "";
  // Meta exports sometimes prefix phone cells with "p:" or "tel:".
  value = value.replace(/^(?:(?:p|tel):)\s*/i, "");
  // Scientific notation may have already lost phone digits: never fabricate them.
  if (/^\d+(?:\.\d+)?[eE][+\-]?\d+$/i.test(value)) return "";
  value = value.replace(/[^\d+]/g, "").replace(/^00/, "+").replace(/^\+/, "");
  if (/^9665\d{8}$/.test(value)) return value;
  if (/^05\d{8}$/.test(value)) return `966${value.slice(1)}`;
  if (/^5\d{8}$/.test(value)) return `966${value}`;
  return "";
}

function timingSafeEqualText(left, right) {
  const a = new TextEncoder().encode(clean(left));
  const b = new TextEncoder().encode(clean(right));
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function authorizeRequest(request, env) {
  const expected = clean(env?.IMPORT_SECRET);
  if (!expected) {
    return { ok: false, status: 503, error: "IMPORT_SECRET is not configured" };
  }
  const authHeader = clean(request.headers.get("authorization"));
  const supplied = first(
    request.headers.get("x-import-secret"),
    request.headers.get("x-webhook-secret"),
    authHeader.replace(/^Bearer\s+/i, ""),
  );
  if (!supplied || !timingSafeEqualText(expected, supplied)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true };
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fetchWithTimeout(resource, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(resource, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function validateHttpsUrl(value, variableName) {
  if (!clean(value)) throw new Error(`Missing ${variableName}`);
  let url;
  try {
    url = new URL(clean(value));
  } catch {
    throw new Error(`Invalid URL in ${variableName}`);
  }
  if (url.protocol !== "https:") throw new Error(`${variableName} must be HTTPS`);
  return url.toString();
}

/** Parse full TSV records, including CRLF, quoted tabs and quoted newlines. */
function parseTsvRecords(input) {
  const text = String(input || "").replace(/^\ufeff/, "");
  const records = [];
  let cells = [];
  let current = "";
  let quoted = false;
  let recordOpen = false;

  const pushCell = () => { cells.push(current); current = ""; };
  const pushRecord = () => {
    pushCell();
    records.push(cells);
    cells = [];
    recordOpen = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { current += '"'; i++; }
      else quoted = !quoted;
      recordOpen = true;
      continue;
    }
    if (!quoted && ch === "\t") {
      pushCell(); recordOpen = true; continue;
    }
    if (!quoted && (ch === "\n" || ch === "\r")) {
      pushRecord();
      if (ch === "\r" && text[i + 1] === "\n") i++;
      continue;
    }
    current += ch;
    recordOpen = true;
  }
  if (quoted) throw new Error("Malformed TSV: unclosed quoted cell");
  if (recordOpen || current || cells.length) pushRecord();
  return records;
}

function columnLetter(index) {
  let num = index + 1;
  let result = "";
  while (num > 0) {
    num--;
    result = String.fromCharCode(65 + num % 26) + result;
    num = Math.floor(num / 26);
  }
  return result;
}

function parseTsv(text, headerRow = 1) {
  const records = parseTsvRecords(text);
  if (headerRow === 0) {
    const width = records.reduce((max, row) => Math.max(max, row.length), 0);
    const headers = Array.from({ length: width }, (_, i) => `COLUMN_${columnLetter(i)}`);
    const rows = records.map((cells, i) => ({
      cells: cells.map(clean), absoluteIndex: i, googleSheetRow: i + 1,
    }));
    return { headers, rows, headerRow: 0, hasHeader: false, firstDataRow: 1 };
  }
  if (records.length < headerRow) {
    return { headers: [], rows: [], headerRow, hasHeader: true,
      firstDataRow: headerRow + 1 };
  }
  const headers = records[headerRow - 1].map(clean);
  const rows = records.slice(headerRow).map((cells, i) => ({
    cells: cells.map(clean), absoluteIndex: i,
    googleSheetRow: headerRow + i + 1,
  }));
  return { headers, rows, headerRow, hasHeader: true,
    firstDataRow: headerRow + 1 };
}

function normalizedHeading(value) {
  return clean(value).toLowerCase().replace(/[\s_\-]+/g, " ").trim();
}

function excelIndex(letters) {
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

/** Resolve a header name, 1-based number, or Excel column letter (e.g. M). */
function resolveColumn(sheet, columnReference) {
  const ref = clean(columnReference);
  if (!ref) return -1;
  const namedIndex = sheet.headers.findIndex(
    (name) => normalizedHeading(name) === normalizedHeading(ref));
  if (namedIndex !== -1) return namedIndex;
  if (/^\d{1,3}$/.test(ref)) {
    const idx = Number(ref) - 1;
    return idx >= 0 && idx < sheet.headers.length ? idx : -1;
  }
  if (/^[A-Za-z]{1,3}$/.test(ref)) {
    const idx = excelIndex(ref.toUpperCase());
    return idx >= 0 && idx < sheet.headers.length ? idx : -1;
  }
  return -1;
}

function getByColumn(sheet, row, reference) {
  const index = resolveColumn(sheet, reference);
  return index < 0 ? "" : clean(row.cells[index]);
}

function getByAliases(sheet, row, aliases) {
  for (const alias of aliases) {
    const index = sheet.headers.findIndex(
      (header) => normalizedHeading(header) === normalizedHeading(alias));
    if (index >= 0 && clean(row.cells[index])) return clean(row.cells[index]);
  }
  return "";
}

function readLeadField(env, sheet, row, sourceKey, fieldName) {
  if (fieldName === "CAR") {
    // Never substitute adset_name / formName for a customer's actual car.
    // Previously these were erroneously stored in crm.leads.car_name.
    const ref = mappedColumn(env, sourceKey, "CAR");
    if (ref) {
      const idx = resolveColumn(sheet, ref);
      const heading = idx >= 0 ? normalizedHeading(sheet.headers[idx]) : "";
      if (idx >= 0 && !["adset name","formname","form name","adsquadname","ad squad name"].includes(heading)) {
        const value = getByColumn(sheet,row,ref);
        if (value) return value;
      }
    }
    return getByAliases(sheet,row,FIELD_HEADERS.CAR);
  }
  const mapping = mappedColumn(env, sourceKey, fieldName);
  return mapping ? getByColumn(sheet, row, mapping)
    : getByAliases(sheet, row, FIELD_HEADERS[fieldName] || []);
}

function validateFieldMapping(env, sheet, sourceKey) {
  const prefix = configFor(sourceKey).variablePrefix;
  for (const fieldName of ["NAME", "FIRST_NAME", "LAST_NAME", "PHONE", "CAR", "CAMPAIGN", ...TRACKING_FIELDS]) {
    const reference = mappedColumn(env, sourceKey, fieldName);
    const variableName = fieldName === "CAR"
      ? `${prefix}_V6_CAR_COLUMN (or prior car mapping)`
      : `${prefix}_${fieldName}_COLUMN`;
    if (reference && resolveColumn(sheet, reference) === -1) {
      throw new Error(`Configured ${variableName}=${reference} ` +
        `is not present in ${sourceKey} TSV; available: ${sheet.headers.join(", ")}`);
    }
  }
  const platformReference = clean(sourceVariable(env, sourceKey, "PLATFORM_COLUMN"));
  if (platformReference && resolveColumn(sheet, platformReference) < 0) {
    throw new Error(`Configured Platform column ${platformReference} is not present in ${sourceKey} TSV`);
  }
  if (!sheet.hasHeader && (!mappedColumn(env, sourceKey, "NAME") ||
      !mappedColumn(env, sourceKey, "PHONE"))) {
    throw new Error(`Headerless ${sourceKey} TSV requires ` +
      `${prefix}_NAME_COLUMN and ${prefix}_PHONE_COLUMN`);
  }
}

async function fetchSheet(env, sourceKey) {
  const config = configFor(sourceKey);
  const url = validateHttpsUrl(sourceUrl(env, sourceKey), config.urlVariable);
  const headerRow = sourceHeaderRow(env, sourceKey);
  const timeoutMs = boundedInt(env?.SHEET_FETCH_TIMEOUT_MS, 20000, 1000, 120000);
  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: { accept: "text/tab-separated-values, text/plain, */*" },
    cache: "no-store", redirect: "follow",
  }, timeoutMs);
  if (!response.ok) throw new Error(`TSV fetch failed for ${sourceKey}: HTTP ${response.status}`);
  const tsvText = await response.text();
  if (/^\s*(?:<!doctype\s+html|<html\b)/i.test(tsvText)) {
    throw new Error(`${config.urlVariable} returned HTML, not published TSV`);
  }
  const sheet = parseTsv(tsvText, headerRow);
  if (!sheet.headers.length) {
    throw new Error(`${sourceKey} TSV has no readable columns (HEADER_ROW=${headerRow})`);
  }
  validateFieldMapping(env, sheet, sourceKey);
  return { ...sheet, url, sourceKey };
}

function providerForCode(code) {
  return /^(meta|facebook|instagram)_lead$/.test(code) ? "meta" : code === "snapchat_lead" ? "snapchat" : code === "tiktok_lead" ? "tiktok" : /^(google|google_ads|youtube)_lead$/.test(code) ? "google" : "";
}
function providerId(value, kind, provider) {
  const v=clean(value);
  if(!v || /^\d+(?:\.\d+)?e[+-]?\d+$/i.test(v) || /\s/.test(v)) return "";
  if(provider!=="meta")return v;
  const prefixes={account:/^act_/i,campaign:/^c:/i,group:/^as:/i,ad:/^ag:/i,form:/^f:/i,lead:/^l:/i};
  return v.replace(prefixes[kind] || /$^/, "");
}
function provenLeadDate(value) {
  const v=clean(value);let n=NaN;
  if(/^\d{10}(?:\.0+)?$/.test(v)) n=Number(v)*1000;
  else if(/^\d{13}(?:\.0+)?$/.test(v)) n=Number(v);
  else if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(v)) n=Date.parse(v);
  return Number.isFinite(n)&&n<=Date.now()+300000&&n>=Date.UTC(2000,0,1)?new Date(n).toISOString():"";
}
function forwardStart(env) {return provenLeadDate(env?.MZJ_ATTRIBUTION_START_AT);}
function freshTrackedRow(env,sheet,row,sourceKey) {
  const start=forwardStart(env), date=provenLeadDate(readLeadField(env,sheet,row,sourceKey,"DATE"));
  return !!(start&&date&&Date.parse(date)>=Date.parse(start));
}
function rowOccurredAt(env, sheet, row, sourceKey) {
  const dateString = readLeadField(env, sheet, row, sourceKey, "DATE");
  if (!dateString) return nowIso();
  // TikTok exports "Lead creation time" as Unix seconds (sometimes 1792071530.0).
  // A failed Date.parse must not silently turn the original lead date into NOW.
  if (/^\d{9,13}(?:\.\d+)?$/.test(dateString)) {
    const epoch=Number(dateString);
    const millis=epoch < 1e12 ? epoch*1000 : epoch;
    const parsed=new Date(millis);
    if (Number.isFinite(millis) && !Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  const parsed = Date.parse(dateString);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : nowIso();
}

/**
 * Keep the source row for context while sanitizing every recognized phone cell.
 * The rowHash remains based on the UNMODIFIED TSV row for V6 eventId stability.
 * No p:+ prefix is exposed in phone fields or rawSheetRow fallbacks to the CRM.
 */
function rawRowObject(sheet, row, phoneColumnIndex = -1, normalizedPhone = "") {
  const raw = {};
  sheet.headers.forEach((header, index) => {
    let name = header || `COLUMN_${columnLetter(index)}`;
    if (Object.prototype.hasOwnProperty.call(raw, name)) {
      name = `${name}__${index + 1}`;
    }
    const value = clean(row.cells[index]);
    const isMappedPhone = index === phoneColumnIndex;
    const isPhoneHeader = FIELD_HEADERS.PHONE.some((alias) =>
      normalizedHeading(alias) === normalizedHeading(header));
    // Only substitute cells that normalize to THIS customer's mobile number.
    // Other values and event-id hashing remain exactly as in the original TSV.
    raw[name] = normalizedPhone && (isMappedPhone || isPhoneHeader) &&
      normalizeKsaPhone(value) === normalizedPhone ? normalizedPhone : value;
  });
  return raw;
}

async function normalizeLead(env, sheet, row, sourceKey, testLead = false) {
  const source = rowSourceDefinition(env, sheet, row, sourceKey);
  if (source.invalid) return { ok: false, terminal: false,
    reason: source.reason, message: source.message };
  const fullName = readLeadField(env, sheet, row, sourceKey, "NAME");
  const firstName = readLeadField(env, sheet, row, sourceKey, "FIRST_NAME");
  const lastName = readLeadField(env, sheet, row, sourceKey, "LAST_NAME");
  const customerName = first(fullName, [firstName, lastName].filter(Boolean).join(" "));
  const phoneRaw = readLeadField(env, sheet, row, sourceKey, "PHONE");
  const phoneNormalized = normalizeKsaPhone(phoneRaw);
  const carName = readLeadField(env, sheet, row, sourceKey, "CAR");
  const campaign = campaignForLead(env, sheet, row, sourceKey, source);
  // These exact provider identities are separate from customer preferences.
  // No inference from vehicle/model, campaign label, or sheet name.
  const provider=providerForCode(source.code);
  const native=(kind,field)=>providerId(readLeadField(env,sheet,row,sourceKey,field),kind,provider);
  const campaignId = native("campaign","CAMPAIGN_ID");
  const adAccountId = native("account","ACCOUNT_ID");
  const adId = native("ad","AD_ID");
  const adName = readLeadField(env,sheet,row,sourceKey,"AD_NAME");
  const adSetId = native("group","AD_SET_ID");
  const adGroupName = readLeadField(env,sheet,row,sourceKey,"AD_GROUP_NAME");
  const creativeId = native("creative","CREATIVE_ID");
  const formId = native("form","FORM_ID");
  const formName = readLeadField(env,sheet,row,sourceKey,"FORM_NAME");
  const externalLeadId = native("lead","EXTERNAL_LEAD_ID");
  const provenDate=provenLeadDate(readLeadField(env,sheet,row,sourceKey,"DATE"));
  const start=forwardStart(env);
  if(provider&&!start&&!testLead) return {ok:false,terminal:false,reason:"tracking_start_not_configured",message:"حدد MZJ_ATTRIBUTION_START_AT من ملف التفعيل قبل تشغيل الاستيراد الإعلاني"};
  if(provider&&start&&!testLead&&(!provenDate||Date.parse(provenDate)<Date.parse(start))) return {ok:false,terminal:Boolean(provenDate),reason:provenDate?"before_tracking_start":"unverified_lead_date",message:"صف خارج نطاق التتبع الجديد أو بدون تاريخ موثوق؛ لم يرسل إلى CRM"};

  if (!customerName) {
    return { ok: false, terminal: false, reason: "missing_customer_name",
      message: "اسم العميل غير موجود" };
  }
  if (!phoneNormalized) {
    return { ok: false, terminal: false, reason: "invalid_phone",
      message: "رقم الجوال غير صالح أو غير موجود" };
  }

  const rowHash = await sha256Hex(JSON.stringify(row.cells));
  const sourceHash = (await sha256Hex(sheet.url)).slice(0, 12);
  const eventId = provider&&externalLeadId&&freshTrackedRow(env,sheet,row,sourceKey)
    ? `mzj_forward_${provider}_${await sha256Hex(externalLeadId)}`
    : `${sourceKey}_sheet_${sourceHash}_${row.absoluteIndex}_${phoneNormalized}_${rowHash.slice(0, 16)}`;
  const occurredAt = rowOccurredAt(env, sheet, row, sourceKey);
  const receivedAt = nowIso();
  const initialStatus = first(env?.LEAD_INITIAL_STATUS, "عميل جديد");
  const phoneColumnReference = mappedColumn(env, sourceKey, "PHONE");
  const phoneColumnIndex = phoneColumnReference
    ? resolveColumn(sheet, phoneColumnReference)
    : sheet.headers.findIndex((heading) => FIELD_HEADERS.PHONE.some((alias) =>
      normalizedHeading(alias) === normalizedHeading(heading)));
  const raw = rawRowObject(sheet, row, phoneColumnIndex, phoneNormalized);

  const payload = {
    eventId,
    event_id: eventId,
    type: "lead_import",
    eventType: `${sourceKey}_sheet_lead_import`,
    event_type: `${sourceKey}_sheet_lead_import`,
    workerCode: WORKER_CODE,
    worker_code: WORKER_CODE,

    importOnly: true,
    import_only: true,
    createLead: true,
    create_lead: true,
    saveMessage: false,
    save_message: false,

    provider: "tsv_sheet",
    providerName: "tsv_sheet",
    provider_name: "tsv_sheet",
    source: source.code,
    sourceCode: source.code,
    source_code: source.code,
    sourceName: source.name,
    source_name: source.name,
    sourceLabel: source.name,
    source_label: source.name,
    leadSource: source.code,
    lead_source: source.code,
    leadSourceCode: source.code,
    lead_source_code: source.code,
    platform: source.code,
    platformKey: sourceKey === "meta" ? source.marker : sourceKey,
    platform_key: sourceKey === "meta" ? source.marker : sourceKey,
    channel: source.code,
    channelCode: source.code,
    channel_code: source.code,

    // Initial creation-only status. Do not send generic 'status' keys that
    // the integration endpoint might apply to existing CRM records.
    initialStatus,
    initial_status: initialStatus,
    newLeadStatus: initialStatus,
    new_lead_status: initialStatus,
    preserveExistingStatus: true,
    preserve_existing_status: true,
    onlySetInitialStatusOnCreate: true,
    only_set_initial_status_on_create: true,

    // No WhatsApp-specific contact/channel fields on a TSV lead import.
    // Source/origin stays Meta, Snapchat or TikTok, never "whatsapp".
    customerName,
    customer_name: customerName,
    fullName: customerName,
    full_name: customerName,
    displayName: customerName,
    display_name: customerName,
    name: customerName,
    firstName,
    first_name: firstName,
    lastName,
    last_name: lastName,

    // IMPORTANT: send the validated number in EVERY canonical phone alias.
    // Never send the raw sheet value (e.g., "p:+966530265327") to CRM.
    phone: phoneNormalized,
    mobile: phoneNormalized,
    phoneNumber: phoneNormalized,
    phone_number: phoneNormalized,
    phoneNormalized,
    phone_normalized: phoneNormalized,

    car: carName,
    carName,
    car_name: carName,
    vehicleName: carName,
    vehicle_name: carName,

    campaignName: campaign.campaignName,
    campaign_name: campaign.campaignName,
    sheetCampaignName: campaign.sheetCampaignName,
    sheet_campaign_name: campaign.sheetCampaignName,
    originalCampaignName: campaign.sheetCampaignName,
    original_campaign_name: campaign.sheetCampaignName,
    campaignId, campaign_id: campaignId,
    adAccountId, ad_account_id: adAccountId,
    adId, ad_id: adId,
    adName, ad_name: adName,
    adSetId, ad_set_id: adSetId, adGroupId: adSetId, ad_group_id: adSetId,
    adGroupName, ad_group_name: adGroupName, creativeId, creative_id: creativeId,
    formId, form_id: formId,
    formName, form_name: formName,
    externalLeadId, external_lead_id: externalLeadId,

    // No department/branch/payment/agent is supplied. CRM owns allocation,
    // and must set the lead branch from the assigned rep's actual branch.
    // We intentionally do NOT send branchId, finance_sales, or online.

    trackingVersion: "forward-v1",
    leadCreatedAt: provenDate,
    lead_created_at: provenDate,
    occurredAt,
    occurred_at: occurredAt,
    timestamp: occurredAt,
    receivedAt,
    received_at: receivedAt,

    sheetSource: sourceKey,
    sheet_source: sourceKey,
    metaPlatform: campaign.metaPlatform || undefined,
    meta_platform: campaign.metaPlatform || undefined,
    sheetGroup: sourceKey,
    sheet_group: sourceKey,
    sheetRowIndex: row.absoluteIndex,
    sheet_row_index: row.absoluteIndex,
    googleSheetRow: row.googleSheetRow,
    google_sheet_row: row.googleSheetRow,
    tsvSheetUrl: sheet.url,
    tsv_sheet_url: sheet.url,
    rowHash,
    row_hash: rowHash,

    isTestLead: testLead,
    is_test_lead: testLead,
    raw,
    rawSheetRow: raw,
    raw_sheet_row: raw,
  };

  return { ok: true, eventId, payload, customerName, phoneNormalized,
    googleSheetRow: row.googleSheetRow, sourceCode: source.code };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryableHttpStatus(status) {
  return status === 408 || status === 425 || status === 429 ||
    (status >= 500 && status <= 599);
}

/** A single outbound attempt. The timeout includes reading response.body. */
async function sendPlatformOnce(endpoint, secret, sourceHeader, payload, timeoutMs) {
  const controller = new AbortController();
  let didTimeout = false;
  const timer = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json; charset=utf-8",
        "x-mzj-gateway-secret": secret,
        "x-mzj-source": sourceHeader,
        "x-event-id": clean(payload?.eventId),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const responseText = await response.text();
    let data = null;
    try { data = responseText ? JSON.parse(responseText) : null; }
    catch { /* non-JSON error/success response */ }
    const accepted = response.ok && data?.ok !== false &&
      data?.success !== false && data?.accepted !== false;
    const responseError = accepted ? "" : first(data?.error, data?.message,
      responseText.slice(0, 300), `HTTP ${response.status}`);
    return {
      ok: accepted,
      status: response.status,
      error: responseError,
      data,
      retryable: !accepted && retryableHttpStatus(response.status),
      errorCategory: accepted ? "" : "platform_http_or_body_rejection",
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: didTimeout ? `CRM gateway timeout after ${timeoutMs} ms` : errorText(error),
      data: null,
      retryable: true,
      errorCategory: didTimeout ? "gateway_timeout" : "gateway_transport_error",
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Retry transient failures with the exact same eventId and payload. A timeout
 * is ambiguous: the CRM might already have stored the lead before abort.
 * Idempotent integration endpoint handling is therefore REQUIRED.
 */
async function forwardToPlatform(payload, env, sourceKey) {
  const secret = platformSecret(env, sourceKey);
  if (!secret) return {
    ok: false, status: 0, retryable: false,
    error: "Missing MZJ_GATEWAY_SECRET", attempts: 0,
  };
  const endpoint = platformEndpoint(env, sourceKey);
  try { validateHttpsUrl(endpoint, `${sourceKey} platform endpoint`); }
  catch (error) { return {
    ok: false, status: 0, retryable: false,
    error: errorText(error), attempts: 0,
  }; }

  const timeoutMs = boundedInt(env?.PLATFORM_FETCH_TIMEOUT_MS,
    45000, 1000, 120000);
  const extraRetries = boundedInt(env?.PLATFORM_MAX_RETRIES, 1, 0, 3);
  const baseDelayMs = boundedInt(env?.PLATFORM_RETRY_DELAY_MS, 1500, 0, 15000);
  const sourceHeader = gatewaySource(env, sourceKey);
  let last = null;
  for (let attempt = 1; attempt <= extraRetries + 1; attempt++) {
    last = await sendPlatformOnce(endpoint, secret, sourceHeader, payload, timeoutMs);
    last.attempts = attempt;
    if (last.ok || !last.retryable || attempt > extraRetries) return last;
    const delayMs = Math.min(15000, baseDelayMs * Math.pow(2, attempt - 1));
    if (delayMs > 0) await wait(delayMs);
  }
  return last;
}

async function processRow(input, env) {
  const { sheet, row, sourceKey } = input;
  const baseResult = {
    source: sourceKey, absoluteIndex: row.absoluteIndex,
    googleSheetRow: row.googleSheetRow,
  };
  if (!row.cells.some((cell) => Boolean(clean(cell)))) {
    return { ...baseResult, ok: false, terminal: true, kind: "skipped",
      reason: "blank_row", error: "الصف فارغ ولا يحتوي على بيانات عميل" };
  }

  const normalized = await normalizeLead(env, sheet, row, sourceKey);
  if (!normalized.ok) {
    return { ...baseResult, ok: false, terminal: normalized.terminal,
      kind: normalized.terminal ? "skipped" : "failed",
      reason: normalized.reason, error: normalized.message || normalized.reason };
  }

  const platform = await forwardToPlatform(normalized.payload, env, sourceKey);
  if (!platform.ok) {
    return { ...baseResult, ok: false, terminal: false, kind: "failed",
      reason: "platform_rejected", eventId: normalized.eventId,
      platformStatus: platform.status, attempts: platform.attempts,
      errorCategory: platform.errorCategory || "gateway_error",
      retryable: Boolean(platform.retryable), error: platform.error };
  }

  const data = platform.data;
  const createdLead = data?.result?.createdLead ?? data?.createdLead ?? null;
  const kind = createdLead === true ? "added"
    : createdLead === false ? "updated" : "accepted";
  return { ...baseResult, ok: true, terminal: true, kind,
    sourceCode: normalized.sourceCode, eventId: normalized.eventId,
    leadId: clean(data?.result?.leadId || data?.leadId),
    createdLead, platformStatus: platform.status,
    attempts: platform.attempts };
}

// Deliberately no concurrent customer writes: CRM routing and per-row KV
// checkpoints must be serialized to avoid replaying accepted rows.

function emptyBatch(env, sourceKey, start, sheet) {
  return {
    ok: true, source: sourceKey, sourceCode: sourceDefinition(env, sourceKey).code,
    mode: "no_new_rows", storage: "platform_postgresql",
    requestedInitialStatus: first(env?.LEAD_INITIAL_STATUS, "عميل جديد"),
    added: 0, updated: 0, accepted: 0, skipped: 0, failed: 0,
    platformAccepted: 0, processedRows: 0, totalRows: sheet.rows.length,
    start, googleSheetStartRow: sheet.headerRow + start + 1,
    nextStart: start, hasMore: false, results: [], errors: [],
  };
}

/**
 * Import from a source with a stable, contiguous cursor. For live operation,
 * each completed row is checkpointed in KV immediately. For manual /import,
 * no state is modified; prefer /live for normal work.
 */
async function importBatch(env, sourceKey, options = {}, liveState = null) {
  const sheet = await fetchSheet(env, sourceKey);
  const maxLimit = boundedInt(env?.FULL_SCAN_LIMIT, 1000, 1, 10000);
  const start = boundedInt(options.start, sourceStartIndex(env, sourceKey), 0);
  const limit = boundedInt(options.limit, maxLimit, 1, maxLimit);
  const total = sheet.rows.length;
  if (start >= total) {
    return { ...emptyBatch(env, sourceKey, start, sheet),
      checkpointed: Boolean(liveState), stopReason: "no_new_rows" };
  }

  const endBound = Math.min(total, start + limit);
  const runBudgetMs = boundedInt(env?.IMPORT_RUN_BUDGET_MS,
    120000, 10000, 600000);
  const rowDelayMs = boundedInt(env?.PLATFORM_ROW_DELAY_MS, 250, 0, 5000);
  const startedAt = Date.now();
  const results = [];
  let cursor = start;
  let stopReason = "";
  let checkpointError = "";

  for (let index = start; index < endBound; index++) {
    if (Date.now() - startedAt >= runBudgetMs) {
      stopReason = "run_budget_exceeded";
      break;
    }
    const row = sheet.rows[index];
    let result;
    try {
      result = await processRow({ sheet, row, sourceKey }, env);
    } catch (error) {
      result = {
        ok: false, terminal: false, kind: "failed", source: sourceKey,
        absoluteIndex: row.absoluteIndex, googleSheetRow: row.googleSheetRow,
        reason: "unexpected_row_error", error: errorText(error),
      };
    }
    results.push(result);
    if (result.kind === "failed") {
      stopReason = "row_failed";
      break; // Future rows must wait until this source's blocked row is fixed.
    }

    const proposedNext = row.absoluteIndex + 1;
    if (liveState) {
      try {
        await writeState(env, sourceKey, {
          liveCursor: proposedNext,
          previousCursor: start,
          lastRunAt: nowIso(),
          lastSucceededSheetRow: row.googleSheetRow,
          lastFailure: null,
        });
      } catch (error) {
        checkpointError = errorText(error);
        stopReason = "checkpoint_write_failed";
        break; // Never claim progress that KV did not confirm.
      }
    }
    cursor = proposedNext;
    if (rowDelayMs > 0 && index + 1 < endBound) await wait(rowDelayMs);
  }

  const added = results.filter((r) => r?.kind === "added").length;
  const updated = results.filter((r) => r?.kind === "updated").length;
  const accepted = results.filter((r) => r?.kind === "accepted").length;
  const skipped = results.filter((r) => r?.kind === "skipped").length;
  const failed = results.filter((r) => r?.kind === "failed").length +
    (checkpointError ? 1 : 0);
  const errorResults = results.filter((r) => r?.kind === "failed" ||
    (r?.kind === "skipped" && r?.reason !== "blank_row"));
  if (checkpointError) errorResults.push({
    kind: "failed", reason: "checkpoint_write_failed", error: checkpointError,
    nextCursor: cursor,
  });
  const nextStart = cursor;
  const hasMore = nextStart < total;
  return {
    ok: failed === 0,
    source: sourceKey,
    sourceCode: sourceDefinition(env, sourceKey).code,
    sourceName: sourceDefinition(env, sourceKey).name,
    mode: liveState ? "live_checkpointed_batch" : "manual_import_no_cursor_change",
    storage: "platform_postgresql",
    requestedInitialStatus: first(env?.LEAD_INITIAL_STATUS, "عميل جديد"),
    routing: "crm_managed_no_forced_branch_or_department",
    added, updated, accepted, platformAccepted: added + updated + accepted,
    skipped, failed, processedRows: results.length,
    totalRows: total, start, googleSheetStartRow: sheet.headerRow + start + 1,
    end: nextStart, attemptedEnd: start + results.length,
    googleSheetEndRow: results.length
      ? results[results.length - 1].googleSheetRow : sheet.headerRow + start,
    nextStart, hasMore,
    nextImportUrl: hasMore
      ? liveState ? `/live/${sourceKey}`
        : `/import/${sourceKey}?start=${nextStart}&limit=${limit}` : null,
    checkpointed: Boolean(liveState),
    stopReason: stopReason || (hasMore ? "batch_limit_reached" : "completed"),
    results: results.filter((r) => r?.ok).slice(0, 20),
    errors: errorResults.slice(0, 30),
  };
}

async function stateFingerprint(env, sourceKey) {
  const fields = ["NAME", "PHONE", "FIRST_NAME", "LAST_NAME", "CAR", "CAMPAIGN", "PLATFORM", "DATE"];
  const mapping = Object.fromEntries(fields.map((name) =>
    [name, mappedColumn(env, sourceKey, name)]));
  return sha256Hex(JSON.stringify({
    sourceKey,
    url: sourceUrl(env, sourceKey),
    generation: clean(sourceVariable(env, sourceKey, "GENERATION")),
    headerRow: sourceHeaderRow(env, sourceKey),
    sourceCode: sourceDefinition(env, sourceKey).code,
    mapping,
  }));
}

function sourceCursorFloor(env, sourceKey) {
  // Optional safety floor is only applied to live state, never to previews.
  // For the known V8 Meta reset, configure META_CURSOR_FLOOR=7.
  return boundedInt(sourceVariable(env, sourceKey, "CURSOR_FLOOR"), 0, 0);
}

async function readState(env, sourceKey) {
  const initialIndex = sourceStartIndex(env, sourceKey);
  const cursorFloor = Math.max(initialIndex, sourceCursorFloor(env, sourceKey));
  const kv = stateKv(env);
  const fingerprint = await stateFingerprint(env, sourceKey);
  const base = {
    source: sourceKey, liveCursor: cursorFloor,
    configuredStartIndex: initialIndex, cursorFloor,
    fingerprint,
    resetReason: "fresh_source_no_previous_cursor",
    stateStorage: kv ? "cloudflare_kv" : "missing",
  };
  if (!kv) return base;
  const value = await kv.get(stateKey(sourceKey));
  if (!value) return base;
  let saved;
  try {
    saved = JSON.parse(value);
  } catch {
    // Corrupt state must not be silently replaced with an initial cursor.
    throw new Error(`Invalid stored KV cursor for ${sourceKey}; import blocked to prevent replay`);
  }
  if (!saved || !Number.isSafeInteger(Number(saved.liveCursor)) ||
      Number(saved.liveCursor) < 0) {
    throw new Error(`Missing or invalid stored KV cursor for ${sourceKey}; import blocked`);
  }
  const fingerprintChanged = saved.fingerprint !== fingerprint;
  return {
    ...saved, source: sourceKey, fingerprint,
    liveCursor: Math.max(cursorFloor, Number(saved.liveCursor)),
    configuredStartIndex: initialIndex, cursorFloor,
    stateStorage: "cloudflare_kv", resetReason: "",
    fingerprintChanged,
    ...(fingerprintChanged ? {
      fingerprintChangeNotice: "Source config changed; saved cursor PRESERVED, not reset",
    } : {}),
  };
}

async function writeState(env, sourceKey, patch) {
  const kv = stateKv(env);
  if (!kv) throw new Error("Missing IMPORT_STATE_KV binding");
  const previous = await readState(env, sourceKey);
  const requestedCursor = Number(patch?.liveCursor);
  if (!Number.isSafeInteger(requestedCursor) || requestedCursor < 0) {
    throw new Error(`Invalid requested KV cursor for ${sourceKey}`);
  }
  // Monotonic checkpoint: a late summary write or config change cannot rewind.
  const updated = {
    ...previous, ...patch, source: sourceKey,
    liveCursor: Math.max(previous.liveCursor, requestedCursor),
    fingerprint: await stateFingerprint(env, sourceKey),
    configuredStartIndex: sourceStartIndex(env, sourceKey),
    cursorFloor: sourceCursorFloor(env, sourceKey),
    updatedAt: nowIso(), stateStorage: "cloudflare_kv", resetReason: "",
  };
  await kv.put(stateKey(sourceKey), JSON.stringify(updated));
  return updated;
}

/** Deliberate one-source administrative restart, never used by regular imports. */
async function restartSnapchat(env, request) {
  if (parseBoolean(env?.SCHEDULED_V6_IMPORT_ENABLED, false)) {
    return json({ ok: false, error: "Disable scheduled import before restarting Snapchat" }, 409);
  }
  const expectedSecret = clean(env?.SNAPCHAT_RESET_SECRET);
  if (!expectedSecret) {
    return json({ ok: false, error: "Configure SNAPCHAT_RESET_SECRET before using this endpoint" }, 503);
  }
  const suppliedSecret = request.headers.get("x-snapchat-reset-secret");
  if (!timingSafeEqualText(expectedSecret, suppliedSecret || "")) {
    return json({ ok: false, error: "Snapchat restart authorization failed" }, 403);
  }
  const kv = stateKv(env);
  if (!kv) return json({ ok: false, error: "Missing IMPORT_STATE_KV binding" }, 503);
  const body = await request.json().catch(() => null);
  if (!body || body.confirm !== "RESTART_SNAPCHAT_ONLY" ||
      body.resetTo !== 0 || !Number.isSafeInteger(body.expectedCursor) ||
      body.expectedCursor < 0) {
    return json({ ok: false, error: "Provide confirm=RESTART_SNAPCHAT_ONLY, resetTo=0, and integer expectedCursor" }, 400);
  }
  if (sourceStartIndex(env, "snapchat") > 0 || sourceCursorFloor(env, "snapchat") > 0) {
    return json({ ok: false, error: "SNAPCHAT start index and cursor floor must both be 0" }, 409);
  }
  const previous = await readState(env, "snapchat");
  if (previous.liveCursor !== body.expectedCursor) {
    return json({ ok: false, error: "Snapchat cursor changed: restart rejected", currentCursor: previous.liveCursor }, 409);
  }
  const updated = {
    ...previous, source: "snapchat", liveCursor: 0,
    previousCursor: previous.liveCursor, configuredStartIndex: 0,
    cursorFloor: 0, fingerprint: await stateFingerprint(env, "snapchat"),
    lastRunAt: null, lastFailure: null, lastResult: null,
    restartAudit: { at: nowIso(), fromCursor: previous.liveCursor,
      toCursor: 0, reason: "snapchat_sheet_replaced_by_operator" },
    updatedAt: nowIso(), resetReason: "explicit_snapchat_replacement_restart",
    stateStorage: "cloudflare_kv",
  };
  // Only Snapchat state key changes; other source keys are never written.
  await kv.put(stateKey("snapchat"), JSON.stringify(updated));
  return json({ ok: true, version: VERSION, source: "snapchat",
    action: "explicit_restart", previousCursor: previous.liveCursor,
    nextCursor: 0, stateStorage: "cloudflare_kv",
    metaAndTiktokUntouched: true,
    notice: "Restart completed. Check /preview/snapchat?start=0&limit=3, then POST /live/snapchat." });
}

function disabledSource(env, sourceKey) {
  const config = configFor(sourceKey);
  const url = sourceUrl(env, sourceKey);
  const reason = !url ? `${config.urlVariable} is not configured`
    : `${sourceKey} import disabled; set ${enabledFlagVariable(sourceKey)}=true`;
  return { ok: true, enabled: false, source: sourceKey,
    sourceCode: sourceDefinition(env, sourceKey).code,
    mode: "not_configured", skippedReason: reason,
    added: 0, updated: 0, accepted: 0, failed: 0,
    platformAccepted: 0, processedRows: 0 };
}

async function importLiveSource(env, sourceKey, options = {}) {
  if (!sourceEnabled(env, sourceKey)) return disabledSource(env, sourceKey);
  if (!stateKv(env)) throw new Error("Missing IMPORT_STATE_KV binding");
  const current = await readState(env, sourceKey);
  const cursor = Math.max(sourceStartIndex(env, sourceKey), current.liveCursor);
  const maxLimit = boundedInt(env?.FULL_SCAN_LIMIT, 1000, 1, 10000);
  const limit = boundedInt(options.limit, sourceLiveLimit(env, sourceKey), 1, maxLimit);
  const result = await importBatch(env, sourceKey,
    { start: cursor, limit }, current);

  // Save summary separately from row-by-row checkpoint. A summary write failure
  // does not undo previous successful per-row KV cursor confirmations.
  let stateSummaryError = "";
  try {
    await writeState(env, sourceKey, {
      liveCursor: result.nextStart,
      previousCursor: cursor,
      lastRunAt: nowIso(),
      lastFailure: result.errors?.[0] || null,
      lastResult: {
        ok: result.ok, added: result.added, updated: result.updated,
        accepted: result.accepted, skipped: result.skipped,
        failed: result.failed, processedRows: result.processedRows,
        totalRows: result.totalRows, start: result.start,
        nextStart: result.nextStart, stopReason: result.stopReason,
      },
    });
  } catch (error) { stateSummaryError = errorText(error); }
  return {
    ...result,
    ok: result.ok && !stateSummaryError,
    mode: `${sourceKey}_live_import`, enabled: true,
    configuredStartIndex: sourceStartIndex(env, sourceKey),
    previousCursor: cursor, nextCursor: result.nextStart,
    autoResetReason: current.resetReason || null,
    fingerprintChanged: Boolean(current.fingerprintChanged),
    cursorFloor: current.cursorFloor || 0,
    stateStorage: "cloudflare_kv",
    ...(stateSummaryError ? {
      stateSummaryError,
      errors: [...result.errors, {
        kind: "failed", reason: "state_summary_write_failed",
        error: stateSummaryError,
      }],
    } : {}),
  };
}

async function importLiveAll(env, options = {}) {
  // Sequentially process independent sources to avoid excess gateway pressure.
  const results = {};
  for (const sourceKey of SOURCE_KEYS) {
    try {
      results[sourceKey] = await importLiveSource(env, sourceKey, options);
    } catch (error) {
      results[sourceKey] = {
        ok: false, enabled: true, source: sourceKey, error: errorText(error),
      };
    }
  }
  const enabled = SOURCE_KEYS.map((key) => results[key])
    .filter((result) => result.enabled !== false);
  return {
    ok: enabled.length > 0 && enabled.every((result) => result.ok),
    partialSuccess: enabled.some((result) => result.ok),
    mode: "live_all_three_independent_sheets",
    version: VERSION, storage: "platform_postgresql",
    stateStorage: stateKv(env) ? "cloudflare_kv" : "missing",
    sources: results,
  };
}

function maskPhone(value) {
  const phone = clean(value);
  if (!phone) return "";
  return phone.length >= 7 ? phone.slice(0, 4) + "****" + phone.slice(-3) : "***";
}

async function previewSource(env, sourceKey, options = {}) {
  if (!sourceUrl(env, sourceKey)) return disabledSource(env, sourceKey);
  // Preview is deliberately available even if live import is disabled.
  const sheet = await fetchSheet(env, sourceKey);
  const source = sourceDefinition(env, sourceKey);
  const start = boundedInt(options.start, 0, 0);
  const limit = boundedInt(options.limit, 3, 1, 100);
  const sample = [];
  const issues = [];
  const previewCounts = {
    valid: 0, blank: 0, invalidPhone: 0, missingName: 0,
  };
  const rows = sheet.rows.slice(start, start + limit);

  for (const row of rows) {
    if (!row.cells.some((cell) => Boolean(clean(cell)))) {
      previewCounts.blank++;
      issues.push({ googleSheetRow: row.googleSheetRow, reason: "blank_row" });
      continue;
    }
    const fullName = readLeadField(env, sheet, row, sourceKey, "NAME");
    const firstName = readLeadField(env, sheet, row, sourceKey, "FIRST_NAME");
    const lastName = readLeadField(env, sheet, row, sourceKey, "LAST_NAME");
    const customerName = first(fullName,
      [firstName, lastName].filter(Boolean).join(" "));
    const phone = normalizeKsaPhone(
      readLeadField(env, sheet, row, sourceKey, "PHONE"));
    const carName = readLeadField(env, sheet, row, sourceKey, "CAR");
    const rowSource = rowSourceDefinition(env, sheet, row, sourceKey);
    const campaign = campaignForLead(env, sheet, row, sourceKey, rowSource);
    if (!customerName) previewCounts.missingName++;
    if (!phone) previewCounts.invalidPhone++;
    const valid = Boolean(customerName && phone && !rowSource.invalid);
    if (valid) previewCounts.valid++;
    else issues.push({ googleSheetRow: row.googleSheetRow,
      reason: !customerName ? "missing_customer_name" :
        !phone ? "invalid_phone" : rowSource.reason });
    sample.push({
      googleSheetRow: row.googleSheetRow, dataIndex: row.absoluteIndex,
      sourceCode: rowSource.invalid ? "" : rowSource.code,
      sourceName: rowSource.invalid ? "" : rowSource.name,
      metaPlatform: sourceKey === "meta" ? rowSource.marker : undefined,
      customerName, phoneMasked: maskPhone(phone), carName,
      campaignName: campaign.campaignName, sheetCampaignName: campaign.sheetCampaignName,
      metaPlatform: campaign.metaPlatform, valid,
    });
  }

  return {
    ok: true, source: sourceKey, sourceName: source.name,
    version: VERSION, mode: "preview_no_crm_changes",
    hasHeader: sheet.hasHeader, headerRow: sheet.headerRow,
    firstDataRow: sheet.firstDataRow, totalDataRows: sheet.rows.length,
    start, inspected: rows.length,
    columns: sheet.headers.map((name, i) => ({
      number: i + 1, letter: columnLetter(i), header: name,
    })),
    mappings: {
      nameColumn: mappedColumn(env, sourceKey, "NAME") || "auto_by_header",
      phoneColumn: mappedColumn(env, sourceKey, "PHONE") || "auto_by_header",
      carColumn: mappedColumn(env, sourceKey, "CAR") || "auto_by_header",
      campaignColumn: mappedColumn(env, sourceKey, "CAMPAIGN") || "auto_by_header",
      ...(sourceKey === "meta" ? { platformColumn: clean(env?.META_PLATFORM_COLUMN) || "auto_by_Platform_header_then_L" } : {}),
    },
    previewCounts, sample, issues: issues.slice(0, 20),
    notice: "No leads were sent to CRM; no cursor was advanced.",
  };
}

async function createTestLead(env, sourceKey) {
  if (!parseBoolean(env?.ALLOW_TEST_LEADS, false)) {
    return {
      ok: false, status: 403,
      error: "Test leads are disabled. Set ALLOW_TEST_LEADS=true only for testing.",
    };
  }
  const source = sourceDefinition(env, sourceKey);
  const time = Date.now();
  const suffix = String(time % 100000000).padStart(8, "0");
  const phoneNormalized = `9665${suffix}`;
  const customerName = `عميل تجربة ${source.name}`;
  const initialStatus = first(env?.LEAD_INITIAL_STATUS, "عميل جديد");
  const timestamp = nowIso();
  const eventId = `${sourceKey}_test_${phoneNormalized}_${time}`;
  const payload = {
    eventId, event_id: eventId,
    type: "lead_import",
    eventType: `${sourceKey}_test_lead_import`,
    event_type: `${sourceKey}_test_lead_import`,
    workerCode: WORKER_CODE, worker_code: WORKER_CODE,
    importOnly: true, import_only: true,
    createLead: true, create_lead: true,
    saveMessage: false, save_message: false,
    provider: "worker_test",
    source: source.code, sourceCode: source.code, source_code: source.code,
    sourceName: source.name, source_name: source.name,
    leadSource: source.code, lead_source: source.code,
    leadSourceCode: source.code, lead_source_code: source.code,
    platform: source.code, platformKey: sourceKey, platform_key: sourceKey,
    channel: source.code, channelCode: source.code, channel_code: source.code,
    initialStatus, initial_status: initialStatus,
    newLeadStatus: initialStatus, new_lead_status: initialStatus,
    preserveExistingStatus: true, preserve_existing_status: true,
    onlySetInitialStatusOnCreate: true, only_set_initial_status_on_create: true,
    customerName, customer_name: customerName,
    fullName: customerName, full_name: customerName, name: customerName,
    phone: phoneNormalized, mobile: phoneNormalized,
    phoneNumber: phoneNormalized, phone_number: phoneNormalized,
    phoneNormalized, phone_normalized: phoneNormalized,
    car: "سيارة تجربة", carName: "سيارة تجربة", car_name: "سيارة تجربة",
    occurredAt: timestamp, occurred_at: timestamp, timestamp,
    isTestLead: true, is_test_lead: true,
    raw: { generatedBy: WORKER_CODE, source: sourceKey, test: true },
  };
  const platform = await forwardToPlatform(payload, env, sourceKey);
  return {
    ok: platform.ok, status: platform.ok ? 200 : platform.status || 502,
    version: VERSION, mode: "test_lead_import",
    source: source.name, sourceCode: source.code,
    eventId, platformStatus: platform.status, error: platform.error,
    createdLead: platform.data?.result?.createdLead ?? null,
  };
}

async function optionsFromRequest(request, url) {
  const body = request.method === "POST"
    ? await request.json().catch(() => ({})) : {};
  return {
    start: body?.start ?? url.searchParams.get("start"),
    limit: body?.limit ?? url.searchParams.get("limit"),
  };
}

function sourcePublicSettings(env, sourceKey) {
  const config = configFor(sourceKey);
  const enabledVar = env?.[enabledFlagVariable(sourceKey)];
  return {
    enabled: sourceEnabled(env, sourceKey),
    urlConfigured: Boolean(sourceUrl(env, sourceKey)),
    urlVariable: config.urlVariable,
    enabledByVariable: parseBoolean(enabledVar, config.defaultEnabled),
    enabledFlagVariable: enabledFlagVariable(sourceKey),
    headerRow: sourceHeaderRow(env, sourceKey),
    firstDataRow: sourceHeaderRow(env, sourceKey) + 1,
    startIndex: sourceStartIndex(env, sourceKey),
    cursorFloor: sourceCursorFloor(env, sourceKey),
    startIndexVariable: `${config.variablePrefix}_V6_START_INDEX`,
    liveLimit: sourceLiveLimit(env, sourceKey),
    nameColumn: mappedColumn(env, sourceKey, "NAME") || "auto_from_headers",
    phoneColumn: mappedColumn(env, sourceKey, "PHONE") || "auto_from_headers",
    carColumn: mappedColumn(env, sourceKey, "CAR") ||
      (sourceHeaderRow(env, sourceKey) > 0 ? "auto_from_headers" : "not_configured"),
    campaignColumn: mappedColumn(env, sourceKey, "CAMPAIGN") || "auto_from_headers",
    sourceCode: sourceDefinition(env, sourceKey).code,
    sourceName: sourceDefinition(env, sourceKey).name,
    ...(sourceKey === "meta" ? {
      platformColumn: first(env?.META_PLATFORM_COLUMN, "L"),
      fbSourceCode: first(env?.META_FB_SOURCE_CODE, "facebook_lead"),
      igSourceCode: first(env?.META_IG_SOURCE_CODE, "instagram_lead"),
    } : {}),
    dedicatedEndpointConfigured: Boolean(clean(sourceVariable(env, sourceKey,
      "PLATFORM_INBOUND_URL"))),
    gatewaySource: gatewaySource(env, sourceKey),
  };
}

async function environmentCheck(env) {
  const warnings = [];
  for (const sourceKey of SOURCE_KEYS) {
    if (sourceKey === "tiktok" && !sourceEnabled(env, sourceKey)) continue;
    if (!sourceUrl(env, sourceKey)) {
      warnings.push(`${configFor(sourceKey).urlVariable} is not configured`);
    }
    if (sourceStartIndex(env, sourceKey) > 0) {
      warnings.push(`${sourceKey.toUpperCase()}_V6_START_INDEX is greater than 0; ` +
        "the first rows will NOT be imported. Set it to 0 for a new sheet.");
    }
  }
  if (!stateKv(env)) warnings.push("IMPORT_STATE_KV binding is missing");
  if (boundedInt(env?.IMPORT_CONCURRENCY, 1, 1, 20) > 1) {
    warnings.push("IMPORT_CONCURRENCY is ignored: V6 uses sequential per-row checkpointing");
  }
  warnings.push("No branch/department is sent. CRM API must use current rep assignment rules and match lead branch to assigned rep branch.");
  warnings.push("Transport may still use legacy x-mzj-source=tiktok-snapchat for gateway compatibility. This is not the lead source; the CRM endpoint must honor payload sourceCode=meta_lead for new Meta leads.");
  return {
    version: VERSION,
    ok: true,
    required: {
      hasImportSecret: Boolean(clean(env?.IMPORT_SECRET)),
      hasGatewaySecret: Boolean(clean(env?.MZJ_GATEWAY_SECRET)),
      hasImportStateKv: Boolean(stateKv(env)),
    },
    sheets: Object.fromEntries(SOURCE_KEYS.map((key) =>
      [key, sourcePublicSettings(env, key)])),
    rules: {
      distinctTsvPerPlatform: true,
      independentKvCursorPerPlatform: true,
      newLeadStatus: first(env?.LEAD_INITIAL_STATUS, "عميل جديد"),
      defaultStartIndex: 0,
      legacyStartIndicesIgnored: ["SNAPCHAT_START_INDEX", "TIKTOK_START_INDEX",
        "NEW_TIKTOK_START_INDEX", "META_START_INDEX", "SHARED_START_INDEX",
        "SNAPCHAT_V5_START_INDEX", "META_V5_START_INDEX",
        "TIKTOK_V5_START_INDEX", "LIVE_IMPORT_START"],
      legacySharedTsvUrlIgnored: true,
      testLeadsAllowed: parseBoolean(env?.ALLOW_TEST_LEADS, false),
      scheduledImportEnabled: parseBoolean(env?.SCHEDULED_V6_IMPORT_ENABLED, false),
      legacyCarColumnVariablesIgnored: ["SNAPCHAT_CAR_COLUMN", "TIKTOK_CAR_COLUMN"],
      noFirebase: true, noDirectCrmWrite: true,
      crmHandlesDeduplication: true,
      crmMustAssignBothCashAndFinanceRepsUsingCurrentRules: true,
      workerDoesNotSetBranchOrDepartmentOrForcePaymentType: true,
      workerDoesNotSetGenericExistingCustomerStatus: true,
      allOutgoingPhoneFieldsNormalized: true,
      outgoingRawPhoneCellNormalized: true,
      importSendsNoForcedWhatsappContactChannels: true,
      explicitSourceAliasesMatchPerPlatform: true,
      legacyGatewayTransportHeaderKeptForCompatibility: true,
      platformMustSupportAllThreeSourceCodesAndNewLeadStatus: true,
      platformGatewayMayHaveServerSideDefaultBranch: true,
      sequentialRowWritesAndPerRowKvCheckpoint: true,
      maxRetryAttempts: boundedInt(env?.PLATFORM_MAX_RETRIES, 1, 0, 3) + 1,
      gatewayTimeoutMs: boundedInt(env?.PLATFORM_FETCH_TIMEOUT_MS, 45000, 1000, 120000),
      preservesV5KvCursor: true,
    },
    warnings,
  };
}

function publicHealth(env) {
  return {
    ok: true,
    service: SERVICE,
    version: VERSION,
    workerCode: WORKER_CODE,
    sources: [...SOURCE_KEYS],
    sheets: Object.fromEntries(SOURCE_KEYS.map((key) =>
      [key, { enabled: sourceEnabled(env, key),
        hasHeader: sourceHeaderRow(env, key) > 0 }])),
    storage: "platform_postgresql",
    importOnly: true,
    defaultInitialLeadStatus: "عميل جديد",
    routing: "crm_managed_no_forced_branch_or_department",
    checkpoint: "after_each_accepted_or_blank_row",
    retries: "transient_failures_same_event_id",
    sourceMetadata: "per_platform_no_forced_whatsapp_channel",
    phoneFormat: "normalized_9665xxxxxxxx_on_all_outgoing_phone_aliases",
    routes: {
      health: "GET /health",
      envCheck: "GET /env-check (protected)",
      previewSnapchat: "GET /preview/snapchat (protected)",
      previewMeta: "GET /preview/meta (protected)",
      previewTiktok: "GET /preview/tiktok (protected)",
      liveSnapchat: "GET|POST /live/snapchat (protected)",
      liveMeta: "GET|POST /live/meta (protected)",
      liveTiktok: "GET|POST /live/tiktok (protected)",
      liveAll: "GET|POST /live/all (protected)",
      importSnapchat: "GET|POST /import/snapchat?start=0&limit=100 (protected, NO checkpoint)",
      importMeta: "GET|POST /import/meta?start=0&limit=100 (protected, NO checkpoint)",
      importTiktok: "GET|POST /import/tiktok?start=0&limit=100 (protected, NO checkpoint)",
      test: "GET|POST /test/{snapchat|meta|tiktok} (disabled by default)",
      debugState: "GET /debug/state (protected)",
      restartSnapchat: "POST /admin/snapchat/restart (double-secret, explicit confirmation)",
    },
  };
}

async function debugState(env) {
  const values = await Promise.all(SOURCE_KEYS.map((key) => readState(env, key)));
  return {
    ok: true, version: VERSION,
    stateStorage: stateKv(env) ? "cloudflare_kv" : "missing",
    sources: Object.fromEntries(SOURCE_KEYS.map((key, index) =>
      [key, values[index]])),
  };
}


/* ===========================================================================
 * V11 MULTI-SHEET ADMIN (independent from all three legacy source cursor keys)
 * =========================================================================== */
const DYN_INDEX_KEY = "mzj:multisheet:v11:registry";
const DYN_SEEN_PREFIX = "mzj:multisheet:v11:seen:";
const DYN_RUN_PREFIX = "mzj:multisheet:v11:run:";
const DYN_MAX_SHEETS = 60;
const DYN_SCAN_LIMIT = 2000;
const DYN_BATCH_LIMIT = 15;
const DYN_SOURCE_INDEX_KEY = "mzj:multisheet:v13:source_registry";
const DYN_MAX_SOURCES = 100;

// Google Apps Script discovery: discovery never sends leads to CRM or alters seen KV.
const DISCOVERY_AUDIT_KEY = "mzj:multisheet:v14:discovery_audit";
const DISCOVERY_MAX_TABS = 60;
function discoveryPlatform(name) {
  const value = clean(name).toLowerCase();
  if (/^(meta|facebook|instagram|fb|ig)(?:[\s_\-]|$)/i.test(value)) return "meta_lead";
  if (/^(snap|snapchat)(?:[\s_\-]|$)/i.test(value)) return "snapchat_lead";
  if (/^(tiktok|tik tok|تيك توك)(?:[\s_\-]|$)/i.test(value)) return "tiktok_lead";
  if (/^(?:opensouq|open[\s_\-]?souq|السوق[\s_\-]*المفتوح)(?:[\s_\-]|$)/i.test(value)) return "opensouq";
  return "";
}
function discoveryColumn(headers, aliases) {
  const normalized = headers.map(normalizedHeading);
  for (const alias of aliases) {
    const index = normalized.indexOf(normalizedHeading(alias));
    if (index >= 0) return columnLetter(index);
  }
  return "";
}
function discoveryExistingGid(item) {
  try { return new URL(dynUrl(item.url)).searchParams.get("gid"); }
  catch { return null; }
}
function dynWorkbookKey(value) {
  try {
    const path = new URL(dynUrl(value)).pathname;
    const pub = path.match(/^\/spreadsheets\/d\/e\/([A-Za-z0-9_-]+)\/pub$/);
    if (pub) return `published:${pub[1]}`;
    const file = path.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]+)\/export$/);
    return file ? `file:${file[1]}` : "";
  } catch { return ""; }
}
function discoveryTsvUrl(base, gid) {
  const normalized = dynUrl(base);
  if (!dynWorkbookKey(normalized).startsWith("published:")) {
    throw new Error("Automatic discovery needs a Publish-to-web TSV workbook template");
  }
  const url = new URL(normalized);
  url.searchParams.set("gid", String(gid));
  url.searchParams.set("single", "true");
  url.searchParams.set("output", "tsv");
  return dynUrl(url.toString());
}
async function discoverNewSheets(env, { save = true } = {}) {
  const endpoint = clean(env?.MZJ_DISCOVERY_WEBAPP_URL);
  const secret = clean(env?.MZJ_DISCOVERY_SECRET);
  if (!endpoint || !secret) return {ok:true, configured:false, added:0, message:"Discovery not configured"};
  const parsed = new URL(endpoint);
  if (parsed.protocol !== "https:" || parsed.hostname !== "script.google.com" || !/\/macros\/s\/.+\/exec$/.test(parsed.pathname))
    throw new Error("MZJ_DISCOVERY_WEBAPP_URL must be an Apps Script /exec URL");
  const response = await fetchWithTimeout(endpoint, {
    method:"POST", headers:{"content-type":"application/json"},
    body:JSON.stringify({action:"discover", secret}), redirect:"follow"
  }, 20000);
  if (!response.ok) throw new Error("Discovery Web App HTTP " + response.status);
  const body = await response.json();
  if (!body?.ok || body.version !== "1.1.0" || !Array.isArray(body.sheets))
    throw new Error("Discovery Web App returned an invalid or unauthorized response");
  if (body.sheets.length > DISCOVERY_MAX_TABS) throw new Error("Too many discovered tabs");
  if (clean(env?.MZJ_DISCOVERY_SPREADSHEET_ID) &&
      body.spreadsheetId !== clean(env.MZJ_DISCOVERY_SPREADSHEET_ID))
    throw new Error("Discovery spreadsheet ID mismatch");
  const registry = await dynRegistry(env);
  // One Apps Script discovery response represents ONE spreadsheet workbook.
  // Published TSV links from unrelated files MUST NOT be mixed just because
  // they happen to reuse the same gid (most first tabs use gid=0).
  const explicitBase = clean(env?.MZJ_DISCOVERY_PUBLISHED_TSV_URL);
  const publishedEntries = registry.filter(x => dynWorkbookKey(x.url).startsWith("published:"));
  const publishedBooks = new Set(publishedEntries.map(x => dynWorkbookKey(x.url)));
  let publishedBase = "";
  if (explicitBase) {
    publishedBase = dynUrl(explicitBase);
    if (!dynWorkbookKey(publishedBase).startsWith("published:")) {
      throw new Error("MZJ_DISCOVERY_PUBLISHED_TSV_URL must be a published TSV link");
    }
  } else if (publishedBooks.size === 1) {
    publishedBase = publishedEntries[0].url;
  } else {
    throw new Error("Set MZJ_DISCOVERY_PUBLISHED_TSV_URL: discovery must not guess among different spreadsheet files");
  }
  const activeWorkbookKey = dynWorkbookKey(publishedBase);
  const known = new Set(registry.filter(x => dynWorkbookKey(x.url) === activeWorkbookKey)
    .map(discoveryExistingGid).filter(x => x !== null));
  const added = [], pending = [], skipped = [];
  for (const tab of body.sheets) {
    if (!tab || !Number.isSafeInteger(tab.gid) || tab.gid < 0 || !clean(tab.name)) continue;
    const gid = String(tab.gid);
    if (known.has(gid)) {skipped.push({gid,name:tab.name,reason:"already_registered"});continue;}
    if (tab.hidden) {skipped.push({gid,name:tab.name,reason:"hidden"});continue;}
    const sourceCode = discoveryPlatform(tab.name);
    const headers = Array.isArray(tab.headers) ? tab.headers.slice(0,80).map(clean) : [];
    const nameColumn = discoveryColumn(headers, FIELD_HEADERS.NAME);
    const phoneColumn = discoveryColumn(headers, FIELD_HEADERS.PHONE);
    if (!sourceCode || !nameColumn || !phoneColumn) {
      pending.push({gid,name:tab.name,reason:!sourceCode?"unknown_platform":"name_or_phone_header_not_recognized"});
      continue;
    }
    if (registry.length >= DYN_MAX_SHEETS) {pending.push({gid,name:tab.name,reason:"registry_full"});continue;}
    const url = discoveryTsvUrl(publishedBase,gid);
    // Validate TSV is actually published and matches the proposed mapping.
    const item = {id:"sheet_"+crypto.randomUUID().replace(/-/g,"").slice(0,24),
      name:clean(tab.name).slice(0,100),url,sourceCode,nameColumn,phoneColumn,
      identityScheme:"external-lead-id-v2", // NEW sheet only; old ledger identities unchanged
      hasHeader:true,enabled:false,discoveryPending:true,discoveredGid:gid,createdAt:nowIso()};
    try {
      const source = await dynFindSource(env,sourceCode);
      if (!source?.crmReady) throw new Error("CRM source not ready");
      const {sheet} = await dynFetch(env,item);
      if (sheet.headers.length < 2) throw new Error("No readable TSV header");
    } catch(e) {pending.push({gid,name:tab.name,reason:"tsv_validation_failed",error:errorText(e)});continue;}
    registry.push(item); known.add(gid); added.push({gid,name:item.name,sourceCode,nameColumn,phoneColumn,enabled:false});
  }
  if (save && added.length) await dynSaveRegistry(env,registry);
  const audit = {ok:true,configured:true,at:nowIso(),total:body.sheets.length,
    added:added.length,newSheets:added,pending,alreadyRegistered:skipped.length,
    note:"New sheets are disabled until explicitly approved; existing KV ledgers unchanged"};
  if (save) await stateKv(env).put(DISCOVERY_AUDIT_KEY,JSON.stringify(audit));
  return audit;
}


function isDynId(value) { return /^sheet_[a-f0-9]{24}$/.test(clean(value)); }
function dynPrefix(id) { return `DYN_${id.toUpperCase()}`; }
/**
 * Accept a distinct Google Sheets link for EVERY campaign, including links to
 * a completely different spreadsheet file (different document ID).
 * All formats are normalized to one read-only TSV endpoint for that workbook.
 * No private-auth cookies or Google API credentials are used by the Worker.
 *
 *  - https://docs.google.com/spreadsheets/d/FILE_ID/edit#gid=123
 *  - https://docs.google.com/spreadsheets/d/FILE_ID/export?format=tsv&gid=123
 *  - https://docs.google.com/spreadsheets/d/e/PUBLISHED_ID/pub?gid=123&single=true&output=tsv
 */
function dynUrl(value) {
  let input;
  try { input = new URL(clean(value)); }
  catch { throw new Error("رابط Google Sheets غير صحيح"); }
  if (input.protocol !== "https:" || input.hostname !== "docs.google.com" ||
      input.username || input.password) {
    throw new Error("استخدم رابط HTTPS من docs.google.com فقط");
  }
  const pub = input.pathname.match(/^\/spreadsheets\/d\/e\/([A-Za-z0-9_-]+)\/(?:pub|pubhtml)\/?$/);
  const file = input.pathname.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]+)\/(?:edit|view|preview|export|gviz\/tq)?\/?$/);
  if (!pub && !file) {
    throw new Error("الرابط لازم يكون رابط مشاركة Google Sheets أو نشر TSV، وليس رابط Drive أو Excel");
  }
  // Google Sheets commonly puts gid in the #gid=... fragment of a share link.
  let gid = input.searchParams.get("gid");
  if (!gid) {
    const fragmentParams = new URLSearchParams(input.hash.replace(/^#/, ""));
    gid = fragmentParams.get("gid");
  }
  // Google defaults to gid=0 for the first tab when no gid was copied.
  if (!gid) gid = "0";
  if (!/^\d{1,15}$/.test(gid)) throw new Error("معرّف تبويب الشيت gid غير صحيح");
  const result = pub
    ? new URL(`https://docs.google.com/spreadsheets/d/e/${pub[1]}/pub`)
    : new URL(`https://docs.google.com/spreadsheets/d/${file[1]}/export`);
  if (pub) {
    result.searchParams.set("gid", gid);
    result.searchParams.set("single", "true");
    result.searchParams.set("output", "tsv");
  } else {
    result.searchParams.set("format", "tsv");
    result.searchParams.set("gid", gid);
  }
  return result.toString();
}
function trackingColumnMap(value) {
  if(!value)return {};
  if(typeof value!=="object"||Array.isArray(value))throw new Error("Tracking column mapping must be an object");
  return Object.fromEntries(TRACKING_FIELDS.filter(k=>clean(value[k])).map(k=>[k,dynColumn(value[k])]));
}
function dynColumn(value) {
  const t = clean(value).toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(t)) throw new Error("Column must be a letter, like J or K");
  return t;
}
function dynMetaPlatformMode(value) {
  const mode = clean(value).toLowerCase() || "auto";
  if (!["auto", "fb", "ig"].includes(mode)) throw new Error("نوع ميتا لازم يكون auto أو fb أو ig");
  return mode;
}
const DYN_SOURCES = {
  meta_lead: "ميتا ليد", snapchat_lead: "سناب شات ليد",
  tiktok_lead: "تيك توك ليد",
  // Compatibility with sheets previously registered in V11.
  facebook_lead: "فيسبوك ليد", instagram_lead: "إنستجرام ليد",
};
const DYN_CORE_SOURCES = new Set(["meta_lead", "snapchat_lead", "tiktok_lead"]);
async function dynSourceRegistry(env) {
  const kv = stateKv(env);
  if (!kv) throw new Error("IMPORT_STATE_KV binding is missing");
  const custom = await kv.get(DYN_SOURCE_INDEX_KEY, "json") || [];
  if (!Array.isArray(custom)) throw new Error("Invalid custom source registry");
  return [
    ...Array.from(DYN_CORE_SOURCES, code => ({code, name:DYN_SOURCES[code], crmReady:true, builtIn:true})),
    ...custom,
  ];
}
function dynCrmSourcesUrl(env) {
  const gateway = new URL(first(env?.PLATFORM_INBOUND_URL, DEFAULT_PLATFORM_INBOUND_URL));
  if (gateway.protocol !== "https:") throw new Error("CRM gateway must use HTTPS");
  return gateway.origin + "/api/integrations/lead-sources";
}
async function dynCrmSourceRequest(env, method, data) {
  const secret=clean(env?.MZJ_GATEWAY_SECRET);
  if (!secret) throw new Error("MZJ_GATEWAY_SECRET is required for CRM source registration");
  const url=dynCrmSourcesUrl(env);
  const endpoint=method==="GET" ? url+"?code="+encodeURIComponent(data.code) : url;
  const response=await fetch(endpoint,{method,headers:{"x-mzj-gateway-secret":secret,"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify(data)}:{})});
  const payload=await response.json().catch(()=>({ok:false,error:"CRM returned non-JSON response"}));
  if (!response.ok || !payload.ok || !payload.registered) throw new Error("CRM source registration failed ("+response.status+"): "+(payload.error||"unavailable"));
  if (payload.source?.code !== data.code || payload.source?.name !== data.name) throw new Error("CRM source identity mismatch");
  return payload;
}
async function dynCustomSourceRegistry(env) {
  const saved = await stateKv(env).get(DYN_SOURCE_INDEX_KEY, "json") || [];
  if (!Array.isArray(saved)) throw new Error("Invalid custom sources");
  return saved;
}
function dynSourceCode(value) {
  const code = clean(value).toLowerCase();
  if (!/^[a-z][a-z0-9_]{2,47}$/.test(code)) throw new Error("Source code: 3-48 lowercase Latin letters, digits or underscore");
  return code;
}
async function dynFindSource(env, code) {
  const sources=await dynSourceRegistry(env);
  return sources.find(item=>item.code===code) || null;
}
async function dynAssertReady(env, sheet) {
  const source = await dynFindSource(env, sheet.sourceCode);
  if (!source) throw new Error("Source is no longer registered; import blocked");
  if (!source.crmReady) throw new Error("CRM source is not configured. Import blocked to prevent incorrect categorization: " + source.code);
  return source;
}
async function dynRegistry(env) {
  const kv = stateKv(env);
  if (!kv) throw new Error("IMPORT_STATE_KV binding is missing");
  const saved = await kv.get(DYN_INDEX_KEY, "json");
  if (!saved) return [];
  if (!Array.isArray(saved)) throw new Error("Invalid dynamic sheet registry");
  return saved;
}
async function dynSaveRegistry(env, items) {
  await stateKv(env).put(DYN_INDEX_KEY, JSON.stringify(items));
}
function dynOverlay(env, sheet, source) {
  const prefix = dynPrefix(sheet.id);
  return {
    ...env,
    [`${prefix}_TSV_URL`]: sheet.url,
    [`${prefix}_IMPORT_ENABLED`]: String(sheet.enabled),
    [`${prefix}_HEADER_ROW`]: String(sheet.hasHeader ? 1 : 0),
    [`${prefix}_NAME_COLUMN`]: sheet.nameColumn,
    [`${prefix}_PHONE_COLUMN`]: sheet.phoneColumn,
    ...Object.fromEntries(TRACKING_FIELDS.filter(k=>sheet.trackingColumns?.[k]).map(k=>[`${prefix}_${k}_COLUMN`,sheet.trackingColumns[k]])),
    // OpenSouq's published TSV has the vehicle name in column D.
    // Other sources keep their existing header-based vehicle detection.
    ...(sheet.carColumn ? { [`${prefix}_V6_CAR_COLUMN`]: sheet.carColumn } : sheet.sourceCode === "opensouq" ? { [`${prefix}_V6_CAR_COLUMN`]: "D" } : {}),
    ...(sheet.campaignColumn ? { [`${prefix}_CAMPAIGN_COLUMN`]: sheet.campaignColumn } : {}),
    ...(sheet.sourceCode === "meta_lead" && sheet.platformColumn ? { [`${prefix}_PLATFORM_COLUMN`]: sheet.platformColumn } : {}),
    ...(sheet.sourceCode === "meta_lead" && sheet.metaPlatformMode
      ? { [`${prefix}_META_PLATFORM_MODE`]: sheet.metaPlatformMode } : {}),
    ...(sheet.sourceCode === "meta_lead" && ["fb", "ig"].includes(sheet.metaPlatformMode)
      ? { [`${prefix}_META_FIXED_PLATFORM`]: sheet.metaPlatformMode } : {}),
    [`${prefix}_SOURCE_CODE`]: sheet.sourceCode,
    [`${prefix}_SOURCE_NAME`]: source?.name || DYN_SOURCES[sheet.sourceCode] || sheet.sourceCode,
    [`${prefix}_LIVE_LIMIT`]: String(DYN_BATCH_LIMIT),
    [`${prefix}_V6_START_INDEX`]: "0",
    // The CRM gateway's existing legacy transport header is preserved.
  };
}
async function dynFetch(env, item) {
  const source = await dynAssertReady(env, item);
  const venv = dynOverlay(env, item, source);
  return { sheet: await fetchSheet(venv, item.id), venv };
}
async function dynIdentity(sheet, row, venv, id, identityScheme = "") {
  const phoneRaw = readLeadField(venv, sheet, row, id, "PHONE");
  if (/\d(?:\.\d+)?e\+?\d+/i.test(toEnglishDigits(phoneRaw))) return null;
  const phone = normalizeKsaPhone(phoneRaw);
  const name = clean(readLeadField(venv, sheet, row, id, "NAME"));
  if (!phone || !name) return null;
  // Stable across row deletions or reordering; event change when lead row changes.
  const leadIdIndex = sheet.headers.findIndex((h) => ["id", "lead_id", "lead id"].includes(normalizedHeading(h)));
  const externalId = leadIdIndex >= 0 ? clean(row.cells[leadIdIndex]) : "";
  const stablePlatformId = identityScheme === "external-lead-id-v2"
    ? readLeadField(venv,sheet,row,id,"EXTERNAL_LEAD_ID") : "";
  const stableCampaignId = identityScheme === "external-lead-id-v2"
    ? readLeadField(venv,sheet,row,id,"CAMPAIGN_ID") : "";
  const provider=providerForCode(rowSourceDefinition(venv,sheet,row,id).code);
  const fresh=freshTrackedRow(venv,sheet,row,id)&&provider;
  const forwardId=providerId(readLeadField(venv,sheet,row,id,"EXTERNAL_LEAD_ID"),"lead",provider);
  const identity = fresh ? (forwardId?`forward:${provider}:${forwardId}`:`forward:${provider}:${readLeadField(venv,sheet,row,id,"DATE")}|${readLeadField(venv,sheet,row,id,"AD_ID")}|${name}|${phone}`)
    : stablePlatformId ? `provider-id:${stablePlatformId}`
    : externalId ? `id:${externalId}`
    : stableCampaignId ? `campaign:${stableCampaignId}|name:${name}|phone:${phone}`
    : `name:${name}|phone:${phone}`;
  return (await sha256Hex(id + "|" + identity)).slice(0, 48);
}
async function dynReadRun(env, id) {
  return await stateKv(env).get(DYN_RUN_PREFIX + id, "json") || {};
}
async function dynImport(env, item, { limit = DYN_BATCH_LIMIT, preview = false, baseline = false } = {}) {
  const { sheet, venv } = await dynFetch(env, item);
  if (sheet.rows.length > DYN_SCAN_LIMIT) {
    throw new Error(`Sheet exceeds ${DYN_SCAN_LIMIT} rows; split the sheet before enabling automation`);
  }
  const amount = boundedInt(limit, DYN_BATCH_LIMIT, 1, DYN_BATCH_LIMIT);
  const result = { ok: true, id: item.id, name: item.name, totalRows: sheet.rows.length,
    added: 0, updated: 0, accepted: 0, alreadySeen: 0, invalid: 0, failed: 0,
    processed: 0, errors: [], sample: [], at: nowIso() };
  for (const row of sheet.rows) {
    const sourceDef=rowSourceDefinition(venv,sheet,row,item.id);
    const nativeProvider=providerForCode(sourceDef.code);
    if(!preview&&!baseline&&nativeProvider&&forwardStart(venv)&&!freshTrackedRow(venv,sheet,row,item.id)) {
      // New version must not replay historic rows. Do not change old seen keys.
      const date=provenLeadDate(readLeadField(venv,sheet,row,item.id,"DATE"));
      result.invalid++; if(result.errors.length<10)result.errors.push({row:row.googleSheetRow,reason:date?"before_tracking_start":"unverified_lead_date"});continue;
    }
    const fingerprint = await dynIdentity(sheet, row, venv, item.id, item.identityScheme);
    if (!fingerprint) {
      result.invalid++;
      if (result.errors.length < 10) result.errors.push({ row: row.googleSheetRow, reason: "missing_name_or_invalid_phone" });
      continue;
    }
    const key = DYN_SEEN_PREFIX + item.id + ":" + fingerprint;
    const seen = Boolean(await stateKv(env).get(key));
    if (seen) result.alreadySeen++;
    if (seen && !preview) continue;
    if (result.processed >= amount) break;
    const name = readLeadField(venv, sheet, row, item.id, "NAME");
    const phone = normalizeKsaPhone(readLeadField(venv, sheet, row, item.id, "PHONE"));
    if (preview) {
      const rowSource = rowSourceDefinition(venv, sheet, row, item.id);
      if (rowSource.invalid) {
        result.invalid++;
        if (result.errors.length < 10) result.errors.push({row:row.googleSheetRow,reason:rowSource.reason});
        continue;
      }
      const campaign = campaignForLead(venv, sheet, row, item.id, rowSource);
      result.sample.push({ row: row.googleSheetRow, name, phoneMasked: maskPhone(phone),
        source: rowSource.code, carName: readLeadField(venv, sheet, row, item.id, "CAR"),
        campaignName: campaign.campaignName, sheetCampaignName: campaign.sheetCampaignName,
        campaignId: readLeadField(venv,sheet,row,item.id,"CAMPAIGN_ID"),
        adId: readLeadField(venv,sheet,row,item.id,"AD_ID"),
        adName: readLeadField(venv,sheet,row,item.id,"AD_NAME"), adGroupId: readLeadField(venv,sheet,row,item.id,"AD_SET_ID"), adGroupName: readLeadField(venv,sheet,row,item.id,"AD_GROUP_NAME"), formId: readLeadField(venv,sheet,row,item.id,"FORM_ID"), formName: readLeadField(venv,sheet,row,item.id,"FORM_NAME"), leadCreatedAt: provenLeadDate(readLeadField(venv,sheet,row,item.id,"DATE")),
        adAccountId: readLeadField(venv,sheet,row,item.id,"ACCOUNT_ID"),
        externalLeadId: readLeadField(venv,sheet,row,item.id,"EXTERNAL_LEAD_ID"),
        metaPlatform: campaign.metaPlatform, alreadySeen: seen });
      result.processed++; continue;
    }
    if (baseline) {
      await stateKv(env).put(key, JSON.stringify({ baseline: true, at: nowIso() }));
      result.processed++; continue;
    }
    // Do not send a new source until its previous attempt has been resolved.
    const sent = await processRow({ sheet, row, sourceKey: item.id }, venv);
    if (!sent.ok) {
      result.ok = false; result.failed++;
      result.errors.push({ row: row.googleSheetRow, reason: sent.reason, error: sent.error });
      break;
    }
    await stateKv(env).put(key, JSON.stringify({ row: row.googleSheetRow,
      eventId: sent.eventId, leadId: sent.leadId, kind: sent.kind, at: nowIso() }));
    result.processed++;
    if (sent.kind === "added") result.added++;
    else if (sent.kind === "updated") result.updated++;
    else result.accepted++;
  }
  if (!preview && !baseline) {
    await stateKv(env).put(DYN_RUN_PREFIX + item.id, JSON.stringify(result));
  }
  return result;
}

function dynAuth(request, env) {
  const password = clean(env?.SHEETS_ADMIN_PASSWORD);
  // Fail closed if unset or weak. Use Cloudflare Secret >= 16 chars.
  if (password.length < 16) return false;
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Basic ")) return false;
  try {
    const [user, pass] = atob(authorization.slice(6)).split(":");
    return timingSafeEqualText(user, "admin") && timingSafeEqualText(pass, password);
  } catch { return false; }
}
function adminUnauthorized() {
  return new Response("Authentication required", { status: 401, headers: {
    "WWW-Authenticate": 'Basic realm="MZJ Sheets Admin", charset="UTF-8"',
    "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8",
  } });
}
function adminSecurityHeaders() {
  return { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "x-frame-options": "DENY", "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer", "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" };
}
function adminOriginOkay(request) {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}
function adminHtml() {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MZJ | إدارة مصادر العملاء</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;600;700;800;900&display=swap">
<style>
:root{--brown:#572b22;--brown2:#794334;--peach:#eb8d68;--pale:#faf0eb;--line:#eadbd5;--canvas:#fbf9f7;--ink:#47271f;--muted:#86706a;--white:#fff;--warn:#a34d36;--shadow:0 10px 32px rgba(69,35,27,.06)}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--canvas);color:var(--ink);font:15px Tajawal,"Segoe UI",Tahoma,Arial,sans-serif;line-height:1.65}button,input,select{font:inherit}button{cursor:pointer;transition:.15s ease}button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid rgba(235,141,104,.35);outline-offset:2px}header{background:#fff;border-bottom:1px solid var(--line);padding:17px max(24px,calc((100vw - 1170px)/2));display:flex;align-items:center;gap:15px;justify-content:space-between;flex-wrap:wrap}.brand{display:flex;gap:14px;align-items:center}.mark{background:var(--brown);color:white;border-radius:14px;min-width:54px;height:54px;display:grid;place-items:center;font-size:22px;font-weight:900}.brand h1{font-size:21px;line-height:1.2;margin:0;color:var(--brown)}.brand p{font-size:12px;margin:5px 0 0;color:var(--muted)}.header-pill{background:var(--pale);border:1px solid var(--line);color:var(--brown);padding:8px 14px;border-radius:30px;font-weight:700;font-size:12px}main{max-width:1170px;margin:28px auto;padding:0 20px 50px}.intro{padding:23px 28px;background:linear-gradient(105deg,#5a2e24,#7c4434);color:white;border-radius:20px;display:flex;justify-content:space-between;align-items:center;gap:20px;box-shadow:var(--shadow)}.intro h2{margin:0;font-size:23px}.intro p{margin:6px 0 0;color:#f5ddd2;font-size:13px}.intro .spark{font-size:43px;opacity:.35}.stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin:17px 0}.stat{background:white;border:1px solid var(--line);border-radius:15px;padding:17px 20px;box-shadow:var(--shadow)}.stat strong{display:block;font-size:27px;color:var(--brown);line-height:1.25}.stat span{color:var(--muted);font-size:13px}.layout{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:18px;align-items:start}.card{background:#fff;border:1px solid var(--line);border-radius:18px;padding:25px;box-shadow:var(--shadow);margin-bottom:18px}.section-head{display:flex;justify-content:space-between;align-items:start;gap:12px;margin-bottom:18px}.section-head h2{margin:0;font-size:19px;color:var(--brown)}.section-head p{font-size:12px;color:var(--muted);margin:3px 0 0}.eyebrow{font-size:11px;background:var(--pale);color:var(--brown);border-radius:99px;padding:4px 11px;white-space:nowrap;font-weight:700}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}label.field{display:block;font-size:12px;font-weight:800;margin:0 0 6px;color:var(--brown)}.field-wrap{margin-bottom:15px}input:not([type=checkbox]),select{width:100%;padding:11px 13px;min-height:45px;background:#fff;border:1px solid #dfcac2;border-radius:10px;color:var(--ink);direction:rtl}input[type=url]{direction:ltr;text-align:left;font-size:12px}input::placeholder{color:#ab9b96}button{border:none;background:var(--brown);border-radius:10px;color:white;padding:10px 16px;font-weight:700}button:hover{background:var(--brown2)}button.secondary{background:#f7eeea;color:var(--brown);border:1px solid var(--line)}button.secondary:hover{background:#f0dfd7}button.danger{background:#fff6f2;color:#a43d2b;border:1px solid #efccc1}button.danger:hover{background:#f9e8e2}.checks{display:flex;align-items:center;gap:20px;flex-wrap:wrap;margin:14px 0 20px}.check{display:inline-flex;align-items:center;gap:8px;font-size:13px;cursor:pointer}.check input{accent-color:var(--brown);height:17px;width:17px}.submit{display:flex;align-items:center;justify-content:space-between;gap:13px;border-top:1px solid var(--line);padding-top:15px}.submit p{margin:0;font-size:12px;color:var(--muted)}.entry{border:1px solid var(--line);padding:16px;border-radius:13px;margin-bottom:12px;background:#fff}.entry h3{font-size:15px;margin:0;color:var(--brown)}.entry p{color:var(--muted);font-size:12px;margin:7px 0}.entry-top{display:flex;align-items:center;justify-content:space-between;gap:12px}.chip{background:#eaf4ed;color:#396a4c;border-radius:99px;padding:2px 10px;font-size:11px;font-weight:700}.chip.off{background:#f6eeeb;color:#95695b}.actions{display:flex;flex-wrap:wrap;gap:7px;margin-top:12px}.actions button{padding:8px 11px;font-size:12px}.muted{color:var(--muted);font-size:12px}.status{white-space:pre-wrap;overflow-wrap:anywhere;direction:ltr;text-align:left;background:#faf6f3;border:1px solid var(--line);padding:14px;border-radius:11px;font:12px/1.7 Consolas,monospace;max-height:290px;overflow:auto}.empty{padding:35px 12px;text-align:center;color:var(--muted);background:#fcf9f7;border:1px dashed var(--line);border-radius:12px;font-size:13px}.tip{border-right:3px solid var(--peach);background:#fdf7f3;border-radius:8px;padding:10px 12px;font-size:12px;color:var(--muted);margin-top:14px}a{color:var(--brown)}@media(max-width:820px){.layout{grid-template-columns:1fr}.intro{padding:20px}.intro h2{font-size:19px}main{margin-top:15px}.card{padding:18px}}@media(max-width:520px){.grid{grid-template-columns:1fr}.stats{gap:7px}.stat{padding:13px}.stat strong{font-size:22px}.submit{flex-direction:column;align-items:stretch}.submit button{width:100%}header{padding:14px 20px}.brand h1{font-size:17px}}
</style></head>
<body><header><div class="brand"><div class="mark">MZJ</div><div><h1>إدارة مصادر العملاء</h1><p>مجموعة محمد ذعار العجمي للسيارات</p></div></div><span class="header-pill">Google Sheets ↔ CRM</span></header>
<main><section class="intro"><div><h2>لوحة إدارة ربط العملاء</h2><p>أضف أوراقك، حدد الأعمدة والمصدر، وراقب الاستيراد من مكان واحد.</p></div><div class="spark">◈</div></section>
<section class="stats"><div class="stat"><strong id="totalCount">—</strong><span>روابط الشيتات المختلفة</span></div><div class="stat"><strong id="activeCount">—</strong><span>أوراق مفعلة</span></div><div class="stat"><strong id="scheduleCount">—</strong><span>التشغيل التلقائي</span></div></section>
<section class="card"><div class="section-head"><div><h2>إدارة مصادر العملاء</h2><p>أنشئ مصدرًا جديدًا الآن واربط به أوراق Google Sheets وقت الحاجة. المصدر الجديد يحتاج تعريفًا معتمدًا في CRM قبل الاستيراد.</p></div><span class="eyebrow">مصادر مستقلة</span></div>
<form id="sourceForm"><div class="grid"><div class="field-wrap"><label class="field">اسم المصدر داخل CRM</label><input name="name" required maxlength="90" placeholder="مثال: جوجل ليد"></div><div class="field-wrap"><label class="field">كود المصدر (إنجليزي)</label><input name="code" required maxlength="48" pattern="[a-z][a-z0-9_]{2,47}" placeholder="google_lead" dir="ltr"></div></div><div class="submit"><p>لن يتم إرسال أي عميل من مصدر جديد حتى يتعرّف عليه CRM رسميًا، منعًا لتسجيل مصدر غلط.</p><button type="submit">+ حفظ المصدر الجديد</button></div></form><div class="actions"><button type="button" id="syncPendingSources" class="secondary">ربط المصادر المعلقة مع CRM</button></div><div class="actions"><button type="button" id="discoverNow" class="secondary">اكتشاف أوراق Google Sheets الجديدة</button></div><div id="sourcesList" style="margin-top:17px" class="empty">جارٍ تحميل المصادر...</div></section>
<div class="layout"><div><section class="card"><div class="section-head"><div><h2>إضافة رابط شيت مستقل</h2><p>اربط أي عدد من ملفات Google Sheets المختلفة بنفس المنصة؛ كل رابط وحملة لهما سجل استيراد مستقل</p></div><span class="eyebrow">ربط جديد</span></div>
<form id="new"><div class="grid"><div class="field-wrap"><label class="field">اسم الورقة</label><input name="name" required maxlength="100" placeholder="مثال: حملة أكتوبر"></div><div class="field-wrap"><label class="field">مصدر العملاء</label><select id="sourceSelect" name="sourceCode" required><option value="">جارٍ تحميل المصادر...</option></select></div></div>
<div class="field-wrap"><label class="field">رابط Google Sheets الجديد (مختلف عن الروابط المضافة)</label><input name="url" required type="url" placeholder="https://docs.google.com/spreadsheets/d/FILE_ID/edit#gid=0"><p class="muted">يقبل رابط المشاركة العادي أو رابط نشر TSV، حتى لو كل حملة في ملف Google Sheets منفصل. لازم تكون الورقة قابلة للقراءة بدون تسجيل دخول (أي شخص معه الرابط: قارئ، أو نشر على الويب).</p></div>
<div class="grid"><div class="field-wrap"><label class="field">عمود اسم العميل</label><input name="nameColumn" required value="A" placeholder="A"></div><div class="field-wrap"><label class="field">عمود رقم الجوال</label><input name="phoneColumn" required value="B" placeholder="B"></div></div>
<div class="grid"><div class="field-wrap"><label class="field">عمود اسم السيارة (اختياري)</label><input name="carColumn" placeholder="مثال: F"></div><div class="field-wrap"><label class="field">عمود اسم الحملة (اختياري)</label><input name="campaignColumn" placeholder="مثال: G"></div></div>
<div class="field-wrap" id="metaPlatformField" hidden><label class="field">نوع بيانات ميتا داخل هذا الرابط</label><select name="metaPlatformMode"><option value="auto">متنوع: يُقرأ من عمود Platform</option><option value="fb">فيسبوك فقط — كل الصفوف FB</option><option value="ig">إنستجرام فقط — كل الصفوف IG</option></select><label class="field" style="margin-top:10px">عمود Platform (اختياري عند اختيار فيسبوك/إنستجرام فقط)</label><input name="platformColumn" placeholder="تلقائي من عنوان Platform أو مثال: L"><p class="muted">يمكن ربط ملف مختلف لفيسبوك وملف مختلف لإنستجرام تحت ميتا، مع الحفاظ على مصدر العميل.</p></div>
<div class="checks"><label class="check"><input name="hasHeader" type="checkbox"> أول صف يحتوي على أسماء الأعمدة</label><span class="muted">سيُحفظ الرابط متوقفًا حتى تفعّله يدويًا بعد المعاينة.</span></div>
<div class="submit"><p>إضافة رابط جديد لا تستبدل أي رابط قديم. افحص المعاينة أولًا، ثم فعّل الاستيراد من القائمة.</p><button type="submit">+ إضافة رابط جديد مستقل</button></div></form><div class="tip">الأرقام المكتوبة بصيغة علمية مثل E+11 لا تُستورد. احفظ أرقام الجوال كنص كامل أولاً.</div></section></div>
<div><section class="card"><div class="section-head"><div><h2>روابط الشيتات المرتبطة</h2><p>يمكن أن تكون كل حملة على ملف Google Sheets مختلف؛ المعاينة والاستيراد والتفعيل مستقلان</p></div><button class="secondary" onclick="load()">تحديث</button></div><div id="list" class="empty">جارٍ تحميل الأوراق...</div></section><section class="card"><div class="section-head"><div><h2>نتيجة آخر عملية</h2><p>استجابة الوركر، حالة الاستيراد والأخطاء</p></div></div><pre id="out" class="status">—</pre></section></div></div></main>
<script>
const base='/admin/api/sheets';const sourceApi='/admin/api/sources';
function el(t,s){const a=document.createElement(t);if(s!==undefined)a.textContent=s;return a;}
async function call(url,options={}){const r=await fetch(url,{credentials:'same-origin',headers:{'content-type':'application/json'},...options});const j=await r.json();if(!r.ok||j.ok===false)throw Error(j.error||JSON.stringify(j));return j;}
function show(x){document.querySelector('#out').textContent=JSON.stringify(x,null,2);}
async function loadSources(){
 const host=document.querySelector('#sourcesList');const selection=document.querySelector('#sourceSelect');
 try{const data=await call(sourceApi);host.replaceChildren();selection.replaceChildren();
 if(!data.sources.length){host.textContent='لا توجد مصادر';return;}
 for(const source of data.sources){
  const opt=el('option',source.name + (source.crmReady?'':' — بانتظار ربط CRM'));opt.value=source.code;selection.append(opt);
  const item=el('div');item.className='entry';const row=el('div');row.className='entry-top';row.append(el('h3',source.name));const tag=el('span',source.crmReady?'متاح للاستيراد':'بانتظار ربط CRM');tag.className='chip'+(source.crmReady?'':' off');row.append(tag);item.append(row);item.append(el('p','كود المصدر: '+source.code+(source.builtIn?' | مصدر أساسي':'')));
  if(!source.builtIn){const actions=el('div');actions.className='actions';const b=el('button','حذف المصدر غير المستخدم');b.className='danger';b.onclick=async()=>{if(!confirm('حذف تعريف المصدر من لوحة الوركر؟'))return;try{show(await call(sourceApi+'/'+encodeURIComponent(source.code),{method:'POST',body:JSON.stringify({action:'delete'})}));await loadSources();}catch(e){show({error:e.message})}};actions.append(b);item.append(actions)}
  host.append(item);
 }
 host.className='';updateMetaPlatformField();
 }catch(e){host.textContent=e.message;}
}
document.querySelector('#discoverNow').onclick=async()=>{try{show(await call('/admin/api/discovery',{method:'POST',body:JSON.stringify({})}));await load();}catch(e){show({error:e.message})}};
document.querySelector('#syncPendingSources').onclick=async()=>{try{show(await call(sourceApi+'/sync-pending',{method:'POST',body:JSON.stringify({})}));await loadSources();}catch(e){show({error:e.message})}};
document.querySelector('#sourceForm').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget;const obj=Object.fromEntries(new FormData(form).entries());try{show(await call(sourceApi,{method:'POST',body:JSON.stringify(obj)}));form.reset();await loadSources();}catch(err){show({error:err.message});}};
function updateMetaPlatformField(){const isMeta=document.querySelector('#sourceSelect').value==='meta_lead';document.querySelector('#metaPlatformField').hidden=!isMeta;document.querySelector('[name="platformColumn"]').disabled=!isMeta;document.querySelector('[name="metaPlatformMode"]').disabled=!isMeta;}
document.querySelector('#sourceSelect').addEventListener('change',updateMetaPlatformField);
async function load(){const host=document.querySelector('#list');host.className='empty';host.textContent='جارٍ التحميل...';try{const data=await call(base);document.querySelector('#totalCount').textContent=data.sheets.length;document.querySelector('#activeCount').textContent=data.sheets.filter(s=>s.enabled).length;document.querySelector('#scheduleCount').textContent=data.scheduledEnabled?'مفعّل':'متوقف';host.replaceChildren();if(!data.sheets.length){host.textContent='لم تتم إضافة أوراق بعد';return;}host.className='';for(const s of data.sheets){const item=el('div');item.className='entry';const top=el('div');top.className='entry-top';top.append(el('h3',s.name+' — '+s.sourceName));const chip=el('span',s.enabled?'مفعلة':'متوقفة');chip.className='chip'+(s.enabled?'':' off');top.append(chip);item.append(top);item.append(el('p','عمود الاسم: '+s.nameColumn+'  |  عمود الجوال: '+s.phoneColumn+'  |  عمود السيارة: '+(s.carColumn||'تلقائي')+'  |  عمود الحملة: '+(s.campaignColumn||'تلقائي') +(s.sourceCode==='meta_lead'?'  |  ميتا: '+(s.metaPlatformMode||'auto')+'  |  عمود Platform: '+(s.platformColumn||'تلقائي') : '')));item.append(el('p','آخر استيراد: '+(s.lastRun?.at||'لم يتم بعد')+'  |  رقم الربط المستقل: '+s.id));const link=el('a','فتح رابط الشيت');link.href=s.url;link.target='_blank';link.rel='noopener noreferrer';item.append(link);const urlView=el('p',s.url);urlView.style.cssText='direction:ltr;text-align:left;word-break:break-all;font-size:11px';item.append(urlView);const actions=el('div');actions.className='actions';for(const [label,action,klass] of [['معاينة','preview','secondary'],['إضافة رابط مختلف لنفس المنصة','addlink','secondary'],['تعديل','edit','secondary'],['أعمدة التتبع','tracking','secondary'],['استيراد 5','run',''],[s.enabled?'إيقاف':'تشغيل','toggle','secondary'],['حذف الورقة','delete','danger']]){const b=el('button',label);b.className=klass;b.onclick=async()=>{if(action==='addlink'){const f=document.querySelector('#new');f.reset();f.querySelector('[name="sourceCode"]').value=s.sourceCode;f.querySelector('[name="nameColumn"]').value=s.nameColumn||'A';f.querySelector('[name="phoneColumn"]').value=s.phoneColumn||'B';f.querySelector('[name="carColumn"]').value=s.carColumn||'';f.querySelector('[name="campaignColumn"]').value=s.campaignColumn||'';f.querySelector('[name="platformColumn"]').value=s.platformColumn||'';f.querySelector('[name="metaPlatformMode"]').value=s.metaPlatformMode||'auto';f.querySelector('[name="hasHeader"]').checked=!!s.hasHeader;updateMetaPlatformField();f.scrollIntoView({behavior:'smooth',block:'center'});f.querySelector('[name="url"]').focus();return;}if(action==='tracking'){const input=prompt('أعمدة التتبع (JSON): ACCOUNT_ID, CAMPAIGN_ID, AD_SET_ID, AD_GROUP_NAME, AD_ID, AD_NAME, CREATIVE_ID, FORM_ID, FORM_NAME, EXTERNAL_LEAD_ID, DATE. مثال: {\"AD_ID\":\"F\"}. اترك {} للاكتشاف التلقائي.',JSON.stringify(s.trackingColumns||{}));if(input===null)return;try{const trackingColumns=JSON.parse(input);show(await call(base+'/'+encodeURIComponent(s.id)+'/edit',{method:'POST',body:JSON.stringify({trackingColumns})}));await load();}catch(e){show({error:e.message});}return;}if(action==='edit'){const carColumn=prompt('عمود اسم السيارة (مثال F). فارغ = تلقائي:',s.carColumn||'');if(carColumn===null)return;const campaignColumn=prompt('عمود اسم الحملة (مثال G). فارغ = تلقائي:',s.campaignColumn||'');if(campaignColumn===null)return;let platformColumn=s.platformColumn||'';let metaPlatformMode=s.metaPlatformMode||'auto';if(s.sourceCode==='meta_lead'){platformColumn=prompt('عمود Platform لميتا (مثال L). فارغ = اكتشاف تلقائي:',platformColumn);if(platformColumn===null)return;metaPlatformMode=prompt('نوع منصة ميتا: auto أو fb أو ig',metaPlatformMode);if(metaPlatformMode===null)return;}try{show(await call(base+'/'+encodeURIComponent(s.id)+'/edit',{method:'POST',body:JSON.stringify({carColumn,campaignColumn,...(s.sourceCode==='meta_lead'?{platformColumn,metaPlatformMode}:{})})}));await load();}catch(e){show({error:e.message})}return;}if(action==='run' &&!confirm('هل تريد استيراد حتى 5 عملاء من '+s.name+' إلى CRM؟'))return;if(action==='toggle'&&!s.enabled&&s.discoveryPending&&!confirm('تحذير: تشغيل الورقة المكتشفة سيبدأ استيراد الصفوف القديمة غير المسجلة في KV أيضًا. هل راجعت العملاء القدامى وتأكدت من سلامة التفعيل؟'))return;if(action==='delete'&&!confirm('حذف إعداد الورقة فقط؟ لن يتم حذف عملاء CRM'))return;try{const r=await call(base+'/'+encodeURIComponent(s.id)+'/'+action,{method:'POST',body:JSON.stringify({})});show(r);await load();}catch(e){show({error:e.message});}};actions.append(b);}item.append(actions);host.append(item);}}catch(e){host.textContent=e.message;}}
document.querySelector('#new').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget;const fields=new FormData(form);const obj=Object.fromEntries(fields.entries());obj.hasHeader=fields.has('hasHeader');obj.enabled=fields.has('enabled');try{const r=await call(base,{method:'POST',body:JSON.stringify(obj)});show(r);const selectedSource=obj.sourceCode;form.reset();form.querySelector('[name="sourceCode"]').value=selectedSource;updateMetaPlatformField();await load();}catch(err){show({error:err.message});}};
loadSources();load();
</script></body></html>`;
}
async function dynAdmin(request, env, url) {
  if (!dynAuth(request, env)) return adminUnauthorized();
  if (request.method === "GET" && (url.pathname === "/admin" || url.pathname === "/admin/")) {
    return new Response(adminHtml(), { headers: adminSecurityHeaders() });
  }
  const path = url.pathname;
  if (!path.startsWith("/admin/api/sheets") && !path.startsWith("/admin/api/sources") && path !== "/admin/api/discovery") return json({ok:false,error:"Not found"},404);
  if (request.method === "POST" && (!adminOriginOkay(request) ||
     !/^application\/json/i.test(request.headers.get("content-type")||""))) {
    return json({ok:false,error:"Invalid Origin or Content-Type"},403);
  }
  if (request.method === "GET" && path === "/admin/api/sources") {
    return json({ok:true,sources:await dynSourceRegistry(env)});
  }
  if (request.method === "POST" && path === "/admin/api/sources") {
    const body=await request.json();
    const code=dynSourceCode(body.code);
    const name=clean(body.name).slice(0,90);
    if (!name) return json({ok:false,error:"Source name required"},400);
    const existing=await dynSourceRegistry(env);
    if (existing.length>=DYN_MAX_SOURCES) return json({ok:false,error:"Maximum 100 sources"},400);
    if (existing.some(x=>x.code===code || x.name===name) || DYN_SOURCES[code]) return json({ok:false,error:"Source already exists"},409);
    const custom=await dynCustomSourceRegistry(env);
    // Register in the platform first; never claim success if CRM rejected the source.
    const registration=await dynCrmSourceRequest(env,"POST",{code,name});
    const source={code,name,crmReady:true,builtIn:false,createdAt:nowIso()};
    custom.push(source); await stateKv(env).put(DYN_SOURCE_INDEX_KEY,JSON.stringify(custom));
    return json({ok:true,source,crmRegistered:true,registration});
  }
  if (request.method === "POST" && path === "/admin/api/sources/sync-pending") {
    const custom=await dynCustomSourceRegistry(env);const synced=[];const errors=[];
    for (const source of custom.filter(s=>!s.crmReady)) {
      try {await dynCrmSourceRequest(env,"POST",{code:source.code,name:source.name});source.crmReady=true;synced.push(source.code);}
      catch(e){errors.push({code:source.code,error:String(e?.message||e)});}
    }
    await stateKv(env).put(DYN_SOURCE_INDEX_KEY,JSON.stringify(custom));
    return json({ok:errors.length===0,synced,errors});
  }
  const sourceDelete=path.match(/^\/admin\/api\/sources\/([a-z][a-z0-9_]{2,47})$/);
  if (request.method==="POST" && sourceDelete) {
    const body=await request.json();
    if (body.action!=="delete") return json({ok:false,error:"Invalid action"},400);
    const code=sourceDelete[1];
    if (DYN_CORE_SOURCES.has(code)) return json({ok:false,error:"Built-in source cannot be deleted"},403);
    const registry=await dynRegistry(env);
    if (registry.some(sheet=>sheet.sourceCode===code)) return json({ok:false,error:"Delete or unlink associated sheets first"},409);
    const custom=await dynCustomSourceRegistry(env);
    if (!custom.some(s=>s.code===code)) return json({ok:false,error:"Unknown source"},404);
    await stateKv(env).put(DYN_SOURCE_INDEX_KEY,JSON.stringify(custom.filter(s=>s.code!==code)));
    return json({ok:true,deleted:code});
  }
  if (request.method === "POST" && path === "/admin/api/discovery") {
    return json(await discoverNewSheets(env));
  }
  const registry = await dynRegistry(env);
  if (request.method === "GET" && path === "/admin/api/sheets") {
    return json({ ok:true, version:VERSION, scheduledEnabled:parseBoolean(env?.DYNAMIC_SCHEDULED_ENABLED,false),
      sheets: await Promise.all(registry.map(async s=>({ ...s,
        sourceName:(await dynFindSource(env,s.sourceCode))?.name || DYN_SOURCES[s.sourceCode] || s.sourceCode, lastRun:await dynReadRun(env,s.id) }))) });
  }
  if (request.method === "POST" && path === "/admin/api/sheets") {
    if (registry.length >= DYN_MAX_SHEETS) return json({ok:false,error:"Maximum 60 sheets"},400);
    const body = await request.json();
    const sourceCode = clean(body.sourceCode);
    const source = await dynFindSource(env, sourceCode);
    if (!source) return json({ok:false,error:"Unknown source"},400);
    const name = clean(body.name).slice(0,100);
    if (!name) return json({ok:false,error:"Sheet name required"},400);
    const urlValue = dynUrl(body.url);
    if (registry.some(s => {
      try { return dynUrl(s.url) === urlValue; }
      catch { return s.url === urlValue; }
    })) return json({ok:false,error:"هذا الرابط / التبويب مضاف بالفعل. أضف رابطًا مختلفًا أو gid مختلفًا."},409);
    const item = {id:"sheet_"+crypto.randomUUID().replace(/-/g,"").slice(0,24),
      name,url:urlValue,sourceCode,nameColumn:dynColumn(body.nameColumn),
      phoneColumn:dynColumn(body.phoneColumn),carColumn:clean(body.carColumn)?dynColumn(body.carColumn):"",
      campaignColumn:clean(body.campaignColumn)?dynColumn(body.campaignColumn):"", trackingColumns:trackingColumnMap(body.trackingColumns),
      platformColumn:sourceCode==="meta_lead" && clean(body.platformColumn)?dynColumn(body.platformColumn):"",
      metaPlatformMode:sourceCode==="meta_lead" ? dynMetaPlatformMode(body.metaPlatformMode) : "",
      hasHeader:Boolean(body.hasHeader),
      // Preview and save first. Cron cannot import this link until explicitly enabled.
      identityScheme:"external-lead-id-v2", // only NEW registrations; never replay existing KV identities
      enabled:false,createdAt:nowIso()};
    // Before saving ensure the mapping exists, that the published data is TSV.
    const preview = source.crmReady ? await dynImport(env,item,{preview:true,limit:3}) : {ok:false,notice:"Pending CRM integration; no import allowed"};
    registry.push(item); await dynSaveRegistry(env,registry);
    return json({ok:true,item,preview,notice:"تم حفظ رابط مستقل جديد بحالة متوقف. بعد مراجعة المعاينة فعّل الرابط من القائمة لبدء الاستيراد، دون تغيير أي شيت قديم.",existingLinksPreserved:true,importNotStarted:true});
  }
  const match = path.match(/^\/admin\/api\/sheets\/(sheet_[a-f0-9]{24})\/(preview|run|toggle|delete|edit)$/);
  if (!match || request.method!=="POST") return json({ok:false,error:"Not found"},404);
  const [,id,action] = match;
  const index = registry.findIndex(s=>s.id===id);
  if (index<0) return json({ok:false,error:"Unknown sheet"},404);
  const item=registry[index];
  if (action==="edit") {
    const body=await request.json().catch(()=>null);
    if (!body || (!body.trackingColumns && !["carColumn","campaignColumn","platformColumn","metaPlatformMode"].some(key=>typeof body[key]==="string")))
      return json({ok:false,error:"At least one column mapping is required"},400);
    const candidate={...item};
    if(body.trackingColumns)candidate.trackingColumns=trackingColumnMap(body.trackingColumns);
    if (typeof body.carColumn==="string") candidate.carColumn=clean(body.carColumn)?dynColumn(body.carColumn):"";
    if (typeof body.campaignColumn==="string") candidate.campaignColumn=clean(body.campaignColumn)?dynColumn(body.campaignColumn):"";
    if (item.sourceCode==="meta_lead" && typeof body.platformColumn==="string")
      candidate.platformColumn=clean(body.platformColumn)?dynColumn(body.platformColumn):"";
    if (item.sourceCode==="meta_lead" && typeof body.metaPlatformMode==="string")
      candidate.metaPlatformMode=dynMetaPlatformMode(body.metaPlatformMode);
    await dynFetch(env,candidate); // Validate before saving, never touch seen ledgers.
    registry[index]=candidate;
    await dynSaveRegistry(env,registry);
    return json({ok:true,id,carColumn:candidate.carColumn||"auto",
      campaignColumn:candidate.campaignColumn||"auto", trackingColumns:candidate.trackingColumns||{},
      ...(item.sourceCode==="meta_lead"?{platformColumn:candidate.platformColumn||"auto",metaPlatformMode:candidate.metaPlatformMode||"auto"}:{}),
      kvSeenUntouched:true});
  }
  if (action==="preview") { const source=await dynFindSource(env,item.sourceCode); if(!source?.crmReady) return json({ok:false,error:"CRM source not configured yet"},409); return json(await dynImport(env,item,{preview:true,limit:5})); }
  if (action==="run") {
    if (!item.enabled) return json({ok:false,error:"Sheet disabled"},409);
    const result=await dynImport(env,item,{limit:5});
    return json(result,result.ok?200:502);
  }
  if (action==="toggle") {
    if (!item.enabled) await dynAssertReady(env,item);
    item.enabled=!item.enabled; await dynSaveRegistry(env,registry);
    return json({ok:true,id,enabled:item.enabled});
  }
  // Removing a registry entry never deletes its old ledger or CRM contacts.
  // If the same URL is later registered with a NEW ID, that new ID has its own
  // empty ledger; server-side CRM deduplication must guard old customer records.
  registry.splice(index,1); await dynSaveRegistry(env,registry);
  return json({ok:true,id,deletedFromRegistry:true,crmUntouched:true,
    notice:"حُذف الربط فقط. إعادة إضافة نفس الرابط لاحقًا ستنشئ سجل استيراد جديدًا؛ التكرار يتعامل معه CRM."});
}
async function dynScheduled(env) {
  if (!parseBoolean(env?.DYNAMIC_SCHEDULED_ENABLED,false)) return {disabled:true};
  const registry=await dynRegistry(env);
  const out=[];
  for (const item of registry) {
    if (!item.enabled) continue;
    try {out.push({id:item.id,...await dynImport(env,item,{limit:DYN_BATCH_LIMIT})});}
    catch(e){out.push({id:item.id,ok:false,error:errorText(e)});}
  }
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/admin" || url.pathname === "/admin/" || url.pathname.startsWith("/admin/api/")) {
      try { return await dynAdmin(request,env,url); } catch(e) { return json({ok:false,error:errorText(e)},500); }
    }
    if (request.method === "OPTIONS") {
      return json({ ok: true });
    }
    if (request.method === "GET" && ["/", "/health"].includes(url.pathname)) {
      return json(publicHealth(env));
    }

    const authorization = authorizeRequest(request, env);
    if (!authorization.ok) {
      return json({ ok: false, error: authorization.error }, authorization.status);
    }
    try {
      if (url.pathname === "/env-check" && request.method === "GET") {
        return json(await environmentCheck(env));
      }
      if (url.pathname === "/admin/snapchat/restart" && request.method === "POST") {
        return restartSnapchat(env, request);
      }
      if (url.pathname === "/debug/state" && request.method === "GET") {
        return json(await debugState(env));
      }
      const previewMatch = url.pathname.match(/^\/preview\/(snapchat|meta|tiktok)$/);
      if (previewMatch && request.method === "GET") {
        const options = await optionsFromRequest(request, url);
        return json(await previewSource(env, previewMatch[1], options));
      }
      const testMatch = url.pathname.match(/^\/test\/(snapchat|meta|tiktok)$/);
      if (testMatch && ["GET", "POST"].includes(request.method)) {
        const result = await createTestLead(env, testMatch[1]);
        return json(result, result.status);
      }
      const liveMatch = url.pathname.match(/^\/live\/(all|snapchat|meta|tiktok)$/);
      if (liveMatch && ["GET", "POST"].includes(request.method)) {
        const options = await optionsFromRequest(request, url);
        if (liveMatch[1] === "all") {
          const result = await importLiveAll(env, options);
          return json(result, result.ok ? 200 : result.partialSuccess ? 207 : 502);
        }
        const result = await importLiveSource(env, liveMatch[1], options);
        return json(result, result.ok ? 200 : 502);
      }
      const importMatch = url.pathname.match(/^\/(?:import|run)\/(snapchat|meta|tiktok)$/);
      if (importMatch && ["GET", "POST"].includes(request.method)) {
        const sourceKey = importMatch[1];
        if (!sourceEnabled(env, sourceKey)) {
          return json(disabledSource(env, sourceKey));
        }
        const options = await optionsFromRequest(request, url);
        const result = await importBatch(env, sourceKey, options);
        return json({ ...result, mode: "manual_import_no_cursor_change" },
          result.ok ? 200 : 502);
      }
      if (url.pathname.startsWith("/baseline")) {
        return json({ ok: false,
          error: "Baseline removed: CRM handles duplicate protection" }, 410);
      }
      // Old /shared aliases intentionally do not exist in 3-sheet V6. Using
      // them would hide a wrong source or import customers from the wrong TSV.
      if (/^\/(?:live|preview|import|run)\/shared$/.test(url.pathname)) {
        return json({ ok: false, error: "Shared sheet removed in V5. " +
          "Use /snapchat, /meta, or /tiktok separately." }, 410);
      }
      return json({ ok: false, error: "Not found", path: url.pathname }, 404);
    } catch (error) {
      console.error("MZJ three-TSV import error", errorText(error));
      return json({ ok: false, error: errorText(error), version: VERSION }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    // Keep the V11+ registry independent of the older V6 importer.
    // A disabled legacy flag must never be reported as a disabled dynamic cron.
    const dynamicEnabled = parseBoolean(env?.DYNAMIC_SCHEDULED_ENABLED, false);
    const legacyEnabled = parseBoolean(env?.SCHEDULED_V6_IMPORT_ENABLED, false);
    const cron = clean(event?.cron) || "unknown";

    ctx.waitUntil((async () => {
      console.log("MZJ cron started", JSON.stringify({
        cron, dynamicEnabled, legacyEnabled, at: nowIso()
      }));

      if (dynamicEnabled) {
        if (parseBoolean(env?.MZJ_DISCOVERY_ENABLED,false)) {
          try {
            const discovery = await discoverNewSheets(env);
            console.log("MZJ sheet discovery completed", JSON.stringify(discovery));
          } catch(error) {console.error("MZJ sheet discovery failed",errorText(error));}
        }
        try {
          const results = await dynScheduled(env);
          const summary = {
            cron,
            sheetsChecked: results.length,
            ok: results.every((item) => item.ok !== false),
            sheets: results.map((item) => ({
              id: item.id,
              name: item.name || "",
              ok: item.ok !== false,
              totalRows: item.totalRows ?? null,
              added: item.added ?? 0,
              updated: item.updated ?? 0,
              accepted: item.accepted ?? 0,
              alreadySeen: item.alreadySeen ?? 0,
              invalid: item.invalid ?? 0,
              failed: item.failed ?? 0,
              processed: item.processed ?? 0,
              error: item.error || item.errors?.[0]?.reason || ""
            }))
          };
          if (summary.ok) console.log("MZJ dynamic scheduled import completed", JSON.stringify(summary));
          else console.error("MZJ dynamic scheduled import has failures", JSON.stringify(summary));
        } catch (error) {
          console.error("MZJ dynamic scheduled import error", errorText(error));
        }
      } else {
        console.log("MZJ dynamic scheduled import disabled (DYNAMIC_SCHEDULED_ENABLED=false)");
      }

      if (legacyEnabled) {
        try {
          const result = await importLiveAll(env);
          const summary = {
            ok: result.ok,
            partialSuccess: result.partialSuccess,
            sources: Object.fromEntries(SOURCE_KEYS.map((key) => [key, {
              ok: result.sources[key]?.ok,
              enabled: result.sources[key]?.enabled,
              processedRows: result.sources[key]?.processedRows,
              failed: result.sources[key]?.failed
            }]))
          };
          if (result.ok) console.log("MZJ legacy V6 scheduled import completed", JSON.stringify(summary));
          else console.error("MZJ legacy V6 scheduled import has failures", JSON.stringify(summary));
        } catch (error) {
          console.error("MZJ legacy V6 scheduled import error", errorText(error));
        }
      } else {
        console.log("MZJ legacy V6 scheduled import disabled (expected when using dynamic sheets)");
      }
    })());
  },
};
  