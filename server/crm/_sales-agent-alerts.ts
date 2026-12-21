/** تنبيهات مدير المبيعات الذكي: حساب بالكود بدون API، وتصل لمدير النظام فقط. */
import { createNotification } from "../_notifications.js";
import { ensureCrmSchema } from "../_crm-schema.js";
import { loadLive, riyadhToday, SYSTEM_SCOPE } from "./_sales-agent-data.js";
import { readSalesAgentSettings } from "./_sales-agent-settings.js";

import { ADMIN_ONLY_AUDIENCE } from "./_sales-agent-audience.js";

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
      body: `${t.unanswered} عميل مستني رد · ${t.offHours ? `${t.offHours} بعتوا بره الدوام · ` : ""}${t.overdue} متابعة فات ميعادها · ${t.quickClosures7d} إقفال خلال 48 ساعة من التسجيل (آخر 7 أيام) · ${t.open} عميل مفتوح.`,
      dedupeKey: `sales-agent:digest:${today}`,
    });
    if (id) created += 1;
  }
  // تقرير الأسبوع يكتمل بنهاية الجمعة؛ التنبيه يوم السبت من 9 الصبح.
  if (hour >= 9 && new Date(`${today}T00:00:00Z`).getUTCDay() === 6) {
    const id = await createNotification({
      ...base, eventType: "sales_agent_weekly_report", severity: "info",
      actionUrl: "/crm/sales-agent?tab=weekly",
      title: "تقرير المناديب الأسبوعي جاهز",
      body: "أرقام كل مندوب عن الأسبوع اللي فات، ومقارنته بالأسبوع اللي قبله، والنقاط اللي تتكلم معاه فيها.",
      dedupeKey: `sales-agent:weekly:${today}`,
    });
    if (id) created += 1;
  }
  // التقرير اليومي بيتجهز بعد نهاية الدوام (9 مساءً)؛ التنبيه مرة واحدة في اليوم ولمدير النظام فقط.
  // الأرقام الكاملة بتتحسب لحظة فتح التقرير، والتنبيه بيلخص اللي ظاهر من اللوحة الحية.
  if (hour >= 21) {
    const t = live.totals;
    const id = await createNotification({
      ...base, eventType: "sales_agent_daily_report", severity: t.unanswered || t.overdue ? "warning" : "info",
      actionUrl: `/crm/sales-agent?tab=daily&day=${today}`,
      title: "التقرير اليومي للمناديب والمديرين جاهز",
      body: `${t.salesToday} سيارات اتباعت النهارده · ${t.closuresToday} عميل اتقفل · ${t.unanswered} عميل لسه مستني رد · ${t.overdue} متابعة فات ميعادها. افتح التقرير تشوف ملاحظات كل مندوب وكل فرع.`,
      dedupeKey: `sales-agent:daily:${today}`,
    });
    if (id) created += 1;
  }
  return { enabled: true, created };
}
