import type { getSql } from "./_db.js";
import type { SessionUser } from "./_auth.js";
import { defaultWorkPublishTime, workBulkPublishKey, WORK_BULKPUBLISH_PLATFORM_ALIASES, type WorkBulkPublishKey } from "../shared/marketing-workflow.js";
import { normalizeMarketingPublishFormat } from "../shared/marketing-publishing.js";

type Sql = ReturnType<typeof getSql>;

/** queued: the post is sent to BulkPublish ahead of time and BulkPublish publishes it at the approved hour.
 *  at_time: the platform holds the post and sends it to BulkPublish when the approved hour arrives (BulkPublish publishes within minutes). */
export type BulkPublishMode = "queued" | "at_time";
/** Two kinds only, everywhere in the system: «video» (reel / video / Spotlight) and «image» (photo post / story). */
export type BulkPublishTimes = { video: string; image: string };
export type BulkPublishPlatformSettings = { mode: BulkPublishMode; times: BulkPublishTimes };
/** Platforms the system publishes to directly (Meta / YouTube APIs): only their hours are configurable, they always publish at the hour. */
export type DirectPublishKey = "instagram" | "facebook" | "youtube";
export const DIRECT_PUBLISH_KEYS: DirectPublishKey[] = ["instagram", "facebook", "youtube"];
export type PublishSettingKey = WorkBulkPublishKey | DirectPublishKey;
export type BulkPublishSettings = Record<PublishSettingKey, BulkPublishPlatformSettings>;

export const BULKPUBLISH_SETTING_KEYS = Object.keys(WORK_BULKPUBLISH_PLATFORM_ALIASES) as WorkBulkPublishKey[];
export const ALL_SETTING_KEYS: PublishSettingKey[] = [...BULKPUBLISH_SETTING_KEYS, ...DIRECT_PUBLISH_KEYS];

export function directPublishKey(platformCode: unknown): DirectPublishKey | null {
  const text = String(platformCode ?? "").trim().toLowerCase();
  if (text.includes("insta")) return "instagram";
  if (text.includes("face") || text === "fb") return "facebook";
  if (text.includes("you")) return "youtube";
  return null;
}

// Approved hours (Asia/Riyadh) per platform and kind. «video» = reel/video/Spotlight, «image» = photo post / story.
const DEFAULT_TIMES: Record<PublishSettingKey, BulkPublishTimes> = {
  instagram: { video: "19:00", image: "12:00" },
  facebook: { video: "17:00", image: "12:30" },
  youtube: { video: "18:00", image: "18:00" },
  tiktok: { video: "20:00", image: "11:30" },
  snapchat: { video: "19:30", image: "17:45" },
  linkedin: { video: "10:00", image: "10:00" },
  google_my_business: { video: "10:00", image: "10:00" },
  x: { video: "12:00", image: "12:00" },
};
// Settings saved before the two-kind naming stored «story» and «post»: the image hour comes from the one that platform used for images.
const LEGACY_IMAGE_SLOT: Record<WorkBulkPublishKey, "story" | "post"> = { tiktok: "story", snapchat: "story", linkedin: "post", google_my_business: "post", x: "post" };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function defaultBulkPublishSettings(): BulkPublishSettings {
  const out = {} as BulkPublishSettings;
  for (const key of ALL_SETTING_KEYS) out[key] = { mode: DIRECT_PUBLISH_KEYS.includes(key as DirectPublishKey) ? "at_time" : "queued", times: { ...DEFAULT_TIMES[key] } };
  return out;
}

export function normalizeBulkPublishSettings(value: unknown, strict = false): BulkPublishSettings {
  const source = value && typeof value === "object" ? (value as Record<string, any>) : {};
  const out = defaultBulkPublishSettings();
  for (const key of ALL_SETTING_KEYS) {
    const direct = DIRECT_PUBLISH_KEYS.includes(key as DirectPublishKey);
    const entry = source[key] && typeof source[key] === "object" ? source[key] : {};
    if (direct) { /* direct platforms always publish at the hour: no mode to choose */ }
    else if (entry.mode === "queued" || entry.mode === "at_time") out[key].mode = entry.mode;
    else if (strict && entry.mode !== undefined) throw new Error("طريقة الجدولة غير صالحة");
    const times = entry.times && typeof entry.times === "object" ? entry.times : {};
    for (const slot of ["video", "image"] as const) {
      const raw = typeof times[slot] === "string" ? times[slot].trim() : "";
      if (TIME.test(raw)) out[key].times[slot] = raw;
      else if (strict && raw) throw new Error("وقت النشر الافتراضي يجب أن يكون بصيغة ساعة ودقيقة");
    }
    const legacySlot = direct ? null : LEGACY_IMAGE_SLOT[key as WorkBulkPublishKey];
    const legacy = legacySlot && typeof times[legacySlot] === "string" ? times[legacySlot].trim() : "";
    if (!(typeof times.image === "string" && TIME.test(times.image.trim())) && TIME.test(legacy)) out[key].times.image = legacy;
  }
  return out;
}

/** A missing table (SQL not run yet) means "defaults": publishing must never depend on this table existing. */
export async function getBulkPublishSettings(sql: Sql): Promise<BulkPublishSettings> {
  try {
    const rows = await sql<any[]>`select platform,settings from marketing.bulkpublish_settings`;
    const merged: Record<string, unknown> = {};
    for (const row of rows) merged[String(row.platform)] = row.settings;
    return normalizeBulkPublishSettings(merged);
  } catch {
    return defaultBulkPublishSettings();
  }
}

async function ensureSettingsTable(sql: Sql) {
  await sql`create table if not exists marketing.bulkpublish_settings (
    platform text primary key,
    settings jsonb not null default '{}'::jsonb,
    updated_by uuid references core.users(id) on delete set null,
    updated_at timestamptz not null default now()
  )`;
}

export async function saveBulkPublishSettings(sql: Sql, user: SessionUser, value: unknown) {
  const settings = normalizeBulkPublishSettings(value, true);
  await ensureSettingsTable(sql);
  for (const key of ALL_SETTING_KEYS) {
    await sql`insert into marketing.bulkpublish_settings(platform,settings,updated_by,updated_at)
      values(${key},${sql.json(JSON.parse(JSON.stringify(settings[key])))},${user.id}::uuid,now())
      on conflict(platform) do update set settings=excluded.settings,updated_by=excluded.updated_by,updated_at=now()`;
  }
  const moved = await syncWaitingPublishTimes(sql, settings);
  return { ok: true, settings, message: moved ? `تم حفظ إعدادات الجدولة وتحديث ساعة ${moved} منشور بانتظار النشر` : "تم حفظ إعدادات الجدولة" };
}

export function bulkPublishSettingFor(settings: BulkPublishSettings, platformCode: unknown): BulkPublishPlatformSettings | null {
  const key = workBulkPublishKey(platformCode);
  return key ? settings[key] : null;
}

/** Platform codes (all aliases) whose posts are held until the approved hour. */
export function bulkPublishAtTimeCodes(settings: BulkPublishSettings): string[] {
  return BULKPUBLISH_SETTING_KEYS.filter(key => settings[key].mode === "at_time").flatMap(key => [...WORK_BULKPUBLISH_PLATFORM_ALIASES[key]] as string[]);
}

/** Settings entry (mode + hours) of a platform: BulkPublish platforms and the directly published ones. */
export function publishSettingFor(settings: BulkPublishSettings, platformCode: unknown): BulkPublishPlatformSettings | null {
  const key = workBulkPublishKey(platformCode) ?? directPublishKey(platformCode);
  return key ? settings[key] : null;
}

/** Default hour for a new post of a platform that has configurable hours; other platforms keep the approved code defaults. */
export function defaultPublishTimeFor(settings: BulkPublishSettings, platformCode: string | null | undefined, formatName: string | null | undefined): string {
  const entry = publishSettingFor(settings, platformCode);
  if (!entry) return defaultWorkPublishTime(platformCode, formatName);
  const name = String(formatName || "");
  if (/spotlight|سبوت\s*لايت/i.test(name)) return entry.times.video;
  const format = normalizeMarketingPublishFormat(name);
  if (format === "story" || format === "photo_post" || format === "carousel" || format === "post") return entry.times.image;
  return entry.times.video;
}

/** The hour in the settings is the single source of truth: every post still waiting to be published (workflow posts only)
 *  takes the current hour for its platform and kind. Posts already sent to a provider or published are never touched. */
export async function syncWaitingPublishTimes(sql: Sql, settings: BulkPublishSettings): Promise<number> {
  const rows = await sql<any[]>`select s.id::text,coalesce(s.publish_options->>'publishTime','') as publish_time,lower(p.code) as code,pt.name
    from marketing.publish_schedule s join marketing.platforms p on p.id=s.platform_id join marketing.platform_post_types pt on pt.id=s.post_type_id
    where s.status='waiting' and s.publish_options->>'workflowLineId' is not null`;
  let moved = 0;
  for (const row of rows) {
    const time = defaultPublishTimeFor(settings, row.code, row.name);
    if (!publishSettingFor(settings, row.code) || time === row.publish_time) continue;
    await sql`update marketing.publish_schedule set publish_options=coalesce(publish_options,'{}'::jsonb) || ${sql.json({ publishTime: time })}::jsonb,updated_at=now() where id=${row.id}::uuid and status='waiting'`;
    moved++;
  }
  return moved;
}

/** Automatic activation of complete posts (final file + caption + hashtags). One extra row of the same settings table:
 *  it is never merged into the platform settings (those only read the known platform keys). Off until a person turns it on,
 *  and the person who turned it on is the one the automation acts as (permissions are checked against that user). */
const AUTO_ACTIVATION_KEY = "auto_activation";
export type AutoActivationSettings = { enabled: boolean; enabledBy: string | null; enabledAt: string | null };

export async function getAutoActivationSettings(sql: Sql): Promise<AutoActivationSettings> {
  try {
    const [row] = await sql<any[]>`select settings,updated_by::text as updated_by,updated_at from marketing.bulkpublish_settings where platform=${AUTO_ACTIVATION_KEY}`;
    const enabled = row?.settings?.enabled === true && Boolean(row?.updated_by);
    return { enabled, enabledBy: enabled ? String(row.updated_by) : null, enabledAt: enabled && row.updated_at ? new Date(row.updated_at).toISOString() : null };
  } catch {
    return { enabled: false, enabledBy: null, enabledAt: null };
  }
}

export async function saveAutoActivationSettings(sql: Sql, user: SessionUser, enabled: unknown) {
  if (typeof enabled !== "boolean") throw new Error("قيمة التفعيل غير صالحة");
  await ensureSettingsTable(sql);
  await sql`insert into marketing.bulkpublish_settings(platform,settings,updated_by,updated_at)
    values(${AUTO_ACTIVATION_KEY},${sql.json({ enabled })},${user.id}::uuid,now())
    on conflict(platform) do update set settings=excluded.settings,updated_by=excluded.updated_by,updated_at=now()`;
  return { ok: true, autoActivation: await getAutoActivationSettings(sql),
    message: enabled ? "تم تفعيل النشر التلقائي للبوستات المكتملة" : "تم إيقاف التفعيل التلقائي؛ التفعيل يدويًا من تجهيز النشر" };
}
