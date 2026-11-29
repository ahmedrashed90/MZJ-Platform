import { SERVICE_TRANSFER_BLOCKED_MESSAGE } from "../../shared/crm-service-transfer.js";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { audit, clean, departmentCodeFromKey, departmentKey, isCrmManager, parseBody, requireCrmUser } from "../_crm-utils.js";
import { getSql } from "../_db.js";
import { syncLeadConversationContext, departmentTransferBlocked } from "../_crm-lifecycle.js";

export default async function handler(request: VercelRequest, response: VercelResponse) {
  if (request.method !== "POST") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const user = await requireCrmUser(request, response);
  if (!user) return;
  if (!isCrmManager(user)) return response.status(403).json({ ok: false, error: "نقل العملاء متاح للإدارة فقط" });
  const body = parseBody(request);
  const leadIds = Array.isArray(body.leadIds) ? body.leadIds.map(clean).filter(Boolean) : [];
  const newAgentId = clean(body.newAgentId);
  if (!leadIds.length || !newAgentId) return response.status(400).json({ ok: false, error: "حدد العملاء والمندوب الجديد" });
  const sql = getSql();
  const [agent] = await sql<any[]>`
    select u.id::text,u.full_name,min(d.code) as department_code,min(b.code) as branch_code
    from core.users u
    left join core.user_departments ud on ud.user_id=u.id
    left join core.departments d on d.id=ud.department_id
    left join core.user_branches ub on ub.user_id=u.id
    left join core.branches b on b.id=ub.branch_id
    where u.id=${newAgentId}::uuid and u.is_active=true
    group by u.id
  `;
  if (!agent) return response.status(404).json({ ok: false, error: "المندوب الجديد غير موجود" });
  const targetKey = departmentKey(agent.department_code);
  const targetDepartment = departmentCodeFromKey(targetKey);
  const outcome = await sql.begin(async (tx) => {
    const before = await tx<any[]>`select id::text,contact_id::text,status_label,department_code,branch_code,assigned_to::text from crm.leads where id=any(${leadIds}::uuid[]) and is_deleted=false order by id for update`;
    const blockedLeadIds: string[] = [];
    for (const old of before) {
      if (await departmentTransferBlocked(tx, old, targetDepartment, true)) blockedLeadIds.push(old.id);
    }
    // Do not move part of a batch when any requested department change is blocked.
    if (blockedLeadIds.length) return { blockedLeadIds, count: 0 };
    const rows = await tx<any[]>`
      update crm.leads set assigned_to=${newAgentId}::uuid,department_code=${targetDepartment},service_key=${targetKey},branch_code=${agent.branch_code||null},updated_by=${user.id}::uuid,updated_at=now()
      where id=any(${leadIds}::uuid[]) and is_deleted=false returning id::text
    `;
    for (const old of before) {
      await syncLeadConversationContext(tx, old.id);
      await tx`
        insert into crm.lead_events(lead_id,event_type,old_status,new_status,old_department,new_department,old_branch,new_branch,actor_id,actor_name,note,details)
        values (${old.id}::uuid,'bulk_transfer',${old.status_label},${old.status_label},${old.department_code},${targetDepartment},${old.branch_code||null},${agent.branch_code||null},${user.id}::uuid,${user.fullName},'نقل العملاء من صفحة قاعدة البيانات',${tx.json({ newAgentId, newAgentName: agent.full_name })})
      `;
    }
    return { blockedLeadIds, count: rows.length };
  });
  if (outcome.blockedLeadIds.length) return response.status(409).json({ ok: false, error: SERVICE_TRANSFER_BLOCKED_MESSAGE, blockedLeadIds: outcome.blockedLeadIds });
  await audit(user, "leads_transferred", "lead", null, { leadIds, newAgentId, department: targetDepartment, branch: agent.branch_code });
  return response.status(200).json({ ok: true, count: outcome.count, agent });
}
