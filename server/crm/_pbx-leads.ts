import { clean } from "../_crm-utils.js";
import { classifyConversationService, ensureContactIdentity } from "../_crm-lifecycle.js";
import { getSql, withDatabaseAdvisoryLock } from "../_db.js";
import { claimMissedPbxLead } from "./_pbx-lead-claim.js";
import { notifyPbxCall } from "./_pbx-notify.js";
import { ensurePbxCallsSchema } from "./_sales-agent-calls.js";
import { OTHER_EXTENSION, PBX_LEADS_START } from "../../shared/pbx-cdr.js";

/**
 * كل مكالمة واردة من رقم مش موجود في CRM بتتسجل ليد بمصدر «اتصال الرقم الموحد».
 * رقم موجود: مفيش أي تعديل على العميل، إشعار للمسؤول عنه بس. ومفيش أي رسالة تلقائية للعميل.
 * المكالمة اللي ماردش عليها حد بتتسجل وتتوزع فوراً من غير انتظار.
 */
const SOURCE = "unified_number";
async function findLead(phone: string) {
  const tail = phone.slice(-9);
  const [row] = await getSql()<any[]>`
    select l.id::text from crm.leads l
    where l.is_deleted=false and (
      right(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'\\D','','g'),9)=${tail}
      or l.contact_id in (select c.id from crm.contacts c where right(regexp_replace(coalesce(c.primary_phone_normalized,c.primary_phone,''),'\\D','','g'),9)=${tail})
    )
    order by l.updated_at desc
    limit 1
  `;
  return row ? String(row.id) : "";
}

/** المندوب اللي رد بقسمه وفرعه. الليد بيبقى باسمه حتى لو مالوش قسم مبيعات (وقتها القسم تمويل). */
async function answeringRep(userId: string) {
  const [row] = await getSql()<any[]>`
    select u.id::text,u.full_name,
      coalesce(
        (select d.code from core.user_system_departments x join core.departments d on d.id=x.department_id and d.is_active=true
          where x.user_id=u.id and x.system_code='crm' and d.code in ('finance_sales','cash_sales') order by d.code desc limit 1),
        (select d.code from core.user_departments x join core.departments d on d.id=x.department_id and d.is_active=true
          where x.user_id=u.id and d.code in ('finance_sales','cash_sales') order by d.code desc limit 1)
      ) as department_code,
      coalesce(
        (select b.code from core.user_system_branches x join core.branches b on b.id=x.branch_id and b.is_active=true
          where x.user_id=u.id and x.system_code='crm' order by x.is_primary desc,b.sort_order limit 1),
        (select b.code from core.user_branches x join core.branches b on b.id=x.branch_id and b.is_active=true
          where x.user_id=u.id order by x.is_primary desc,b.sort_order limit 1)
      ) as branch_code
    from core.users u where u.id=${userId}::uuid and u.is_active=true
  `;
  return row || null;
}

/** بيرجع الليد ونوع الإشعار المطلوب للمكالمة. */
async function handleCall(call: any): Promise<{ leadId: string; kind: "created" | "claimed" | "existing" } | null> {
  const phone = String(call.customer_phone);
  return withDatabaseAdvisoryLock(`mzj:crm:lead-import:${phone.slice(-9)}`, async () => {
    const answered = call.direction === "in";
    const rep = answered && call.user_id ? await answeringRep(String(call.user_id)) : null;
    const existingLeadId = await findLead(phone);
    if (existingLeadId) {
      const claimed = await claimMissedPbxLead(call, rep);
      return claimed ? { leadId: claimed, kind: "claimed" as const } : { leadId: existingLeadId, kind: "existing" as const };
    }
    const sql = getSql();
    const serviceKey = rep?.department_code === "cash_sales" ? "cash" : "finance";
    const eventKey = `pbx:${call.call_key}`;
    const externalId = `lead-import:${SOURCE}:${phone}`;
    const { contact } = await ensureContactIdentity({ channelCode: SOURCE, externalId, participantId: phone, phone, displayName: "", aliases: [phone], metadata: { sourceCode: SOURCE, importOnly: true } });
    let [conversation] = await sql<any[]>`select id::text from crm.conversations where legacy_id=${externalId} limit 1`;
    if (!conversation) {
      [conversation] = await sql<any[]>`
        insert into crm.conversations(legacy_id,contact_id,channel_code,customer_name,participant_id,status,unread_count,service_key,department_code,provider,classification_state,metadata)
        values (${externalId},${contact.id}::uuid,${SOURCE},'عميل',${phone},'open',0,${serviceKey},${serviceKey === "cash" ? "cash_sales" : "finance_sales"},'pbx','new',${sql.json({ sourceCode: SOURCE, importOnly: true })})
        returning id::text
      `;
    }
    const result: any = await classifyConversationService({
      conversationId: conversation.id,
      serviceKey,
      sourceCode: SOURCE,
      classificationMethod: "lead_import",
      eventKey,
      eventOccurredAt: new Date(call.started_at).toISOString(),
      skipAutomaticTemplate: true,
      financeImportRouting: true,
      // رد عليها حد مش مربوط: من غير مندوب، علشان العميل ما يروحش لحد ما كلمهوش.
      assignPrimary: !(answered && !call.user_id),
      ...(rep ? { assignmentOverride: { assignedTo: String(rep.id), assignedName: clean(rep.full_name), branchCode: clean(rep.branch_code) } } : {}),
    });
    if (!result?.leadId) return null;
    if (result.reused) return { leadId: String(result.leadId), kind: "existing" as const };
    // علامة علشان لو وصل بعدين طرف الموظف اللي رد، الليد ينتقل له.
    if (!answered) await sql`update crm.service_requests set metadata=metadata||'{"pbxMissed":true}'::jsonb where id=${result.request.id}::uuid`;
    return { leadId: String(result.leadId), kind: "created" as const };
  });
}

export async function createLeadsForPbxCalls(limit = 10) {
  await ensurePbxCallsSchema();
  const sql = getSql();
  const calls = await sql<any[]>`
    select id::text,call_key,extension,user_id::text,direction,started_at,customer_phone from crm.pbx_calls
    where lead_checked_at is null and direction in ('in','missed') and started_at>=${PBX_LEADS_START}::timestamptz
    order by (direction='in') desc,(extension=${OTHER_EXTENSION}),started_at
    limit ${limit}
  `;
  let created = 0;
  for (const call of calls) {
    try {
      const outcome = await handleCall(call);
      if (outcome?.kind === "created") created++;
      await sql`update crm.pbx_calls set lead_checked_at=now() where id=${call.id}::uuid`;
      // فشل الإشعار ما يعيدش تسجيل المكالمة.
      if (outcome) await notifyPbxCall(call, outcome.leadId, outcome.kind)
        .catch((error) => console.error("PBX notification failed", { call: call.id, error: error instanceof Error ? error.message : error }));
    } catch (error) {
      // تفضل من غير علامة وتتعاد في الدقيقة الجاية.
      console.error("PBX lead creation failed", { call: call.id, error: error instanceof Error ? error.message : error });
    }
  }
  return { checked: calls.length, created };
}
