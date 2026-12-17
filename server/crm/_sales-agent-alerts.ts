/** تنبيهات مدير المبيعات الذكي: حساب بالكود بدون API، وتصل لمدير النظام فقط. */
import { createNotification } from "../_notifications.js";
import { ensureCrmSchema } from "../_crm-schema.js";
import { loadLive, riyadhToday, SYSTEM_SCOPE } from "./_sales-agent-data.js";
import { readSalesAgentSettings } from "./_sales-agent-settings.js";

// جمهور لا يطابق أي مستخدم: مدير النظام يرى كل الإشعارات، ولا يراها أحد غيره.
export const ADMIN_ONLY_AUDIENCE = ["00000000-0000-4000-8000-000000000000"];

export async function runSalesAgentAlerts(now = new Date()) {
  await ensureCrmSchema();
  if (!(await readSalesAgentSettings()).alertsEnabled) return { enabled: false, created: 0 };
  const live = await loadLive(SYSTEM_SCOPE, now);
  const today = riyadhToday(now);
  let created = 0;
  const base = { systemCode: "crm" as const, entityType: "sales_agent", actionUrl: "/crm/sales-agent", audienceUserIds: ADMIN_ONLY_AUDIENCE, actorName: "مدير المبيعات الذكي" };

  for (const day of live.bulkClosures.filter((item) => item.day === today)) {
    const id = await createNotification({
      ...base, eventType: "sales_agent_bulk_closure", severity: "danger",
      title: `إقفال عملاء بالجملة: ${day.actorName}`,
      body: `${day.actorName} حوّل ${day.count} عميل إلى «غير مؤهل» النهارده لحد وقت التنبيه (${today}).`,
      dedupeKey: `sales-agent:bulk:${day.actorId}:${today}`,
    });
    if (id) created += 1;
  }

  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Riyadh", hour: "2-digit", hourCycle: "h23" }).format(now));
  if (hour >= 9) {
    const t = live.totals;
    const id = await createNotification({
      ...base, eventType: "sales_agent_daily_digest", severity: t.unanswered || t.overdue ? "warning" : "info",
      title: "ملخص المبيعات اليومي",
      body: `${t.unanswered} عميل مستني رد · ${t.overdue} متابعة فات ميعادها · ${t.quickClosures7d} إقفال خلال 48 ساعة من التسجيل (آخر 7 أيام) · ${t.open} عميل مفتوح.`,
      dedupeKey: `sales-agent:digest:${today}`,
    });
    if (id) created += 1;
  }
  return { enabled: true, created };
}
