import type { VercelRequest, VercelResponse } from "@vercel/node";
import { clean, isCrmManager, normalizePhone, parseBody, requireCrmUser } from "../_crm-utils.js";
import { getSql } from "../_db.js";
import { ensureMarketingExecutionAlertsSchema, hasExactlyThreeTemplateVariables } from "../_marketing-execution-alerts.js";

export default async function handler(request: VercelRequest, response: VercelResponse) {
  const user = await requireCrmUser(request, response);
  if (!user) return;
  try {
    await ensureMarketingExecutionAlertsSchema();
  } catch (error) {
    console.error("marketing execution alert schema failed", error);
    return response.status(503).json({ ok: false, error: "تعذر تجهيز إعدادات تنبيهات التسويق. إعدادات وكيل صندوق الوارد لم تتأثر." });
  }
  const sql = getSql();

  if (request.method === "GET") {
    const [settingsRows, templates] = await Promise.all([
      sql<any[]>`select * from crm.marketing_execution_alert_settings where id='default'`,
      sql<any[]>`select id::text,name,display_name,content,language_code,status from crm.message_templates where provider='mersal' and is_active=true order by display_name`,
    ]);
    return response.status(200).json({ ok: true, settings: settingsRows[0] || null, templates: templates.filter((row) => hasExactlyThreeTemplateVariables(row.content)) });
  }

  if (request.method !== "PUT") return response.status(405).json({ ok: false, error: "Method not allowed" });
  if (!isCrmManager(user)) return response.status(403).json({ ok: false, error: "لا توجد صلاحية لحفظ إعدادات تنبيهات التسويق" });

  const body = parseBody(request);
  const inquiryTemplateId = clean(body.inquiryTemplateId);
  const reviewTemplateId = clean(body.reviewTemplateId);
  if (inquiryTemplateId && reviewTemplateId && inquiryTemplateId === reviewTemplateId) return response.status(400).json({ ok: false, error: "اختر قالبًا مختلفًا للاستفسار وقيد المراجعة" });
  const minutes = (value: unknown, fallback: number) => Math.max(1, Math.min(10080, Math.floor(Number(value) || fallback)));
  const inquiryFirst = minutes(body.inquiryFirstMinutes, 10);
  const inquirySecond = Math.max(inquiryFirst + 1, minutes(body.inquirySecondMinutes, 20));
  const reviewFirst = minutes(body.reviewFirstMinutes, 30);
  const reviewSecond = Math.max(reviewFirst + 1, minutes(body.reviewSecondMinutes, 60));

  const phoneFields = [
    ["رقم التنبيه الأول للاستفسار", body.inquiryFirstPhone],
    ["رقم التنبيه الثاني للاستفسار", body.inquirySecondPhone],
    ["رقم التنبيه الأول للمراجعة", body.reviewFirstPhone],
    ["رقم التنبيه الثاني للمراجعة", body.reviewSecondPhone],
  ] as const;
  const normalized: string[] = [];
  for (const [label, raw] of phoneFields) {
    const text = clean(raw);
    const phone = text ? normalizePhone(text) : "";
    if (text && !phone) return response.status(400).json({ ok: false, error: `${label} غير صالح` });
    normalized.push(phone);
  }

  const validateTemplate = async (id: string, label: string) => {
    if (!id) return null;
    const [row] = await sql<any[]>`select id::text,content from crm.message_templates where id=${id}::uuid and provider='mersal' and is_active=true limit 1`;
    if (!row || !hasExactlyThreeTemplateVariables(row.content)) throw new Error(`${label} لازم يكون قالب مرسال فعال ويحتوي {{1}} و{{2}} و{{3}} فقط`);
    return row.id;
  };
  let validInquiryTemplate: string | null = null;
  let validReviewTemplate: string | null = null;
  try {
    validInquiryTemplate = await validateTemplate(inquiryTemplateId, "قالب الاستفسار");
    validReviewTemplate = await validateTemplate(reviewTemplateId, "قالب قيد المراجعة");
  } catch (error) {
    return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "القالب غير صالح" });
  }

  const inquiryEnabled = Boolean(body.inquiryEnabled);
  const reviewEnabled = Boolean(body.reviewEnabled);
  if (inquiryEnabled && (!normalized[0] || !validInquiryTemplate)) return response.status(400).json({ ok: false, error: "فعّل تنبيه الاستفسار بعد تحديد الرقم الأول وقالب الاستفسار" });
  if (reviewEnabled && (!normalized[2] || !validReviewTemplate)) return response.status(400).json({ ok: false, error: "فعّل تنبيه قيد المراجعة بعد تحديد الرقم الأول وقالب المراجعة" });

  const [current] = await sql<any[]>`select * from crm.marketing_execution_alert_settings where id='default'`;
  const [row] = await sql<any[]>`
    update crm.marketing_execution_alert_settings set
      inquiry_enabled=${inquiryEnabled},
      inquiry_first_minutes=${inquiryFirst},inquiry_first_phone=${normalized[0] || null},
      inquiry_second_minutes=${inquirySecond},inquiry_second_phone=${normalized[1] || null},
      inquiry_template_id=${validInquiryTemplate}::uuid,
      inquiry_started_at=case when ${inquiryEnabled} and (${!current?.inquiry_enabled} or inquiry_started_at is null) then now() else inquiry_started_at end,
      review_enabled=${reviewEnabled},
      review_first_minutes=${reviewFirst},review_first_phone=${normalized[2] || null},
      review_second_minutes=${reviewSecond},review_second_phone=${normalized[3] || null},
      review_template_id=${validReviewTemplate}::uuid,
      review_started_at=case when ${reviewEnabled} and (${!current?.review_enabled} or review_started_at is null) then now() else review_started_at end,
      updated_by=${user.id}::uuid,updated_at=now()
    where id='default' returning *
  `;
  return response.status(200).json({ ok: true, settings: row });
}
