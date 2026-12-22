import { clean } from "../_crm-utils.js";
import { recordOwnershipEvent } from "../_crm-lifecycle.js";
import { getSql } from "../_db.js";

/**
 * المكالمة اللي ماردش عليها حد بتتوزع فوراً. لو طرف الموظف اللي رد وصل بعدها من السنترال،
 * الليد اللي اتعمل من نفس المكالمة بينتقل له. ليد اتغيرت حالته أو اتحول يدوي ما بيتلمسش.
 */
export async function claimMissedPbxLead(call: any, rep: any) {
  if (!rep) return null;
  const departmentCode = rep.department_code === "cash_sales" ? "cash_sales" : "finance_sales";
  const serviceKey = departmentCode === "cash_sales" ? "cash" : "finance";
  return getSql().begin(async (tx: any) => {
    const [row] = await tx`
      select r.id::text as request_id,r.contact_id::text,r.lead_id::text,r.assigned_to::text as previous_to,r.department_code,r.branch_code,
        l.responsible_name_snapshot as previous_name
      from crm.service_requests r join crm.leads l on l.id=r.lead_id and l.is_deleted=false
      where r.metadata->>'eventKey'=${`pbx:${call.call_key}`} and r.metadata->>'pbxMissed'='true' and r.request_state='open'
        and l.status_label='عميل جديد' and l.assigned_to is not distinct from r.assigned_to
      for update of r,l
    `;
    if (!row) return null;
    const branchCode = clean(rep.branch_code) || row.branch_code;
    await tx`
      update crm.service_requests set assigned_to=${rep.id}::uuid,service_key=${serviceKey},department_code=${departmentCode},branch_code=${branchCode},
        call_center_assigned_to=case when ${serviceKey}='cash' then null else call_center_assigned_to end,
        metadata=metadata-'pbxMissed',updated_at=now()
      where id=${row.request_id}::uuid
    `;
    await tx`
      update crm.leads set assigned_to=${rep.id}::uuid,service_key=${serviceKey},department_code=${departmentCode},branch_code=${branchCode},
        payment_type=${serviceKey === "cash" ? "كاش" : "تمويل"},responsible_name_snapshot=${clean(rep.full_name)},
        call_center_assigned_to=case when ${serviceKey}='cash' then null else call_center_assigned_to end,
        call_center_name_snapshot=case when ${serviceKey}='cash' then null else call_center_name_snapshot end,updated_at=now()
      where id=${row.lead_id}::uuid
    `;
    await tx`
      update crm.conversations set assigned_to=${rep.id}::uuid,service_key=${serviceKey},department_code=${departmentCode},branch_code=${branchCode},
        call_center_assigned_to=case when ${serviceKey}='cash' then null else call_center_assigned_to end,updated_at=now()
      where service_request_id=${row.request_id}::uuid
    `;
    await recordOwnershipEvent({
      contactId: row.contact_id, requestId: row.request_id, leadId: row.lead_id,
      previousAssignedTo: row.previous_to, previousAssignedName: row.previous_name,
      newAssignedTo: String(rep.id), newAssignedName: clean(rep.full_name),
      previousDepartmentCode: row.department_code, newDepartmentCode: departmentCode,
      previousBranchCode: row.branch_code, newBranchCode: branchCode,
      reason: "المندوب اللي رد على المكالمة", metadata: { callKey: call.call_key },
    }, tx);
    return String(row.lead_id);
  });
}
