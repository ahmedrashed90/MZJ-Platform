import type { VercelRequest, VercelResponse } from "@vercel/node";
import { audit, branchForDepartment, calculateLeadCompletion, clean, isCrmManager, normalizePhone, parseBody, requireCrmUser, resolveSourceName } from "../_crm-utils.js";
import { getSql } from "../_db.js";
import { getCustomerFieldDefinitions } from "../_crm-customer-fields.js";
import { attachLeadToContactAndOpenRequest } from "../_crm-lifecycle.js";
import { emitCrmLeadNotification } from "../_notifications.js";

const MANUAL_LEAD_SOURCE_CODE = "branch";

function boundedInt(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Math.floor(Number(value));
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function serviceKeyForDepartment(departmentCode: string) {
  if (departmentCode === "finance_sales") return "finance";
  if (departmentCode === "customer_service") return "service";
  return "cash";
}

function paymentTypeForService(serviceKey: string) {
  if (serviceKey === "finance") return "تمويل";
  if (serviceKey === "service") return "خدمة عملاء";
  return "كاش";
}

// Manual entry is an explicit customer classification, not an assignment rule.
// Only the two sales services may be selected on the Add Customer form.
function selectedSalesServiceKey(value: unknown): "cash" | "finance" | null {
  const key = clean(value);
  return key === "cash" || key === "finance" ? key : null;
}

function salesDepartmentCode(serviceKey: "cash" | "finance") {
  return serviceKey === "finance" ? "finance_sales" : "cash_sales";
}

async function manualLeadOwnerContext(sql: ReturnType<typeof getSql>, userId: string) {
  const [row] = await sql<any[]>`
    select department.code as department_code, branch.code as branch_code
    from core.users u
    left join lateral (
      select d.code
      from core.user_departments ud
      join core.departments d on d.id = ud.department_id and d.is_active = true
      where ud.user_id = u.id
        and d.code in ('cash_sales','finance_sales','customer_service')
      order by ud.is_primary desc, d.name
      limit 1
    ) department on true
    left join lateral (
      select b.code
      from core.user_branches ub
      join core.branches b on b.id = ub.branch_id and b.is_active = true
      where ub.user_id = u.id
      order by ub.is_primary desc, b.sort_order, b.name
      limit 1
    ) branch on true
    where u.id = ${userId}::uuid
  `;
  const departmentCode = clean(row?.department_code);
  if (!departmentCode) return null;
  const serviceKey = serviceKeyForDepartment(departmentCode);
  const branchCode = clean(row?.branch_code) || branchForDepartment(serviceKey);
  if (!branchCode) return null;
  return { branchCode };
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  const user = await requireCrmUser(request, response);
  if (!user) return;
  const sql = getSql();

  if (request.method === "GET") {
    const q = clean(request.query.q);
    const status = clean(request.query.status);
    const page = boundedInt(request.query.page, 1, 1, 100000);
    const pageSize = boundedInt(request.query.pageSize, 100, 10, 200);
    const offset = (page - 1) * pageSize;
    const [countRow] = await sql<{ count: number }[]>`
      select count(*)::int as count
      from crm.manual_lead_requests r
      left join core.users sales on sales.id=r.requested_assigned_to
      left join crm.leads current_lead on current_lead.id=coalesce(r.created_lead_id,r.duplicate_lead_id) and current_lead.is_deleted=false
      left join core.users current_sales on current_sales.id=current_lead.assigned_to
      where r.is_deleted=false
        and (${status || null}::text is null or r.approval_status=${status || null})
        and (${q || null}::text is null or concat_ws(' ',r.customer_name,r.phone,r.source_code,r.car_name,sales.full_name,current_sales.full_name) ilike ${q ? `%${q}%` : null})
        and (${isCrmManager(user)}::boolean or r.requested_by=${user.id}::uuid)
    `;
    const rows = await sql<any[]>`
      select r.*,r.id::text,r.requested_by::text,r.reviewed_by::text,r.duplicate_lead_id::text,r.created_lead_id::text,
        req.full_name as requested_by_name,rev.full_name as reviewed_by_name,sales.full_name as requested_assigned_name,cc.full_name as requested_call_center_name,
        current_lead.assigned_to::text as current_assigned_to,current_sales.full_name as current_assigned_name,
        dup.customer_name as duplicate_customer_name,dup.status_label as duplicate_status,src.name as source_name
      from crm.manual_lead_requests r
      left join core.users req on req.id=r.requested_by
      left join core.users rev on rev.id=r.reviewed_by
      left join core.users sales on sales.id=r.requested_assigned_to
      left join core.users cc on cc.id=r.requested_call_center_to
      left join crm.leads current_lead on current_lead.id=coalesce(r.created_lead_id,r.duplicate_lead_id) and current_lead.is_deleted=false
      left join core.users current_sales on current_sales.id=current_lead.assigned_to
      left join crm.leads dup on dup.id=r.duplicate_lead_id
      left join core.sources src on src.code=r.source_code
      where r.is_deleted=false
        and (${status || null}::text is null or r.approval_status=${status || null})
        and (${q || null}::text is null or concat_ws(' ',r.customer_name,r.phone,r.source_code,r.car_name,sales.full_name,current_sales.full_name) ilike ${q ? `%${q}%` : null})
        and (${isCrmManager(user)}::boolean or r.requested_by=${user.id}::uuid)
      order by r.created_at desc
      limit ${pageSize} offset ${offset}
    `;
    return response.status(200).json({ ok: true, rows, total: Number(countRow?.count || 0), page, pageSize });
  }

  if (request.method === "POST") {
    const body = parseBody(request);
    // Chat customers may have no name or phone yet. A typed phone must still be valid.
    const customerName = clean(body.customerName) || "عميل";
    const phone = clean(body.phone);
    const phoneNormalized = normalizePhone(phone);
    if (phone && !phoneNormalized) return response.status(400).json({ ok: false, error: "اكتب رقم جوال سعودي صحيح" });

    const owner = await manualLeadOwnerContext(sql, user.id);
    if (!owner) {
      return response.status(400).json({ ok: false, error: "يجب ربط المستخدم بقسم مبيعات وفرع أساسي قبل إضافة عميل جديد" });
    }

    const serviceKey = selectedSalesServiceKey(body.serviceKey);
    if (!serviceKey) return response.status(400).json({ ok: false, error: "اختر القسم: مبيعات الكاش أو مبيعات التمويل" });
    const departmentCode = salesDepartmentCode(serviceKey);
    const paymentType = paymentTypeForService(serviceKey);
    const { branchCode } = owner; // Keep the logged-in salesperson's branch and ownership unchanged.
    const [duplicate] = phoneNormalized ? await sql<any[]>`select id::text,customer_name from crm.leads where phone_normalized=${phoneNormalized} and is_deleted=false limit 1` : [];
    const approvalStatus = duplicate ? "pending" : "approved";
    const sourceCode = MANUAL_LEAD_SOURCE_CODE;
    const sourceName = await resolveSourceName(sourceCode);
    const assignedTo = user.id;
    const callCenterTo = null;

    const [requestRow] = await sql<any[]>`
      insert into crm.manual_lead_requests(customer_name,phone,phone_normalized,source_code,payment_type,service_key,department_code,branch_code,car_name,car_category,car_model,color,finance_type,registered_at,location,notes,requested_assigned_to,requested_call_center_to,duplicate_lead_id,approval_status,requested_by)
      values (${customerName},${phone},${phoneNormalized},${sourceCode},${paymentType},${serviceKey},${departmentCode},${branchCode},${clean(body.carName) || null},${clean(body.carCategory) || null},${clean(body.carModel) || null},${clean(body.color) || null},${clean(body.financeType) || null},now(),${clean(body.location) || null},${clean(body.notes) || null},${assignedTo}::uuid,${callCenterTo}::uuid,${duplicate?.id || null}::uuid,${approvalStatus},${user.id}::uuid)
      returning *,id::text
    `;

    let createdLead: any = null;
    if (!duplicate) {
      const customerFields = await getCustomerFieldDefinitions();
      const completionPercent = calculateLeadCompletion({ customerName, phone, sourceCode, statusLabel: "عميل جديد", serviceKey, location: clean(body.location), carName: clean(body.carName), carCategory: clean(body.carCategory), carModel: clean(body.carModel), color: clean(body.color), financeType: clean(body.financeType) }, customerFields);
      [createdLead] = await sql<any[]>`
        insert into crm.leads(customer_name,phone,phone_normalized,source_code,source_name,service_key,department_code,branch_code,status_label,payment_type,car_name,car_category,car_model,color,finance_type,location,notes,assigned_to,call_center_assigned_to,created_by,updated_by,registered_at,completion_percent)
        values (${customerName},${phone || null},${phoneNormalized || null},${sourceCode},${sourceName},${serviceKey},${departmentCode},${branchCode},'عميل جديد',${paymentType},${clean(body.carName) || null},${clean(body.carCategory) || null},${clean(body.carModel) || null},${clean(body.color) || null},${clean(body.financeType) || null},${clean(body.location) || null},${clean(body.notes) || null},${assignedTo}::uuid,${callCenterTo}::uuid,${user.id}::uuid,${user.id}::uuid,now(),${completionPercent}) returning *,id::text,assigned_to::text,call_center_assigned_to::text
      `;
      await sql`update crm.manual_lead_requests set created_lead_id=${createdLead.id}::uuid,reviewed_by=${user.id}::uuid,reviewed_at=now(),updated_at=now() where id=${requestRow.id}::uuid`;
      await attachLeadToContactAndOpenRequest({ leadId: createdLead.id, actor: user, classificationMethod: "manual" });
      await sql`insert into crm.lead_events(lead_id,event_type,new_status,new_department,new_branch,actor_id,actor_name,note) values (${createdLead.id}::uuid,'manual_lead_created','عميل جديد',${departmentCode},${branchCode},${user.id}::uuid,${user.fullName},'إضافة عميل يدوي')`;
    }
    await audit(user, "manual_lead_requested", "manual_lead_request", requestRow.id, requestRow);
    if (createdLead) {
      createdLead.customer_name = customerName;
      createdLead.assigned_to = assignedTo;
      createdLead.call_center_assigned_to = callCenterTo;
      createdLead.branch_code = branchCode;
      createdLead.department_code = departmentCode;
      await emitCrmLeadNotification(user, "created", createdLead).catch((error) => console.error("CRM manual lead notification failed", error));
    }
    return response.status(201).json({ ok: true, row: requestRow, duplicate: duplicate || null, approvalStatus });
  }

  if (request.method === "PATCH") {
    const body = parseBody(request);
    const id = clean(body.id);
    const action = clean(body.action);
    const [row] = await sql<any[]>`select *,id::text,duplicate_lead_id::text,created_lead_id::text,requested_by::text,requested_assigned_to::text,requested_call_center_to::text from crm.manual_lead_requests where id=${id}::uuid and is_deleted=false`;
    if (!row) return response.status(404).json({ ok: false, error: "الطلب غير موجود" });

    if (action === "edit") {
      // An approved request is an audit record, not a second editor for the canonical lead.
      if (row.approval_status === "approved" && row.created_lead_id) {
        return response.status(409).json({ ok: false, error: "الطلب معتمد بالفعل. لتعديل العميل استخدم قاعدة البيانات بصلاحيات التعديل، دون تغيير اسمه تلقائيًا من طلب التسجيل" });
      }
      if (!isCrmManager(user) && row.requested_by !== user.id) return response.status(403).json({ ok: false, error: "غير مسموح بتعديل هذا العميل" });
      const customerName = clean(body.customerName) || "عميل";
      const phone = clean(body.phone);
      const phoneNormalized = normalizePhone(phone);
      if (phone && !phoneNormalized) return response.status(400).json({ ok: false, error: "اكتب رقم جوال سعودي صحيح" });

      // Previously registered customer-service requests remain editable without silently changing their section.
      const serviceKey = clean(row.service_key) === "service" && clean(body.serviceKey) === "service"
        ? "service"
        : selectedSalesServiceKey(body.serviceKey);
      if (!serviceKey) return response.status(400).json({ ok: false, error: "اختر القسم: مبيعات الكاش أو مبيعات التمويل" });
      const departmentCode = serviceKey === "service" ? "customer_service" : salesDepartmentCode(serviceKey);
      const branchCode = clean(row.branch_code) || branchForDepartment(clean(row.service_key) || serviceKey);
      const paymentType = paymentTypeForService(serviceKey);
      const assignedTo = clean(row.requested_assigned_to) || clean(row.requested_by);
      const callCenterTo = null;
      const sourceCode = MANUAL_LEAD_SOURCE_CODE;
      const sourceName = await resolveSourceName(sourceCode);
      const [duplicate] = phoneNormalized ? await sql<any[]>`
        select id::text,customer_name from crm.leads
        where phone_normalized=${phoneNormalized} and is_deleted=false and id<>coalesce(${row.created_lead_id || null}::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
        limit 1
      ` : [];
      if (row.created_lead_id && duplicate) return response.status(409).json({ ok: false, error: "رقم الجوال مرتبط بعميل آخر، لا يمكن دمج العميل من شاشة التعديل" });

      // Load old lead data before updating to track field-level changes
      const [oldLead] = row.created_lead_id ? await sql<any[]>`select * from crm.leads where id=${row.created_lead_id}::uuid` : [null];

      await sql.begin(async (tx) => {
        await tx`
          update crm.manual_lead_requests set customer_name=${customerName},phone=${phone},phone_normalized=${phoneNormalized},source_code=${sourceCode},service_key=${serviceKey},department_code=${departmentCode},payment_type=${paymentType},requested_call_center_to=null,car_name=${clean(body.carName) || null},car_category=${clean(body.carCategory) || null},car_model=${clean(body.carModel) || null},color=${clean(body.color) || null},finance_type=${clean(body.financeType) || null},location=${clean(body.location) || null},notes=${clean(body.notes) || null},duplicate_lead_id=${duplicate?.id || null}::uuid,approval_status=${duplicate ? "pending" : "approved"},updated_at=now()
          where id=${id}::uuid
        `;
        if (row.created_lead_id) {
          const customerFields = await getCustomerFieldDefinitions();
          const completionPercent = calculateLeadCompletion({ customerName, phone, sourceCode, statusLabel: "عميل جديد", serviceKey, location: clean(body.location), carName: clean(body.carName), carCategory: clean(body.carCategory), carModel: clean(body.carModel), color: clean(body.color), financeType: clean(body.financeType) }, customerFields);
          await tx`
            update crm.leads set customer_name=${customerName},phone=${phone || null},phone_normalized=${phoneNormalized || null},source_code=${sourceCode},source_name=${sourceName},service_key=${serviceKey},department_code=${departmentCode},payment_type=${paymentType},car_name=${clean(body.carName) || null},car_category=${clean(body.carCategory) || null},car_model=${clean(body.carModel) || null},color=${clean(body.color) || null},finance_type=${clean(body.financeType) || null},location=${clean(body.location) || null},notes=${clean(body.notes) || null},call_center_assigned_to=null,call_center_name_snapshot=null,completion_percent=${completionPercent},updated_by=${user.id}::uuid,updated_at=now()
            where id=${row.created_lead_id}::uuid
          `;
        }
      });

      // Track field-level changes on existing lead from manual-leads edit
      if (oldLead && row.created_lead_id) {
        const fieldChanges: Array<{ field: string; label: string; oldValue: string; newValue: string }> = [];
        const tf = (field: string, label: string, o: unknown, n: unknown) => { const ov = clean(o); const nv = clean(n); if (ov !== nv) fieldChanges.push({ field, label, oldValue: ov, newValue: nv }); };
        tf("customer_name", "اسم العميل", oldLead.customer_name, customerName);
        tf("phone", "رقم الجوال", oldLead.phone, phone);
        tf("department_code", "القسم", oldLead.department_code, departmentCode);
        tf("payment_type", "طريقة البيع", oldLead.payment_type, paymentType);
        tf("notes", "ملاحظات", oldLead.notes, clean(body.notes));
        tf("car_name", "نوع السيارة", oldLead.car_name, clean(body.carName));
        tf("car_category", "الفئة", oldLead.car_category, clean(body.carCategory));
        tf("car_model", "الموديل", oldLead.car_model, clean(body.carModel));
        tf("color", "اللون", oldLead.color, clean(body.color));
        tf("location", "المكان", oldLead.location, clean(body.location));
        tf("finance_type", "نوع التمويل", oldLead.finance_type, clean(body.financeType));
        if (fieldChanges.length > 0) {
          await sql`
            insert into crm.lead_events(lead_id,event_type,old_status,new_status,old_department,new_department,old_branch,new_branch,actor_id,actor_name,actor_role,note,details)
            values (${row.created_lead_id}::uuid,'field_change',${oldLead.status_label||null},${oldLead.status_label||null},${oldLead.department_code||null},${oldLead.department_code||null},${oldLead.branch_code||null},${oldLead.branch_code||null},${user.id}::uuid,${user.fullName},${user.roles?.join("، ")||null},${fieldChanges.map((c: any) => `${c.label}: ${c.oldValue || "—"} ← ${c.newValue || "—"}`).join(" | ")},${sql.json({ changes: fieldChanges, source: "manual_lead_edit" })})
          `.catch((e: any) => console.error("manual-lead field_change event failed", e));
        }
      }

      let newlyCreatedLead: any = null;
      if (!row.created_lead_id && !duplicate) {
        const customerFields = await getCustomerFieldDefinitions();
        const completionPercent = calculateLeadCompletion({ customerName, phone, sourceCode, statusLabel: "عميل جديد", serviceKey, location: clean(body.location), carName: clean(body.carName), carCategory: clean(body.carCategory), carModel: clean(body.carModel), color: clean(body.color), financeType: clean(body.financeType) }, customerFields);
        [newlyCreatedLead] = await sql<any[]>`
          insert into crm.leads(customer_name,phone,phone_normalized,source_code,source_name,service_key,department_code,branch_code,status_label,payment_type,car_name,car_category,car_model,color,finance_type,location,notes,assigned_to,call_center_assigned_to,created_by,updated_by,registered_at,completion_percent)
          values (${customerName},${phone || null},${phoneNormalized || null},${sourceCode},${sourceName},${serviceKey},${departmentCode},${branchCode || null},'عميل جديد',${paymentType},${clean(body.carName) || null},${clean(body.carCategory) || null},${clean(body.carModel) || null},${clean(body.color) || null},${clean(body.financeType) || null},${clean(body.location) || null},${clean(body.notes) || null},${assignedTo}::uuid,${callCenterTo}::uuid,${user.id}::uuid,${user.id}::uuid,coalesce(${row.registered_at}::timestamptz,now()),${completionPercent}) returning *,id::text,assigned_to::text,call_center_assigned_to::text
        `;
        await sql`update crm.manual_lead_requests set approval_status='approved',created_lead_id=${newlyCreatedLead.id}::uuid,reviewed_by=${user.id}::uuid,reviewed_at=now(),updated_at=now() where id=${id}::uuid`;
        await attachLeadToContactAndOpenRequest({ leadId: newlyCreatedLead.id, actor: user, classificationMethod: "manual_edit" });
      }
      const after = { customerName, phone, sourceCode, serviceKey, departmentCode, branchCode, paymentType, assignedTo };
      await audit(user, "manual_lead_edited", "manual_lead_request", id, after, row);
      if (newlyCreatedLead) {
        newlyCreatedLead.customer_name = customerName;
        newlyCreatedLead.assigned_to = assignedTo;
        newlyCreatedLead.call_center_assigned_to = callCenterTo;
        newlyCreatedLead.branch_code = branchCode;
        newlyCreatedLead.department_code = departmentCode;
        await emitCrmLeadNotification(user, "created", newlyCreatedLead).catch((error) => console.error("CRM manual lead notification failed", error));
      }
      return response.status(200).json({ ok: true });
    }

    if (!isCrmManager(user)) return response.status(403).json({ ok: false, error: "اعتماد نقل العملاء متاح لمدير المبيعات أو مدير النظام فقط" });
    if (action !== "approve" && action !== "reject") return response.status(400).json({ ok: false, error: "الإجراء غير صحيح" });
    if (row.approval_status !== "pending") return response.status(409).json({ ok: false, error: "تمت مراجعة الطلب من قبل، ولا يمكن اعتماده أو رفضه مرة أخرى" });

    if (action === "reject") {
      const rejected = await sql.begin(async (tx) => {
        const [pending] = await tx<any[]>`select id::text from crm.manual_lead_requests where id=${id}::uuid and is_deleted=false and approval_status='pending' for update`;
        if (!pending) return false;
        await tx`update crm.manual_lead_requests set approval_status='rejected',approval_note=${clean(body.note) || null},reviewed_by=${user.id}::uuid,reviewed_at=now(),updated_at=now() where id=${id}::uuid`;
        return true;
      });
      if (!rejected) return response.status(409).json({ ok: false, error: "الطلب لم يعد بانتظار الموافقة" });
      await audit(user, "manual_duplicate_rejected", "manual_lead_request", id, { note: clean(body.note) });
      return response.status(200).json({ ok: true });
    }

    // Only the current canonical lead with the exact normalized phone may be transferred.
    // The user-supplied target ID is never trusted as an arbitrary destination.
    const targetId = clean(row.duplicate_lead_id);
    const newAgentId = clean(body.assignedTo) || clean(row.requested_assigned_to);
    if (!targetId) return response.status(409).json({ ok: false, error: "لا يوجد عميل أصلي مرتبط بالطلب. يجب مراجعة رقم الجوال قبل الاعتماد" });
    if (!newAgentId) return response.status(400).json({ ok: false, error: "حدد المندوب الجديد أولًا" });

    const outcome = await sql.begin(async (tx) => {
      const [pending] = await tx<any[]>`
        select id::text,duplicate_lead_id::text,phone_normalized
        from crm.manual_lead_requests
        where id=${id}::uuid and is_deleted=false and approval_status='pending'
        for update
      `;
      if (!pending) return { error: "الطلب لم يعد بانتظار الموافقة", status: 409 };
      if (pending.duplicate_lead_id !== targetId) return { error: "تغير العميل المرتبط بالطلب. أعد تحميل الصفحة", status: 409 };

      const [lead] = await tx<any[]>`
        select id::text,customer_name,phone_normalized,assigned_to::text,branch_code,status_label,department_code
        from crm.leads where id=${targetId}::uuid and is_deleted=false for update
      `;
      if (!lead || lead.phone_normalized !== pending.phone_normalized) {
        return { error: "العميل الأصلي غير موجود أو رقم الجوال لا يطابق الطلب. لم يتم تنفيذ النقل", status: 409 };
      }

      const [agent] = await tx<any[]>`
        select u.id::text,u.full_name,b.code as branch_code
        from core.users u
        left join lateral (
          select branch.code
          from core.user_branches ub
          join core.branches branch on branch.id=ub.branch_id and branch.is_active=true
          where ub.user_id=u.id
          order by ub.is_primary desc,branch.sort_order,branch.name
          limit 1
        ) b on true
        where u.id=${newAgentId}::uuid and u.is_active=true
      `;
      if (!agent || !agent.branch_code) {
        return { error: "المندوب الجديد غير نشط أو لا يوجد له فرع معتمد", status: 400 };
      }
      const nextBranch = agent.branch_code === lead.branch_code ? lead.branch_code : agent.branch_code;
      const [updated] = await tx<any[]>`
        update crm.leads set assigned_to=${newAgentId}::uuid,
          branch_code=${nextBranch},updated_by=${user.id}::uuid,updated_at=now()
        where id=${targetId}::uuid and is_deleted=false and phone_normalized=${pending.phone_normalized}
        returning id::text
      `;
      if (!updated) return { error: "فشل تحديث العميل الأصلي، ولم يتم اعتماد الطلب", status: 409 };
      await tx`
        update crm.manual_lead_requests
        set approval_status='approved',approval_note=${clean(body.note) || null},
          reviewed_by=${user.id}::uuid,reviewed_at=now(),created_lead_id=${targetId}::uuid,updated_at=now()
        where id=${id}::uuid
      `;
      await tx`
        insert into crm.lead_events(lead_id,event_type,old_status,new_status,old_department,new_department,old_branch,new_branch,actor_id,actor_name,note,details)
        values (${targetId}::uuid,'manual_duplicate_approved',${lead.status_label},${lead.status_label},
          ${lead.department_code},${lead.department_code},${lead.branch_code},${nextBranch},
          ${user.id}::uuid,${user.fullName},'اعتماد نقل العميل إلى المندوب الجديد مع الحفاظ على بياناته الأصلية',
          ${tx.json({ requestId: id, oldAgentId: lead.assigned_to, newAgentId, newAgentName: agent.full_name, originalCustomerName: lead.customer_name, previousBranch: lead.branch_code, newBranch: nextBranch })})
      `;
      return { leadId: updated.id, oldAgentId: lead.assigned_to, newAgentId, oldBranch: lead.branch_code, newBranch: nextBranch };
    });
    if ("error" in outcome) return response.status(outcome.status).json({ ok: false, error: outcome.error });
    await audit(user, "manual_duplicate_approved", "manual_lead_request", id, outcome);
    return response.status(200).json({ ok: true, leadId: outcome.leadId, transfer: outcome });
  }

  if (request.method === "DELETE") {
    const body = parseBody(request);
    const id = clean(body.id || request.query.id);
    if (!id) return response.status(400).json({ ok: false, error: "رقم السجل مطلوب" });
    const [before] = await sql<any[]>`select *,id::text from crm.manual_lead_requests where id=${id}::uuid and is_deleted=false and (${isCrmManager(user)}::boolean or requested_by=${user.id}::uuid)`;
    if (!before) return response.status(404).json({ ok: false, error: "السجل غير موجود أو لا توجد صلاحية لمسحه" });
    await sql`update crm.manual_lead_requests set is_deleted=true,deleted_by=${user.id}::uuid,deleted_at=now(),updated_at=now() where id=${id}::uuid`;
    await audit(user, "manual_lead_request_deleted", "manual_lead_request", id, { isDeleted: true }, before);
    return response.status(200).json({ ok: true, softDeleted: true });
  }
  return response.status(405).json({ ok: false, error: "Method not allowed" });
}
