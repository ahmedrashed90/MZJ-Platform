import type { VercelRequest, VercelResponse } from "@vercel/node";
import { calculateLeadCompletion, clean, departmentKey, requireCrmUser, sourceLabel, userScope, crmLeadScopeSql, currentCrmLeadBranchSql } from "../_crm-utils.js";
import { getSql } from "../_db.js";
import { saleChannelDepartmentSql } from "../_crm-sales-channel.js";
import { crmVisibleCustomerCohortSql, crmRegisteredCustomerCohortSql } from "../_crm-customer-cohort.js";
import { getCustomerFieldDefinitions } from "../_crm-customer-fields.js";

const CRM_DASHBOARD_VISIBLE_LIMIT = 5000;

function validDate(value: unknown) {
  const text = clean(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  if (request.method !== "GET") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const user = await requireCrmUser(request, response);
  if (!user) return;
  const sql = getSql();
  const scope = userScope(user);
  const leadScope = crmLeadScopeSql(sql, scope);
  const liveBranch = currentCrmLeadBranchSql(sql);
  const department = departmentKey(request.query.department || "cash");
  const q = clean(request.query.q);
  const branch = clean(request.query.branch);
  const agent = clean(request.query.agent);
  const status = clean(request.query.status);
  const requestedFrom = clean(request.query.from);
  const requestedTo = clean(request.query.to);
  const from = validDate(requestedFrom);
  const to = validDate(requestedTo);
  if ((requestedFrom && !from) || (requestedTo && !to)) return response.status(400).json({ ok: false, error: "صيغة التاريخ غير صحيحة" });
  if (from && to && from > to) return response.status(400).json({ ok: false, error: "تاريخ البداية يجب أن يكون قبل تاريخ النهاية" });
  // All historic customer statuses are visible by default. An explicit
  // includeClosed=0 remains available only to legacy callers that need it.
  const includeClosed = !["0", "false", "no"].includes(clean(request.query.includeClosed).toLowerCase());
  const dateBasis = clean(request.query.dateBasis);
  const registrationOnly = dateBasis === "registered" || dateBasis === "platform_dashboard";
  // The platform dashboard counts a period buyer under the sale's department and
  // representative; its customer lists must place the customer there too.
  const platformDashboard = dateBasis === "platform_dashboard";
  // Dated sale drill-down deliberately includes existing customers who registered
  // in earlier months; it must not inherit the registration-month cohort.
  const salesInRange = clean(request.query.salesInRange) === "1";

  const customerFields = await getCustomerFieldDefinitions();

  const configuredStatuses = await sql<any[]>`
    select id, department_code, label, value, sort_order, is_active, show_on_dashboard
    from crm.dashboard_statuses
    where department_code = ${department} and is_active = true
    order by sort_order
  `;
  const statuses = configuredStatuses.filter((item) => item.show_on_dashboard !== false);
  const showSoldStatus = (department === "cash" || department === "finance")
    && statuses.some((item) => String(item.value || item.label || "").trim() === "تم البيع");

  const rows = await sql<any[]>`
    select
      l.id::text, l.legacy_id, l.customer_name, l.phone, l.phone_normalized, l.source_code, l.source_name,
      l.platform_code, l.service_key, coalesce(buyer.department_code,l.department_code) as department_code, l.branch_code, l.status_code, l.status_label,
      l.payment_type, l.car_name, l.car_category, l.location, l.age, l.salary, l.obligation, l.salary_bank,
      l.car_model, l.car_type, l.color, l.finance_type, l.follow_up_at, l.campaign_name, l.campaign_date,
      l.notes, l.status_note, l.extra_data, l.completion_percent, l.credit_limit, l.credit_qualified,
      l.dashboard_unread, l.has_unread_message, l.has_unread_messages, l.message_unread, l.is_unread,
      l.last_message_direction, l.last_incoming_message_at, l.dashboard_message_read_at,
      l.created_at, l.updated_at, l.registered_at, coalesce(period_sale.sale_at,l.sold_at) as sold_at,
      src.name as catalog_source_name,
      coalesce(buyer.assigned_to,l.assigned_to)::text as assigned_to, sales.full_name as assigned_name,
      l.call_center_assigned_to::text, cc.full_name as call_center_name,
      c.id::text as conversation_id, c.legacy_id as conversation_legacy_id,
      case when c.status='open' and c.closed_at is null and coalesce(c.classification_state,'')<>'closed' then 'open' else 'closed' end as conversation_status,
      c.channel_code, c.preview_text,
      greatest(coalesce(l.unread_count,0),coalesce(c.unread_count,0))::int as unread_count,
      greatest(l.last_message_at,c.last_message_at) as last_message_at
    from crm.leads l
    left join core.sources src on src.code = l.source_code
    left join lateral (
      select ${saleChannelDepartmentSql(sql, sql`coalesce(st.department_code,l.department_code)`, sql`l.payment_type`)} as department_code, st.assigned_to
      from crm.sales_transactions st
      where ${platformDashboard}::boolean and st.lead_id=l.id and coalesce(st.is_cancelled,false)=false
        and (st.sale_at at time zone 'Asia/Riyadh')::date between ${from || null}::date and ${to || null}::date
        and (not ${scope.branchManager}::boolean or coalesce(nullif(st.branch_code,''),nullif(l.branch_code,''),'')=any(${scope.branchCodes}::text[]))
      order by st.sale_at desc
      limit 1
    ) buyer on true
    left join core.users sales on sales.id = coalesce(buyer.assigned_to,l.assigned_to)
    left join core.users cc on cc.id = l.call_center_assigned_to
    left join lateral (
      select c.* from crm.conversations c
      where c.lead_id = l.id
      order by c.last_message_at desc nulls last, c.updated_at desc
      limit 1
    ) c on true
    left join lateral (
      select max(st.sale_at) as sale_at
      from crm.sales_transactions st
      where st.lead_id=l.id
        and coalesce(st.is_cancelled,false)=false
    ) period_sale on true
    where l.is_deleted = false
      and ${leadScope}
      and (
        (${department} = 'cash' and coalesce(buyer.department_code,l.department_code) in ('cash_sales','wholesale','wholesale_sales')) or
        (${department} = 'finance' and coalesce(buyer.department_code,l.department_code) in ('finance_sales','call_center')) or
        (${department} = 'service' and coalesce(buyer.department_code,l.department_code) = 'customer_service')
      )
      and (
        ${includeClosed || showSoldStatus || registrationOnly || salesInRange}::boolean
        or not (
          (l.department_code in ('cash_sales','wholesale','wholesale_sales','finance_sales','call_center') and l.status_label='تم البيع')
          or (l.department_code='customer_service' and l.status_label in ('تم الانتهاء','تم الإنتهاء'))
        )
      )
      and (
        ${salesInRange}::boolean
        -- Dashboard drill-downs list the same customers as the dashboard totals.
        or (${registrationOnly}::boolean and (
          ${crmRegisteredCustomerCohortSql(sql, from || null, to || null)}
          -- Earlier customers who bought in the period belong to it as well.
          or exists (
            select 1 from crm.sales_transactions st
            where st.lead_id=l.id and coalesce(st.is_cancelled,false)=false
              and (${from || null}::date is null or (st.sale_at at time zone 'Asia/Riyadh')::date >= ${from || null}::date)
              and (${to || null}::date is null or (st.sale_at at time zone 'Asia/Riyadh')::date <= ${to || null}::date)
          )
        ))
        -- The CRM working board keeps older open customers visible.
        or (not ${registrationOnly}::boolean and ${crmVisibleCustomerCohortSql(sql, from || null, to || null)})
      )
      and (not ${salesInRange}::boolean or exists (
        select 1 from crm.sales_transactions range_sale
        where range_sale.lead_id=l.id and coalesce(range_sale.is_cancelled,false)=false
          and (range_sale.sale_at at time zone 'Asia/Riyadh')::date
            between ${from || null}::date and ${to || null}::date
      ))
      and (${branch || null}::text is null or ${liveBranch} = ${branch || null})
      and (${agent || null}::uuid is null or coalesce(buyer.assigned_to,l.assigned_to) = ${agent || null}::uuid)
      and (${status || null}::text is null or l.status_label = ${status || null})
      and (${q || null}::text is null or concat_ws(' ', l.customer_name, l.phone, l.phone_normalized, l.car_name, l.car_category, l.source_name, l.campaign_name) ilike ${q ? `%${q}%` : null})
    order by coalesce(greatest(l.last_message_at,c.last_message_at), l.updated_at, l.created_at) desc
    limit ${CRM_DASHBOARD_VISIBLE_LIMIT}
  `;

  for (const row of rows) {
    row.source_name = row.catalog_source_name || sourceLabel(row.source_code || row.source_name);
    row.completion_percent = calculateLeadCompletion(row, customerFields);
    delete row.catalog_source_name;
  }

  const totals = statuses.map((item) => ({
    ...item,
    count: rows.filter((lead) => String(lead.status_label || "عميل جديد") === String(item.value)).length,
  }));

  return response.status(200).json({ ok: true, department, statuses: totals, leads: rows });
}
