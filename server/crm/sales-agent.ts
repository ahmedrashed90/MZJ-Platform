import type { VercelRequest, VercelResponse } from "@vercel/node";
import { audit, clean, parseBody, requireCrmUser, userScope } from "../_crm-utils.js";
import { hasPermission } from "../_access-control.js";
import { isSystemAdministrator } from "../_notifications.js";
import { loadLive, loadManagers, loadReps, loadSales, periodFrom } from "./_sales-agent-data.js";
import { readSalesAgentSettings, saveSalesAgentSettings } from "./_sales-agent-settings.js";

const TAB_PERMISSIONS: Record<string, string> = {
  live: "crm.sales_agent.view",
  reps: "crm.sales_agent.reps",
  managers: "crm.sales_agent.managers",
  sales: "crm.sales_agent.sales",
};

export default async function handler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  const user = await requireCrmUser(request, response);
  if (!user) return;
  if (!hasPermission(user, "crm.sales_agent.view")) return response.status(403).json({ ok: false, error: "لا توجد صلاحية لفتح مدير المبيعات الذكي" });
  const admin = isSystemAdministrator(user);

  if (request.method === "GET") {
    const tab = clean(request.query.tab) || "live";
    if (tab === "settings") {
      if (!admin) return response.status(403).json({ ok: false, error: "إعدادات مدير المبيعات الذكي لمدير النظام فقط" });
      return response.status(200).json({ ok: true, settings: await readSalesAgentSettings() });
    }
    const permission = TAB_PERMISSIONS[tab];
    if (!permission) return response.status(400).json({ ok: false, error: "تبويب غير صحيح" });
    if (!hasPermission(user, permission)) return response.status(403).json({ ok: false, error: "لا توجد صلاحية لهذا التبويب" });
    const { from, to } = periodFrom(request.query);
    const data = tab === "reps" ? await loadReps(user, from, to)
      : tab === "managers" ? await loadManagers(user, from, to)
      : tab === "sales" ? await loadSales(user, from, to)
      : await loadLive(userScope(user));
    return response.status(200).json({ ok: true, ...data });
  }

  // الكتابة الوحيدة المسموح بها هنا: مفاتيح تشغيل الوكيل نفسه، ولمدير النظام فقط.
  if (request.method === "PUT") {
    if (!admin) return response.status(403).json({ ok: false, error: "إعدادات مدير المبيعات الذكي لمدير النظام فقط" });
    const body = parseBody(request);
    const patch: { apiEnabled?: boolean; alertsEnabled?: boolean } = {};
    if (typeof body.apiEnabled === "boolean") patch.apiEnabled = body.apiEnabled;
    if (typeof body.alertsEnabled === "boolean") patch.alertsEnabled = body.alertsEnabled;
    if (!Object.keys(patch).length) return response.status(400).json({ ok: false, error: "لا يوجد إعداد صحيح للحفظ" });
    const settings = await saveSalesAgentSettings(user.id, patch);
    await audit(user, "sales_agent_settings_saved", "sales_agent_settings", "default", patch);
    return response.status(200).json({ ok: true, settings });
  }

  return response.status(405).json({ ok: false, error: "Method not allowed" });
}
