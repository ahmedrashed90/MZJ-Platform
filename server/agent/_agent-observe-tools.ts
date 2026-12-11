import { getSql } from "../_db.js";
import type { AgentTool } from "./_agent-tools.js";

/**
 * Observation tools: let the manager follow the system like a person who opens it every day. READ ONLY (SELECT).
 * No tokens or secrets are ever returned: connection rows expose state and dates only, activity rows expose a short safe summary.
 */
const SAFE_KEYS = ["name", "title", "status", "idea_name", "plan_no", "task_no", "platform", "post_type", "scheduled_on", "kind", "message"] as const;
const clip = (value: unknown, n = 90) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const riyadh = (value: unknown) => value ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Riyadh", dateStyle: "short", timeStyle: "short" }).format(value instanceof Date ? value : new Date(String(value))) : null;

export function activitySummary(after: unknown): Record<string, string> {
  const data = after && typeof after === "object" && !Array.isArray(after) ? (after as Record<string, unknown>) : {};
  const out: Record<string, string> = {};
  for (const key of SAFE_KEYS) if (data[key] !== undefined && data[key] !== null && typeof data[key] !== "object") out[key] = clip(data[key]);
  // A post link is useful ("link recorded") but never keep its query string.
  if (typeof data.url === "string" && data.url) out.url = clip(data.url.split("?")[0], 120);
  return out;
}

export const OBSERVE_TOOLS: AgentTool[] = [
  {
    name: "activity_feed",
    mode: "read",
    description: "سجل ما فعله المستخدمون في سيستم التسويق مؤخرًا: من فعل ماذا ومتى (حفظ كابشن، رفع ملف، اعتماد، تسجيل رابط، تغيير إعدادات…). استخدمه لتعرف ما تغيّر منذ آخر مرة، أو ماذا فعل مستخدم معين، أو متى تم أمر ما. قراءة فقط.",
    input_schema: {
      type: "object",
      properties: {
        hours: { type: "integer", minimum: 1, maximum: 168, description: "آخر كم ساعة (الافتراضي 24)" },
        user: { type: "string", description: "جزء من اسم المستخدم" },
        action_contains: { type: "string", description: "جزء من اسم الإجراء مثل publish أو caption أو settings" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    async run(input) {
      const sql = getSql();
      const hours = Math.max(1, Math.min(168, Math.floor(Number(input.hours) || 24)));
      const user = clip(input.user, 40) || null, action = clip(input.action_contains, 40) || null;
      const limit = Math.max(1, Math.min(100, Math.floor(Number(input.limit) || 40)));
      const rows = await sql<{ created_at: unknown; action: string; entity_type: string | null; entity_id: string | null; after_data: unknown; full_name: string | null }[]>`
        select a.created_at, a.action, a.entity_type, a.entity_id, a.after_data, u.full_name
        from audit.activity_log a left join core.users u on u.id=a.user_id
        where a.system_code='marketing' and a.created_at > now() - make_interval(hours => ${hours})
          and (${user}::text is null or u.full_name ilike ${"%" + (user || "") + "%"})
          and (${action}::text is null or a.action ilike ${"%" + (action || "") + "%"})
        order by a.created_at desc limit ${limit}`;
      return { hours, count: rows.length, events: rows.map((r) => ({ at: riyadh(r.created_at), by: r.full_name || "النظام", action: r.action, entity: r.entity_type, ref: clip(r.entity_id, 40), summary: activitySummary(r.after_data) })) };
    },
  },
  {
    name: "connections_status",
    mode: "read",
    description: "حالة ربط المنصات (النشر المباشر وربط المنصات القديم): متصل أم لا، الحساب، آخر خطأ، وتاريخ انتهاء التوكن. لا تُرجع أي توكن. استخدمها عند أي سؤال عن سبب فشل نشر أو اتصال منصة. قراءة فقط.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    async run() {
      const sql = getSql();
      const [direct, legacy] = await Promise.all([
        sql<any[]>`select provider, connected, account_name, last_error, token_expires_at, connected_at from marketing.direct_social_connections order by provider`,
        sql<any[]>`select platform, connected, status, account_name, last_error, last_verified_at, token_expires_at from marketing.platform_connections order by platform`,
      ]);
      return {
        directPublishing: direct.map((r) => ({ provider: r.provider, connected: r.connected, account: clip(r.account_name), lastError: clip(r.last_error, 160) || null, tokenExpiresAt: riyadh(r.token_expires_at), connectedAt: riyadh(r.connected_at) })),
        platformSettings: legacy.map((r) => ({ platform: r.platform, connected: r.connected, status: r.status, account: clip(r.account_name), lastError: clip(r.last_error, 160) || null, lastVerifiedAt: riyadh(r.last_verified_at), tokenExpiresAt: riyadh(r.token_expires_at) })),
        note: "نشر يوتيوب من الأجندة يستخدم ربط النشر المباشر.",
      };
    },
  },
];
