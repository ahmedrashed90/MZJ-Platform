import { getSql } from "../_db.js";
import { createNotification, notificationDedupe } from "../_notifications.js";

/** إشعارات CRM للمكالمات الواردة: للمندوب والكول سنتر المسؤولين عن العميل. قراءة فقط لبيانات العميل. */
const FRESH_MS = 30 * 60_000;

export async function notifyPbxCall(call: any, leadId: string, kind: "created" | "claimed" | "existing") {
  // سجل قديم وصل متأخر (الإيميل أو إعادة إرسال) ما يعملش إشعار.
  if (Date.now() - new Date(call.started_at).getTime() > FRESH_MS) return;
  const [lead] = await getSql()<any[]>`
    select l.id::text,l.customer_name,l.phone,l.phone_normalized,l.assigned_to::text,l.call_center_assigned_to::text,
      l.branch_code,l.department_code,l.responsible_name_snapshot,u.full_name as answered_by
    from crm.leads l left join core.users u on u.id=${call.direction === "in" ? call.user_id || null : null}::uuid
    where l.id=${leadId}::uuid and l.is_deleted=false
  `;
  if (!lead) return;
  const missed = call.direction === "missed";
  const phone = String(lead.phone || lead.phone_normalized || call.customer_phone);
  const name = String(lead.customer_name || "").trim();
  const who = name && name !== "عميل" ? name : phone;
  const title = kind === "existing"
    ? (missed ? `مكالمة فائتة من ${who}` : `مكالمة واردة من ${who}`)
    : (missed ? "عميل جديد: مكالمة فائتة، محتاج اتصال" : "دخل عميل جديد من مكالمة");
  const body = [
    `الجوال: ${phone}`,
    missed ? "محدش رد على المكالمة" : `رد عليها: ${lead.answered_by || "تحويلة غير مربوطة"}`,
    lead.responsible_name_snapshot ? `المندوب: ${lead.responsible_name_snapshot}` : "",
  ].filter(Boolean).join("\n");
  await createNotification({
    systemCode: "crm",
    eventType: kind === "existing" ? "pbx_call_received" : "lead_created",
    title,
    body,
    entityType: "lead",
    entityId: lead.id,
    actionUrl: `/crm?lead=${encodeURIComponent(lead.id)}`,
    severity: missed ? "warning" : "info",
    actorName: "السنترال",
    audienceUserIds: [lead.assigned_to, lead.call_center_assigned_to],
    branchCodes: [lead.branch_code],
    departmentCodes: [lead.department_code],
    dedupeKey: notificationDedupe(kind === "claimed" ? "pbx-claim" : "pbx-call", call.call_key),
  });
}
