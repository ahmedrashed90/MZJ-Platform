import type { VercelRequest, VercelResponse } from "@vercel/node";
import { clean, requireCrmUser, sourceLabel, userScope } from "../_crm-utils.js";
import { getSql } from "../_db.js";
import { crmRegisteredCustomerCohortSql } from "../_crm-customer-cohort.js";
import { buildReportCustomerRows, isQualifiedCustomer } from "../_crm-report-customers.js";
import { ensureErpNextSalesOrderSchema } from "../_erpnext-integration-schema.js";

const DEFAULT_SUMMARY_CARDS = ["marketing", "total", "notContacted", "waste", "qualified", "potential", "sold", "sales"];

function norm(value: unknown) {
  return String(value ?? "").trim().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").toLowerCase();
}

function departmentLabel(code: string) {
  if (code === "finance_sales" || code === "call_center") return "مبيعات التمويل";
  if (code === "customer_service") return "خدمة العملاء";
  if (code === "wholesale" || code === "wholesale_sales") return "قسم الجملة";
  return "مبيعات الكاش";
}

function reportBranchLabel(departmentCode: unknown, branchCode: unknown, branchName: unknown) {
  const department = String(departmentCode || "").trim().toLowerCase();
  const code = String(branchCode || "").trim().toLowerCase();
  const name = String(branchName || "").trim();
  if (["wholesale", "wholesale_sales"].includes(department) || ["wholesale", "wholesale_sales", "jumla", "jomla", "aljumla"].includes(code) || code.includes("wholesale")) return "فرع الجملة";
  if (name.startsWith("فرع ")) return name;
  if (code === "qadisiyah") return "فرع القادسية";
  if (code === "hall") return "فرع الصالة";
  if (code === "multaqa") return "فرع الملتقى";
  if (code === "online") return "فرع الاونلاين";
  if (code === "website") return "الموقع الإلكتروني";
  if (name) return `فرع ${name}`;
  return code ? `فرع ${code}` : "بدون فرع";
}

const CASH_BRANCH_ROLLUP_CODES = new Set(["qadisiyah", "hall", "multaqa"]);

function departmentBranchDepartmentCode(departmentCode: unknown, branchCode: unknown) {
  const department = String(departmentCode || "").trim().toLowerCase();
  const branch = String(branchCode || "").trim().toLowerCase();
  if (CASH_BRANCH_ROLLUP_CODES.has(branch) && ["cash_sales", "finance_sales", "call_center"].includes(department)) return "cash_sales";
  return department;
}

function percent(num: number, den: number) {
  return den > 0 ? Math.round((num / den) * 10000) / 100 : 0;
}

function setOf(value: unknown, fallback: string[] = []) {
  const values = Array.isArray(value) ? value : fallback;
  return new Set(values.map(norm).filter(Boolean));
}

function boundedInt(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Math.floor(Number(value));
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function cleanList(value: unknown) {
  const values = Array.isArray(value) ? value : [value];
  return [...new Set(values.flatMap((item) => String(item ?? "").split(",")).map((item) => clean(item)).filter(Boolean))];
}

function canonicalReportSourceCode(value: unknown) {
  const code = clean(value);
  if (["manual", "manual_entry", "manual-entry"].includes(code.toLowerCase())) return "branch";
  return code;
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  if (request.method !== "GET") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const user = await requireCrmUser(request, response);
  if (!user) return;
  await ensureErpNextSalesOrderSchema();
  const sql = getSql();
  const scope = userScope(user);
  const leadReportSourceCodeSql = sql`
    case
      when lower(coalesce(l.source_code,'')) in ('manual','manual_entry','manual-entry') then 'branch'
      else l.source_code
    end
  `;
  // Historical ERP transaction rows sometimes stored the order's origin
  // (next_erp/website) instead of the customer's acquisition source. Read the
  // existing CRM source for those legacy snapshots without touching sale dates,
  // quantities or representative/department snapshots. New ERP transactions
  // capture this acquisition source directly at creation time.
  const transactionReportSourceCodeSql = sql`
    case
      when lower(coalesce(st.source_type,'')) in ('erpnext_sales_order','erp_reconciliation')
        and lower(coalesce(st.source_code,'')) in ('next_erp','website')
        and nullif(l.source_code,'') is not null
        and lower(l.source_code) not in ('next_erp','website')
      then case when lower(l.source_code) in ('manual','manual_entry','manual-entry') then 'branch' else l.source_code end
      when lower(coalesce(st.source_code,l.source_code,'')) in ('manual','manual_entry','manual-entry') then 'branch'
      else coalesce(st.source_code,l.source_code)
    end
  `;
  const from = clean(request.query.from);
  const to = clean(request.query.to);
  const q = clean(request.query.q);
  const department = clean(request.query.department);
  const branch = clean(request.query.branch);
  const selectedAgentIds = cleanList(request.query.agent);
  const agent = selectedAgentIds.join(",");
  const callCenter = clean(request.query.callCenter);
  const source = canonicalReportSourceCode(request.query.source);
  const detailKind = clean(request.query.detailKind);
  const detailValue = clean(request.query.detailValue);
  const detailQ = clean(request.query.detailQ);
  const detailStatus = clean(request.query.detailStatus);
  const detailPage = boundedInt(request.query.detailPage, 1, 1, 100000);
  const detailPageSize = boundedInt(request.query.detailPageSize, 100, 10, 200);
  const summaryOnly = ["1", "true", "yes"].includes(clean(request.query.summaryOnly).toLowerCase());
  const dashboardPeriod = ["1", "true", "yes"].includes(clean(request.query.dashboardPeriod).toLowerCase());

  /*
   * NEXT ERP sales use the salesperson's primary CRM department/branch as the
   * reporting identity. Wholesale keeps its selected CRM branch, while historic
   * wholesale rows without a branch resolve to the master wholesale branch. This
   * prevents broad "allowed departments" memberships from
   * incorrectly classifying a sales manager as a call-center agent.
   */
  const effectiveLeads = sql`
    select
      l.*,
      actor.user_id as report_assigned_to,
      effective.department_code as report_department_code,
      effective.branch_code as report_branch_code,
      coalesce(sales.full_name,erp.platform_user_name,l.responsible_name_snapshot) as report_assigned_name,
      l.assigned_to as current_assigned_to,
      current_effective.department_code as current_department_code,
      current_effective.branch_code as current_branch_code,
      coalesce(current_sales.full_name,l.responsible_name_snapshot) as current_assigned_name,
      current_branch.name as current_branch_name,
      (coalesce(current_effective.department_code,'')='call_center') as current_assigned_is_call_center,
      cc.full_name as report_call_center_name,
      branch_row.name as report_branch_name,
      src.name as catalog_source_name,
      case when original_source.report_group in ('digital','direct') then original_source.report_group else 'other' end as source_report_group,
      (coalesce(primary_department.code,'')='call_center') as assigned_is_call_center,
      exists(select 1 from integrations.erpnext_sales_orders active_so where active_so.crm_lead_id=l.id and coalesce(active_so.is_cancelled,false)=false) as has_active_erp_order
    from crm.leads l
    left join lateral (
      select so.platform_user_id,so.platform_user_name,so.platform_department_code,so.platform_branch_code
      from integrations.erpnext_sales_orders so
      where so.crm_lead_id=l.id and coalesce(so.is_cancelled,false)=false
      order by so.updated_at desc,so.received_at desc
      limit 1
    ) erp on true
    left join lateral (
      select coalesce(erp.platform_user_id,l.assigned_to) as user_id
    ) actor on true
    left join lateral (
      select d.code,d.name
      from core.user_system_departments usd
      join core.departments d on d.id=usd.department_id and d.system_code='crm' and d.is_active=true
      where usd.user_id=actor.user_id and usd.system_code='crm'
      order by usd.is_primary desc,d.created_at,d.code
      limit 1
    ) primary_department on true
    left join lateral (
      select b.code,b.name
      from core.user_system_branches usb
      join core.branches b on b.id=usb.branch_id and b.is_active=true
      where usb.user_id=actor.user_id and usb.system_code='crm'
      order by usb.is_primary desc,b.sort_order,b.name
      limit 1
    ) primary_branch on true
    left join lateral (
      select b.code,b.name
      from core.branches b
      where b.is_active=true and (
        lower(coalesce(b.code,'')) in ('wholesale','wholesale_sales','jumla','jomla','aljumla')
        or lower(coalesce(b.code,'')) like '%wholesale%'
        or lower(coalesce(b.code,'')) like '%jumla%'
        or coalesce(b.name,'') ilike '%الجملة%'
      )
      order by case when coalesce(b.name,'') ilike '%الجملة%' then 0 else 1 end,b.sort_order,b.name
      limit 1
    ) wholesale_branch on true
    left join lateral (
      select
        case
          when lower(coalesce(l.source_code,'')) in ('next_erp','next erp') and actor.user_id is not null
            then coalesce(primary_department.code,erp.platform_department_code,l.department_code)
          else coalesce(l.department_code,erp.platform_department_code)
        end as department_code,
        case
          when lower(coalesce(l.source_code,'')) in ('next_erp','next erp') and actor.user_id is not null
            then case
              when primary_department.code in ('wholesale','wholesale_sales')
                then coalesce(nullif(l.branch_code,''),nullif(erp.platform_branch_code,''),primary_branch.code,wholesale_branch.code)
              when primary_department.code is not null
                then coalesce(primary_branch.code,nullif(l.branch_code,''),nullif(erp.platform_branch_code,''))
              else coalesce(nullif(erp.platform_branch_code,''),nullif(l.branch_code,''))
            end
          else coalesce(nullif(l.branch_code,''),nullif(erp.platform_branch_code,''))
        end as branch_code
    ) raw_effective on true
    left join core.branches raw_effective_branch on raw_effective_branch.code=raw_effective.branch_code
    left join core.branches raw_current_branch on raw_current_branch.code=l.branch_code
    left join lateral (
      select
        case
          when raw_effective.department_code in ('wholesale','wholesale_sales')
            or lower(coalesce(raw_effective.branch_code,'')) in ('wholesale','wholesale_sales','jumla','jomla','aljumla')
            or lower(coalesce(raw_effective.branch_code,'')) like '%wholesale%'
            or lower(coalesce(raw_effective.branch_code,'')) like '%jumla%'
            or coalesce(raw_effective_branch.name,'') ilike '%الجملة%'
          then 'wholesale'
          else raw_effective.department_code
        end as department_code,
        case
          when raw_effective.department_code in ('wholesale','wholesale_sales')
            or lower(coalesce(raw_effective.branch_code,'')) in ('wholesale','wholesale_sales','jumla','jomla','aljumla')
            or lower(coalesce(raw_effective.branch_code,'')) like '%wholesale%'
            or lower(coalesce(raw_effective.branch_code,'')) like '%jumla%'
            or coalesce(raw_effective_branch.name,'') ilike '%الجملة%'
          then coalesce(raw_effective.branch_code,wholesale_branch.code)
          else raw_effective.branch_code
        end as branch_code
    ) effective on true
    left join lateral (
      select
        case
          when l.department_code in ('wholesale','wholesale_sales')
            or lower(coalesce(l.branch_code,'')) in ('wholesale','wholesale_sales','jumla','jomla','aljumla')
            or lower(coalesce(l.branch_code,'')) like '%wholesale%'
            or lower(coalesce(l.branch_code,'')) like '%jumla%'
            or coalesce(raw_current_branch.name,'') ilike '%الجملة%'
          then 'wholesale'
          else l.department_code
        end as department_code,
        case
          when l.department_code in ('wholesale','wholesale_sales')
            or lower(coalesce(l.branch_code,'')) in ('wholesale','wholesale_sales','jumla','jomla','aljumla')
            or lower(coalesce(l.branch_code,'')) like '%wholesale%'
            or lower(coalesce(l.branch_code,'')) like '%jumla%'
            or coalesce(raw_current_branch.name,'') ilike '%الجملة%'
          then coalesce(nullif(l.branch_code,''),wholesale_branch.code)
          else nullif(l.branch_code,'')
        end as branch_code
    ) current_effective on true
    left join core.users sales on sales.id=actor.user_id
    left join core.users current_sales on current_sales.id=l.assigned_to
    left join core.branches current_branch on current_branch.code=current_effective.branch_code
    left join core.users cc on cc.id=l.call_center_assigned_to
    left join core.branches branch_row on branch_row.code=effective.branch_code
    left join core.sources src on src.code=(${leadReportSourceCodeSql})
    -- Group customers by their actual saved source, matching crm.leads and
    -- the read-only Neon parity query. Display aliases stay independent.
    left join core.sources original_source on original_source.code=l.source_code
  `;

  const scopeSql = sql`
    (
      ${scope.all}::boolean
      or (${scope.includeAssigned}::boolean and ${scope.callCenterOnly}::boolean and l.call_center_assigned_to=${scope.userId}::uuid)
      or (${scope.includeAssigned}::boolean and not ${scope.callCenterOnly}::boolean and (l.current_assigned_to=${scope.userId}::uuid or l.call_center_assigned_to=${scope.userId}::uuid))
      or (l.current_department_code=any(${scope.departmentCodes}::text[])
        and (not ${scope.branchRestricted}::boolean or (
          case when l.current_assigned_to is null then l.current_branch_code
          else coalesce(
            (select b.code from core.user_system_branches usb join core.branches b on b.id=usb.branch_id and b.is_active=true
             where usb.user_id=l.current_assigned_to and usb.system_code='crm'
             order by usb.is_primary desc,b.sort_order,b.name limit 1),
            (select b.code from core.user_branches ub join core.branches b on b.id=ub.branch_id and b.is_active=true
             where ub.user_id=l.current_assigned_to and not exists(
               select 1 from core.user_system_branches usb0 where usb0.user_id=l.current_assigned_to and usb0.system_code='crm'
             ) order by ub.is_primary desc,b.sort_order,b.name limit 1)
          ) end
        )=any(${scope.branchCodes}::text[])))
    )
  `;

  const salesOrderTimestampSql = sql`
    coalesce(
      (so.order_date::timestamp at time zone 'Asia/Riyadh'),
      l.sold_at
    )
  `;
  const salesOrderDateSql = sql`
    (${salesOrderTimestampSql} at time zone 'Asia/Riyadh')::date
  `;
  const manualSaleDateSql = sql`
    (st.sale_at at time zone 'Asia/Riyadh')::date
  `;
  /*
   * crm.sales_transactions remains the canonical sold source. The selected CRM
   * branch is preserved for wholesale sales. Historic rows stored as cash sales
   * on the wholesale branch are normalised to the same wholesale identity so the
   * department/branch report does not split one team into two rows.
   */
  const wholesaleBranchFallbackSql = sql`
    (
      select branch_catalog.code
      from core.branches branch_catalog
      where branch_catalog.is_active=true and (
        lower(coalesce(branch_catalog.code,'')) in ('wholesale','wholesale_sales','jumla','jomla','aljumla')
        or lower(coalesce(branch_catalog.code,'')) like '%wholesale%'
        or lower(coalesce(branch_catalog.code,'')) like '%jumla%'
        or coalesce(branch_catalog.name,'') ilike '%الجملة%'
      )
      order by case when coalesce(branch_catalog.name,'') ilike '%الجملة%' then 0 else 1 end,branch_catalog.sort_order,branch_catalog.name
      limit 1
    )
  `;
  const transactionRawDepartmentCodeSql = sql`
    coalesce(nullif(st.department_code,''),nullif(l.department_code,''))
  `;
  const transactionWholesaleIdentitySql = sql`
    (
      case
        -- A sale transaction owns its attribution. The customer's current department
        -- is only a legacy fallback when the transaction has no department snapshot.
        when nullif(st.department_code,'') is not null
          then nullif(st.department_code,'') in ('wholesale','wholesale_sales')
        else (
          l.department_code in ('wholesale','wholesale_sales')
          or lower(coalesce(nullif(st.branch_code,''),assigned_primary_branch.code,nullif(l.branch_code,''),'')) in ('wholesale','wholesale_sales','jumla','jomla','aljumla')
          or lower(coalesce(nullif(st.branch_code,''),assigned_primary_branch.code,nullif(l.branch_code,''),'')) like '%wholesale%'
          or lower(coalesce(nullif(st.branch_code,''),assigned_primary_branch.code,nullif(l.branch_code,''),'')) like '%jumla%'
          or exists(
            select 1
            from core.branches transaction_branch
            where transaction_branch.code=coalesce(nullif(st.branch_code,''),assigned_primary_branch.code,nullif(l.branch_code,''))
              and coalesce(transaction_branch.name,'') ilike '%الجملة%'
          )
        )
      end
    )
  `;
  const transactionDepartmentCodeSql = sql`
    case
      when ${transactionWholesaleIdentitySql} then 'wholesale'
      else ${transactionRawDepartmentCodeSql}
    end
  `;
  const transactionBranchCodeSql = sql`
    case
      when ${transactionWholesaleIdentitySql}
        then coalesce(nullif(st.branch_code,''),nullif(l.branch_code,''),assigned_primary_branch.code,${wholesaleBranchFallbackSql})
      else coalesce(nullif(st.branch_code,''),assigned_primary_branch.code,nullif(l.branch_code,''))
    end
  `;
  const currentLeadWholesaleIdentitySql = sql`
    (
      l.department_code in ('wholesale','wholesale_sales')
      or lower(coalesce(l.branch_code,'')) in ('wholesale','wholesale_sales','jumla','jomla','aljumla')
      or lower(coalesce(l.branch_code,'')) like '%wholesale%'
      or lower(coalesce(l.branch_code,'')) like '%jumla%'
      or exists(
        select 1
        from core.branches current_lead_branch
        where current_lead_branch.code=l.branch_code
          and coalesce(current_lead_branch.name,'') ilike '%الجملة%'
      )
    )
  `;
  const currentLeadDepartmentCodeSql = sql`
    case when ${currentLeadWholesaleIdentitySql} then 'wholesale' else l.department_code end
  `;
  // Lead queries read the *effective_leads* CTE, which exposes computed
  // current_* fields. Sales queries instead join the physical crm.leads table:
  // it has assigned_to/branch_code, NOT current_assigned_to/current_branch_code.
  // Reuse the same policy with the real columns of each query context so a
  // transferred branch manager never sees their former team's customers.
  const assignedRepBranch = (context: "effective" | "base") => {
    const assignee = context === "effective" ? sql`l.current_assigned_to` : sql`l.assigned_to`;
    const fallbackBranch = context === "effective" ? sql`l.current_branch_code` : sql`l.branch_code`;
    return sql`
      case when ${assignee} is null then nullif(${fallbackBranch},'')
      else coalesce(
        (select b.code from core.user_system_branches usb
          join core.branches b on b.id=usb.branch_id and b.is_active=true
          where usb.user_id=${assignee} and usb.system_code='crm'
          order by usb.is_primary desc,b.sort_order,b.name limit 1),
        (select b.code from core.user_branches ub
          join core.branches b on b.id=ub.branch_id and b.is_active=true
          where ub.user_id=${assignee} and not exists (
            select 1 from core.user_system_branches usb0
            where usb0.user_id=${assignee} and usb0.system_code='crm'
          ) order by ub.is_primary desc,b.sort_order,b.name limit 1)) end
    `;
  };
  const currentLeadBranchCodeSql = assignedRepBranch("effective");
  // Transactions retain their historical department/branch for attribution;
  // access follows the CURRENT assigned representative from crm.leads.
  const transactionCurrentBranchCodeSql = assignedRepBranch("base");

  // Managers' sales are authorized by the sale transaction's own branch,
  // not the customer's or representative's current CRM assignment.
  const transactionAccessBranchSql = scope.branchManager ? transactionBranchCodeSql : transactionCurrentBranchCodeSql;
  const leadDepartmentFilterSql = sql`
    (
      ${department || null}::text is null
      or (${department || null}='cash' and l.report_department_code in ('cash_sales','wholesale','wholesale_sales'))
      or (${department || null}='finance' and l.report_department_code in ('finance_sales','call_center'))
      or (${department || null}='service' and l.report_department_code='customer_service')
      or (${department || null}='call_center' and l.call_center_assigned_to is not null)
      or (${department || null}='wholesale' and l.report_department_code in ('wholesale','wholesale_sales'))
      or (${department || null} in ('cash_sales','finance_sales','customer_service') and l.report_department_code=${department || null})
      or l.service_key=${department || null}
    )
  `;
  const salesFactDepartmentFilterSql = sql`
    (
      ${department || null}::text is null
      or (${department || null}='cash' and coalesce(so.platform_department_code,primary_department.code,l.department_code) in ('cash_sales','wholesale','wholesale_sales'))
      or (${department || null}='finance' and coalesce(so.platform_department_code,primary_department.code,l.department_code) in ('finance_sales','call_center'))
      or (${department || null}='service' and coalesce(so.platform_department_code,primary_department.code,l.department_code)='customer_service')
      or (${department || null}='call_center' and l.call_center_assigned_to is not null)
      or (${department || null}='wholesale' and coalesce(so.platform_department_code,primary_department.code,l.department_code) in ('wholesale','wholesale_sales'))
      or (${department || null} in ('cash_sales','finance_sales','customer_service') and coalesce(so.platform_department_code,primary_department.code,l.department_code)=${department || null})
      or l.service_key=${department || null}
    )
  `;
  const transactionDepartmentFilterSql = sql`
    (
      ${department || null}::text is null
      or (${department || null}='cash' and (${transactionDepartmentCodeSql}) in ('cash_sales','wholesale','wholesale_sales'))
      or (${department || null}='finance' and (${transactionDepartmentCodeSql}) in ('finance_sales','call_center'))
      or (${department || null}='service' and (${transactionDepartmentCodeSql})='customer_service')
      or (${department || null}='call_center' and (${transactionDepartmentCodeSql})='call_center')
      or (${department || null}='wholesale' and (${transactionDepartmentCodeSql}) in ('wholesale','wholesale_sales'))
      or (${department || null} in ('cash_sales','finance_sales','customer_service') and (${transactionDepartmentCodeSql})=${department || null})
    )
  `;

  const currentLeadDepartmentFilterSql = sql`
    (
      ${department || null}::text is null
      or (${department || null}='cash' and l.department_code in ('cash_sales','wholesale','wholesale_sales'))
      or (${department || null}='finance' and l.department_code in ('finance_sales','call_center'))
      or (${department || null}='service' and l.department_code='customer_service')
      or (${department || null}='call_center' and l.call_center_assigned_to is not null)
      or (${department || null}='wholesale' and l.department_code in ('wholesale','wholesale_sales'))
      or (${department || null} in ('cash_sales','finance_sales','customer_service') and l.department_code=${department || null})
    )
  `;

  const filtersSql = sql`
    ${scopeSql}
    and ${crmRegisteredCustomerCohortSql(sql, from || null, to || null)}
    and ((${dashboardPeriod}::boolean and ${currentLeadDepartmentFilterSql})
      or (not ${dashboardPeriod}::boolean and ${leadDepartmentFilterSql}))
    and (${branch || null}::text is null or (case when ${dashboardPeriod}::boolean then ${currentLeadBranchCodeSql} else l.report_branch_code end)=${branch || null})
    and (${selectedAgentIds.length === 0}::boolean or l.current_assigned_to=any(${selectedAgentIds}::uuid[]))
    and (${callCenter || null}::uuid is null or l.call_center_assigned_to=${callCenter || null}::uuid)
    and (${source || null}::text is null or (${leadReportSourceCodeSql})=${source || null})
    and (${q || null}::text is null or concat_ws(' ',l.customer_name,l.phone,l.phone_normalized,l.car_name,l.source_name,l.source_code,l.status_label,l.notes,l.report_assigned_name,l.report_call_center_name,l.report_branch_name) ilike ${q ? `%${q}%` : null})
  `;

  if (detailKind && !["source", "department_branch", "agent", "service"].includes(detailKind)) {
    return response.status(400).json({ ok: false, error: "نوع تقرير العملاء غير صحيح" });
  }

  const leads = await sql<any[]>`
    with effective_leads as (${effectiveLeads})
    select l.id::text,l.customer_name,l.phone,l.phone_normalized,l.source_code,l.source_name,
      (case when ${dashboardPeriod}::boolean then l.department_code else l.report_department_code end) as department_code,
      (case when ${dashboardPeriod}::boolean then ${currentLeadBranchCodeSql} else l.report_branch_code end) as branch_code,
      l.status_label,l.car_name,l.notes,l.status_note,l.sold_quantity,l.sold_at,l.registered_at,l.created_at,l.updated_at,
      l.report_assigned_to::text as assigned_to,l.call_center_assigned_to::text,
      l.assigned_is_call_center,l.has_active_erp_order,l.report_assigned_name as assigned_name,l.report_call_center_name as call_center_name,
      l.report_branch_name as branch_name,l.catalog_source_name,l.source_report_group,
      l.current_assigned_to::text,l.current_assigned_name,l.current_department_code,l.current_branch_code,l.current_branch_name,l.current_assigned_is_call_center
    from effective_leads l
    where l.is_deleted=false
      and ${filtersSql}
    order by coalesce(l.registered_at,l.created_at) desc,l.updated_at desc
  `;

  for (const lead of leads) {
    lead.source_code = canonicalReportSourceCode(lead.source_code);
    lead.source_name = sourceLabel(lead.source_code, lead.catalog_source_name || lead.source_name);
    lead.sold_quantity = norm(lead.status_label) === norm("تم البيع") ? Math.max(1, Number(lead.sold_quantity || 1)) : null;
    delete lead.catalog_source_name;
  }

  /*
   * Canonical sold metric: every report reads only crm.sales_transactions.
   * The transaction snapshot owns the sale date, quantity, representative and
   * department. A missing historic branch snapshot is resolved consistently from
   * the representative's primary CRM branch, then the linked lead branch.
   * ERP orders and lead sold_quantity are never added as parallel fallbacks.
   */
  const salesFacts = await sql<any[]>`
    select
      st.id::text as order_id,
      st.source_reference as sales_order_no,
      st.lead_id::text as lead_id,
      greatest(coalesce(st.quantity,1),1)::int as quantity,
      coalesce(st.total_amount,0)::float as total_amount,
      (${transactionReportSourceCodeSql}) as source_code,
      coalesce(src.name,
        case when (${transactionReportSourceCodeSql})=l.source_code then l.source_name else st.source_name end,
        st.source_name,l.source_name) as source_name,
      case when src.report_group in ('digital','direct') then src.report_group else 'other' end as source_report_group,
      (${transactionDepartmentCodeSql}) as department_code,
      (${transactionBranchCodeSql}) as branch_code,
      st.assigned_to::text as assigned_to,
      coalesce(st.assigned_name,u.full_name,'غير موزع') as assigned_name,
      coalesce(b.name,(${transactionBranchCodeSql}),'بدون فرع') as branch_name,
      l.assigned_to::text as current_assigned_to,
      coalesce(current_sales.full_name,l.responsible_name_snapshot,'غير موزع') as current_assigned_name,
      (${currentLeadDepartmentCodeSql}) as current_department_code,
      (${transactionCurrentBranchCodeSql}) as current_branch_code,
      coalesce(current_branch.name,(${transactionCurrentBranchCodeSql}),'بدون فرع') as current_branch_name,
      false as assigned_is_call_center,
      st.sale_at,
      st.source_reference,
      st.car_name as sale_car_name,
      (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date::text as lead_registered_date
    from crm.sales_transactions st
    left join crm.leads l on l.id=st.lead_id and l.is_deleted=false
    left join lateral (
      select branch_row.code,branch_row.name
      from core.user_system_branches usb
      join core.branches branch_row on branch_row.id=usb.branch_id and branch_row.is_active=true
      where usb.user_id=coalesce(st.assigned_to,l.assigned_to) and usb.system_code='crm'
      order by usb.is_primary desc,branch_row.sort_order,branch_row.name
      limit 1
    ) assigned_primary_branch on true
    left join core.sources src on src.code=(${transactionReportSourceCodeSql})
    left join core.users u on u.id=st.assigned_to
    left join core.branches b on b.code=(${transactionBranchCodeSql})
    left join core.users current_sales on current_sales.id=l.assigned_to
    left join core.branches current_branch on current_branch.code=(${transactionCurrentBranchCodeSql})
    where coalesce(st.is_cancelled,false)=false
      and (${from || null}::date is null or ${manualSaleDateSql} >= ${from || null}::date)
      and (${to || null}::date is null or ${manualSaleDateSql} <= ${to || null}::date)
      and (
        ${scope.all}::boolean
        or (${scope.includeAssigned}::boolean and st.assigned_to=${scope.userId}::uuid)
        or ((${transactionDepartmentCodeSql})=any(${scope.departmentCodes}::text[]) and (not ${scope.branchRestricted}::boolean or (${transactionAccessBranchSql})=any(${scope.branchCodes}::text[])))
      )
      and ${transactionDepartmentFilterSql}
      and (${branch || null}::text is null or (${transactionBranchCodeSql})=${branch || null})
      and (${selectedAgentIds.length === 0}::boolean or st.assigned_to=any(${selectedAgentIds}::uuid[]))
      and (${callCenter || null}::uuid is null or l.call_center_assigned_to=${callCenter || null}::uuid)
      and (${source || null}::text is null or (${transactionReportSourceCodeSql})=${source || null})
      and (${q || null}::text is null or concat_ws(' ',st.source_reference,l.customer_name,l.phone,st.assigned_name,u.full_name,b.name,${transactionBranchCodeSql},${transactionDepartmentCodeSql},st.source_name,l.source_name) ilike ${q ? `%${q}%` : null})
  `;

  // Customers who have a sale dated inside the period, whoever sold it.
  const periodSaleLeads = await sql<{ lead_id: string }[]>`
    select distinct st.lead_id::text as lead_id
    from crm.sales_transactions st
    where coalesce(st.is_cancelled,false)=false and st.lead_id is not null
      and (${from || null}::date is null or ${manualSaleDateSql} >= ${from || null}::date)
      and (${to || null}::date is null or ${manualSaleDateSql} <= ${to || null}::date)
  `;
  const periodSaleLeadIds = new Set(periodSaleLeads.map((row) => String(row.lead_id)));
  const isEarlierCustomerSale = (fact: any) => Boolean(from && fact.lead_registered_date && fact.lead_registered_date < from);

  const [storedQuality] = await sql<any[]>`select * from crm.report_quality_settings where id='default'`;
  const quality = storedQuality || {};
  const qualifiedStatuses = setOf(quality.qualified_statuses, ["مؤهل"]);
  const totalStatuses = setOf(quality.total_statuses);
  const notContactedStatuses = setOf(quality.not_contacted_statuses, ["عميل جديد"]);
  const summaryCards = (Array.isArray(quality.summary_cards) ? quality.summary_cards : DEFAULT_SUMMARY_CARDS).filter((value: unknown) => DEFAULT_SUMMARY_CARDS.concat(["delayed"]).includes(String(value)));

  const makeMetrics = (rows: any[], allFacts: any[] = []) => {
    const rowLeadIds = new Set(rows.map((lead) => String(lead.id || "")).filter(Boolean));
    // Dashboard metrics use the same visible customer cohort as its status cards.
    // Full reports keep every canonical transaction even if its lead no longer exists.
    const facts = allFacts; // Canonical sales are filtered by sale_at and access scope, never by the current lead status/cohort.
    const count = (set: Set<string>) => new Set(
      rows.filter((lead) => set.has(norm(lead.status_label))).map((lead) => String(lead.id || "")).filter(Boolean),
    ).size;
    const factOnlyLeadIds = new Set(facts.map((fact) => String(fact.lead_id || "")).filter((id) => id && !rowLeadIds.has(id)));
    const factOnlySoldCustomers = factOnlyLeadIds.size;
    const statusCountWithFactOnlySales = (set: Set<string>) => count(set) + (set.has(norm("تم البيع")) ? factOnlySoldCustomers : 0);
    const distinctCustomers = rowLeadIds.size + factOnlySoldCustomers;
    const soldCount = facts.reduce(
      (total, fact) => total + Math.max(1, Number(fact.quantity || 1)),
      0,
    );
    // A customer of this period who bought outside it stays a qualified
    // customer of this period; the recorded status is not changed.
    const qualified = new Set(
      rows.filter((lead) => lead.id && isQualifiedCustomer(lead, qualifiedStatuses, periodSaleLeadIds)).map((lead) => String(lead.id)),
    ).size;
    // A dashboard total must represent every visible unique customer, regardless
    // of which statuses the reporting administrator selected for report quality.
    // A period-specific customer count comes strictly from visible crm.leads.
    // Dated sales transactions may add units/revenue, never synthetic customers.
    const total = dashboardPeriod ? rowLeadIds.size : quality.total_mode === "statuses" ? statusCountWithFactOnlySales(totalStatuses) : distinctCustomers;
    return {
      total,
      notContacted: count(notContactedStatuses),
      notQualified: rows.filter((lead) => norm(lead.status_label) === norm("غير مؤهل")).length,
      qualified,
      delayed: rows.filter((lead) => norm(lead.status_label) === norm("مؤجل")).length,
      potential: rows.filter((lead) => norm(lead.status_label) === norm("لم يتم الرد")).length,
      sold: soldCount,
      soldFromEarlier: facts.filter(isEarlierCustomerSale).reduce((sum, fact) => sum + Math.max(1, Number(fact.quantity || 1)), 0),
      salesAmount: facts.reduce((total, fact) => total + Number(fact.total_amount || 0), 0),
      // Marketing quality describes this period's customers only: those in a
      // qualified status or already sold. Older customers' sales are excluded.
      marketingQuality: percent(count(new Set([...qualifiedStatuses, norm("تم البيع")])), total),
      salesQuality: percent(soldCount, total),
    };
  };

  // Include service customers in all-source and all-department totals. Service
  // still has its independent operational widget below; it is not excluded from
  // "إجمالي العملاء" or the source/agent breakdowns.
  const reportRows = leads;
  const reportFacts = salesFacts;

  if (detailKind) {
    const departmentBranchKey = (item: any) =>
      `${departmentBranchDepartmentCode(item.department_code, item.branch_code) || "__none__"}|${item.branch_code || "__none__"}`;
    // These keys are the ones the report tables group by.
    const inRow = (lead: any) => detailKind === "source" ? (lead.source_code || "__none__") === detailValue
      : detailKind === "department_branch" ? departmentBranchKey(lead) === detailValue
      : detailKind === "agent" ? (lead.current_assigned_to || "__none__") === detailValue
      : lead.department_code === "customer_service";
    const inRowSale = (fact: any) => detailKind === "source" ? (fact.source_code || "__none__") === detailValue
      : detailKind === "department_branch" ? departmentBranchKey(fact) === detailValue
      : detailKind === "agent" ? (fact.assigned_to || "__none__") === detailValue
      : fact.department_code === "customer_service";
    const rowCustomers = reportRows.filter(inRow);
    const rowSales = reportFacts.filter(inRowSale);

    // Buyers who are not among this row's customers (earlier registration, or
    // counted under another row) are loaded so the list can show them.
    const listed = new Set(rowCustomers.map((lead) => String(lead.id)));
    const otherBuyerIds = [...new Set(rowSales.map((fact) => String(fact.lead_id || "")).filter((id) => id && !listed.has(id)))];
    const otherBuyers = otherBuyerIds.length ? await sql<any[]>`
      with effective_leads as (${effectiveLeads})
      select l.id::text,l.customer_name,l.phone,l.phone_normalized,l.source_code,l.source_name,l.status_label,l.car_name,l.notes,l.status_note,
        l.sold_at,l.registered_at,l.created_at,l.updated_at,l.report_assigned_to::text as assigned_to,l.call_center_assigned_to::text,
        l.report_assigned_name as assigned_name,l.report_call_center_name as call_center_name,l.report_branch_name as branch_name,
        l.catalog_source_name,l.source_report_group
      from effective_leads l
      where l.id=any(${otherBuyerIds}::uuid[])
    ` : [];
    for (const lead of otherBuyers) {
      lead.source_code = canonicalReportSourceCode(lead.source_code);
      lead.source_name = sourceLabel(lead.source_code, lead.catalog_source_name || lead.source_name);
      delete lead.catalog_source_name;
    }

    const result = buildReportCustomerRows({
      rowCustomers, otherBuyers, rowSales, periodSaleLeadIds, qualifiedStatuses, from,
      status: detailStatus, search: detailQ, page: detailPage, pageSize: detailPageSize,
      sourceName: (fact: any) => sourceLabel(canonicalReportSourceCode(fact.source_code), fact.source_name),
    });
    return response.status(200).json({ ok: true, ...result, page: detailPage, pageSize: detailPageSize });
  }

  if (summaryOnly) {
    return response.status(200).json({
      ok: true,
      filters: { from, to, q, department, branch: scope.branchManager ? scope.branchCodes[0] || "" : branch, agent, callCenter, source },
      totals: makeMetrics(reportRows, reportFacts),
      quality: { ...quality, summary_cards: summaryCards },
    });
  }

  const group = (
    rows: any[],
    facts: any[],
    detailKindName: string,
    rowKey: (row: any) => string,
    rowLabel: (row: any) => string,
    factKey: (fact: any) => string,
    factLabel: (fact: any) => string,
  ) => {
    const map = new Map<string, { rows: any[]; facts: any[]; name: string }>();
    for (const row of rows) {
      const value = rowKey(row) || "__none__";
      if (!map.has(value)) map.set(value, { rows: [], facts: [], name: rowLabel(row) || "غير محدد" });
      map.get(value)!.rows.push(row);
    }
    for (const fact of facts) {
      const value = factKey(fact) || "__none__";
      if (!map.has(value)) map.set(value, { rows: [], facts: [], name: factLabel(fact) || "غير محدد" });
      map.get(value)!.facts.push(fact);
    }
    return [...map.entries()]
      .map(([groupDetailValue, grouped]) => ({ name: grouped.name, ...makeMetrics(grouped.rows, grouped.facts), detailKind: detailKindName, detailValue: groupDetailValue }))
      .sort((a, b) => b.sold - a.sold || b.total - a.total || a.name.localeCompare(b.name, "ar"));
  };

  const sourceRows = group(reportRows, reportFacts, "source", (row) => row.source_code || "__none__", (row) => sourceLabel(row.source_code, row.source_name), (fact) => fact.source_code || "__none__", (fact) => sourceLabel(fact.source_code, fact.source_name));
  const sourceGroup = (groupName: string) => {
    const groupRows = reportRows.filter((row) => row.source_report_group === groupName);
    const groupFacts = reportFacts.filter((fact) => fact.source_report_group === groupName);
    return {
      rows: group(groupRows, groupFacts, "source", (row) => row.source_code || "__none__", (row) => sourceLabel(row.source_code, row.source_name), (fact) => fact.source_code || "__none__", (fact) => sourceLabel(fact.source_code, fact.source_name)),
      summary: makeMetrics(groupRows, groupFacts),
    };
  };
  const digitalSources = sourceGroup("digital");
  const directSources = sourceGroup("direct");
  const otherSources = sourceGroup("other");
  // One customer belongs to exactly one current department and one agent
  // dimension. Do not silently discard service or call-center-owned leads.
  const salesRows = reportRows;
  const salesOnlyFacts = reportFacts;
  const departmentContext = new Map<string, { departmentCode: string; branchCode: string; branchName: string }>();
  for (const row of [...salesRows, ...salesOnlyFacts]) {
    const canonicalDepartmentCode = departmentBranchDepartmentCode(row.department_code, row.branch_code);
    const key = `${canonicalDepartmentCode || "__none__"}|${row.branch_code || "__none__"}`;
    if (!departmentContext.has(key)) departmentContext.set(key, { departmentCode: canonicalDepartmentCode, branchCode: String(row.branch_code || ""), branchName: String(row.branch_name || "") });
  }
  const departments = group(
    salesRows,
    salesOnlyFacts,
    "department_branch",
    (row) => `${departmentBranchDepartmentCode(row.department_code, row.branch_code) || "__none__"}|${row.branch_code || "__none__"}`,
    (row) => `${departmentLabel(departmentBranchDepartmentCode(row.department_code, row.branch_code))} - ${reportBranchLabel(departmentBranchDepartmentCode(row.department_code, row.branch_code), row.branch_code, row.branch_name)}`,
    (fact) => `${departmentBranchDepartmentCode(fact.department_code, fact.branch_code) || "__none__"}|${fact.branch_code || "__none__"}`,
    (fact) => `${departmentLabel(departmentBranchDepartmentCode(fact.department_code, fact.branch_code))} - ${reportBranchLabel(departmentBranchDepartmentCode(fact.department_code, fact.branch_code), fact.branch_code, fact.branch_name)}`,
  )
    .map((row) => {
      const context = departmentContext.get(row.detailValue);
      const [departmentCode = "", branchCode = ""] = String(row.detailValue || "").split("|");
      const normalizedDepartmentCode = context?.departmentCode || (departmentCode === "__none__" ? "" : departmentCode);
      const normalizedBranchCode = context?.branchCode || (branchCode === "__none__" ? "" : branchCode);
      const department = departmentLabel(normalizedDepartmentCode);
      const branch = reportBranchLabel(normalizedDepartmentCode, normalizedBranchCode, context?.branchName || "");
      return { ...row, name: `${department} - ${branch}`, department, branch };
    });

  // Keep the website branch visible in the department/branch report even before
  // the first real website sale exists. This is a report dimension, not a
  // synthetic customer or sale, so all metrics intentionally remain zero.
  const websiteDepartmentDetail = "cash_sales|website";
  const websiteDepartmentVisible = !department || ["cash", "cash_sales"].includes(department);
  const websiteBranchVisible = !branch || branch === "website";
  if (websiteDepartmentVisible && websiteBranchVisible && (!scope.branchRestricted || scope.branchCodes.includes("website")) && !departments.some((row) => row.detailValue === websiteDepartmentDetail)) {
    departments.push({
      name: "مبيعات الكاش - الموقع الإلكتروني",
      department: "مبيعات الكاش",
      branch: "الموقع الإلكتروني",
      ...makeMetrics([], []),
      detailKind: "department_branch",
      detailValue: websiteDepartmentDetail,
    });
    departments.sort((a, b) => b.sold - a.sold || b.total - a.total || a.name.localeCompare(b.name, "ar"));
  }

  /*
   * Representative identity is profile data, not a historical sales dimension.
   * Keep sold metrics attributed to crm.sales_transactions exactly as-is, while
   * rendering each representative with only their primary CRM department/branch.
   * This prevents old transactions or cross-system access from adding extra
   * departments/branches to the representative row.
   */
  // Report representatives are a configured CRM dimension, but the final
  // representative table only keeps rows that own at least one customer in
  // the currently selected report period and filters.
  const eligibleAgentRows = await sql<any[]>`
    select
      u.id::text as user_id,
      u.full_name,
      effective_department.code as department_code,
      effective_department.name as department_name,
      effective_branch.code as branch_code,
      effective_branch.name as branch_name
    from core.users u
    left join lateral (
      select d.code,d.name
      from core.user_system_departments usd
      join core.departments d on d.id=usd.department_id and d.system_code='crm' and d.is_active=true
      where usd.user_id=u.id and usd.system_code='crm'
      order by usd.is_primary desc,d.created_at,d.code
      limit 1
    ) crm_department on true
    left join lateral (
      select d.code,d.name
      from core.user_departments ud
      join core.departments d on d.id=ud.department_id and d.is_active=true
      where ud.user_id=u.id
      order by ud.is_primary desc,d.created_at,d.code
      limit 1
    ) global_department on true
    left join lateral (
      select coalesce(crm_department.code,global_department.code) as code,
        coalesce(crm_department.name,global_department.name) as name
    ) effective_department on true
    left join lateral (
      select b.code,b.name,b.sort_order
      from core.user_system_branches usb
      join core.branches b on b.id=usb.branch_id and b.is_active=true
      where usb.user_id=u.id and usb.system_code='crm'
      order by usb.is_primary desc,b.sort_order,b.name
      limit 1
    ) crm_branch on true
    left join lateral (
      select b.code,b.name,b.sort_order
      from core.user_branches ub
      join core.branches b on b.id=ub.branch_id and b.is_active=true
      where ub.user_id=u.id
      order by ub.is_primary desc,b.sort_order,b.name
      limit 1
    ) global_branch on true
    left join lateral (
      select coalesce(crm_branch.code,global_branch.code) as code,
        coalesce(crm_branch.name,global_branch.name) as name,
        coalesce(crm_branch.sort_order,global_branch.sort_order,9999) as sort_order
    ) effective_branch on true
    where u.is_active=true and coalesce(u.is_archived,false)=false
      and effective_department.code in ('cash_sales','finance_sales','wholesale','wholesale_sales')
      and (
        u.can_receive_leads=true
        or exists (
          select 1 from core.user_systems us join core.roles r on r.id=us.role_id
          where us.user_id=u.id and us.system_code='crm' and us.is_enabled=true and r.code='sales_user'
        )
        or exists (
          select 1 from core.user_roles ur join core.roles r on r.id=ur.role_id
          where ur.user_id=u.id and r.code='sales_user'
        )
      )
      and (${selectedAgentIds.length === 0}::boolean or u.id=any(${selectedAgentIds}::uuid[]))
      and (
        ${department || null}::text is null
        or (${department || null}='cash' and effective_department.code in ('cash_sales','wholesale','wholesale_sales'))
        or (${department || null}='finance' and effective_department.code='finance_sales')
        or (${department || null}='wholesale' and effective_department.code in ('wholesale','wholesale_sales'))
        or (${department || null} in ('cash_sales','finance_sales') and effective_department.code=${department || null})
      )
      and (${branch || null}::text is null or effective_branch.code=${branch || null})
      and (
        ${scope.all}::boolean
        or (${scope.includeAssigned}::boolean and not ${scope.callCenterOnly}::boolean and u.id=${scope.userId}::uuid)
        or (not ${scope.includeAssigned}::boolean and effective_department.code=any(${scope.departmentCodes}::text[]) and (${scope.branchCodes.length === 0}::boolean or effective_branch.code=any(${scope.branchCodes}::text[])))
      )
    order by effective_branch.sort_order,u.full_name
  `;

  const agentIds = [...new Set([
    ...eligibleAgentRows.map((row) => String(row.user_id || "").trim()),
    ...salesRows.map((row) => String(row.current_assigned_to || "").trim()),
    ...salesOnlyFacts.map((fact) => String(fact.assigned_to || "").trim()),
  ].filter((value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)))];

  const agentIdentityRows = agentIds.length ? await sql<any[]>`
    select
      u.id::text as user_id,
      u.is_active,
      coalesce(u.is_archived,false) as is_archived,
      primary_department.code as department_code,
      primary_department.name as department_name,
      primary_branch.code as branch_code,
      primary_branch.name as branch_name
    from core.users u
    left join lateral (
      select d.code,d.name
      from core.user_system_departments usd
      join core.departments d on d.id=usd.department_id and d.system_code='crm' and d.is_active=true
      where usd.user_id=u.id and usd.system_code='crm' and usd.is_primary=true
      order by d.created_at,d.code
      limit 1
    ) primary_department on true
    left join lateral (
      select b.code,b.name
      from core.user_system_branches usb
      join core.branches b on b.id=usb.branch_id and b.is_active=true
      where usb.user_id=u.id and usb.system_code='crm' and usb.is_primary=true
      order by b.sort_order,b.name
      limit 1
    ) primary_branch on true
    where u.id=any(${agentIds}::uuid[])
  ` : [];

  const historicalAgentIds = new Set(
    agentIdentityRows
      .filter((item) => Boolean(item.is_archived) || item.is_active === false)
      .map((item) => String(item.user_id)),
  );
  const agentIdentity = new Map<string, { department: string; branch: string; departmentCode: string; branchCode: string }>();
  for (const item of agentIdentityRows) {
    agentIdentity.set(String(item.user_id), {
      department: String(item.department_name || item.department_code || "").trim(),
      branch: String(item.branch_name || item.branch_code || "").trim(),
      departmentCode: String(item.department_code || "").trim(),
      branchCode: String(item.branch_code || "").trim(),
    });
  }
  for (const item of eligibleAgentRows) {
    agentIdentity.set(String(item.user_id), {
      department: String(item.department_name || item.department_code || "").trim(),
      branch: String(item.branch_name || item.branch_code || "").trim(),
      departmentCode: String(item.department_code || "").trim(),
      branchCode: String(item.branch_code || "").trim(),
    });
  }

  // The database filters and current manager scope have already selected the
  // records. Re-filtering by the representative's profile loses historical or
  // transferred customers from the breakdown while keeping them in the total.
  const agentSalesRows = salesRows;
  const agentSalesFacts = salesOnlyFacts;

  const historicalAgentContext = new Map<string, { department: string; branch: string; departmentCode: string; branchCode: string }>();
  for (const fact of agentSalesFacts) {
    const key = String(fact.assigned_to || "__none__");
    if (!historicalAgentIds.has(key) || historicalAgentContext.has(key)) continue;
    historicalAgentContext.set(key, {
      department: departmentLabel(fact.department_code),
      branch: String(fact.branch_name || fact.branch_code || "").trim(),
      departmentCode: String(fact.department_code || "").trim(),
      branchCode: String(fact.branch_code || "").trim(),
    });
  }
  for (const item of agentSalesRows) {
    const key = String(item.current_assigned_to || "__none__");
    if (!historicalAgentIds.has(key) || historicalAgentContext.has(key)) continue;
    historicalAgentContext.set(key, {
      department: departmentLabel(item.current_department_code),
      branch: String(item.current_branch_name || item.current_branch_code || "").trim(),
      departmentCode: String(item.current_department_code || "").trim(),
      branchCode: String(item.current_branch_code || "").trim(),
    });
  }

  // Fallback only to the customer's current CRM ownership; never to sale-history context.
  const currentAgentContext = new Map<string, { department: string; branch: string }>();
  for (const item of agentSalesRows) {
    const key = String(item.current_assigned_to || "__none__");
    const current = currentAgentContext.get(key) || { department: "", branch: "" };
    if (!current.department && item.current_department_code) current.department = departmentLabel(item.current_department_code);
    if (!current.branch) current.branch = String(item.current_branch_name || item.current_branch_code || "").trim();
    currentAgentContext.set(key, current);
  }

  const groupedAgents = group(agentSalesRows, agentSalesFacts, "agent", (row) => row.current_assigned_to || "__none__", (row) => row.current_assigned_name || "غير موزع", (fact) => fact.assigned_to || "__none__", (fact) => fact.assigned_name || "غير موزع");
  const agentsById = new Map(groupedAgents.map((row) => [String(row.detailValue || "__none__"), row]));
  for (const item of eligibleAgentRows) {
    const key = String(item.user_id);
    if (agentsById.has(key)) continue;
    agentsById.set(key, {
      name: String(item.full_name || "مندوب"),
      ...makeMetrics([], []),
      detailKind: "agent",
      detailValue: key,
    });
  }

  const agents = [...agentsById.values()]
    .map((row) => {
      const key = String(row.detailValue || "__none__");
      const historical = historicalAgentIds.has(key);
      const historicalContext = historicalAgentContext.get(key);
      const identity = agentIdentity.get(key);
      const fallback = currentAgentContext.get(key);
      return {
        ...row,
        department: (historical ? historicalContext?.department : identity?.department) || identity?.department || fallback?.department || "غير محدد",
        branch: (historical ? historicalContext?.branch : identity?.branch) || identity?.branch || fallback?.branch || "بدون فرع",
        reportIdentityDepartmentCode: (historical ? historicalContext?.departmentCode : identity?.departmentCode) || identity?.departmentCode || "",
        reportIdentityBranchCode: (historical ? historicalContext?.branchCode : identity?.branchCode) || identity?.branchCode || "",
        reportHistoricalIdentity: historical,
      };
    })
    .filter((row) => Number(row.total || 0) >= 1 || Number(row.sold || 0) > 0)
    .map(({ reportIdentityDepartmentCode: _departmentCode, reportIdentityBranchCode: _branchCode, reportHistoricalIdentity: _historical, ...row }) => row)
    .sort((a, b) => Number(b.sold || 0) - Number(a.sold || 0) || Number(b.total || 0) - Number(a.total || 0) || a.name.localeCompare(b.name, "ar"));

  const serviceRows = leads.filter((row) => row.department_code === "customer_service");
  const serviceFacts = salesFacts.filter((fact) => fact.department_code === "customer_service");
  const serviceDone = serviceRows.filter((row) => [norm("تم الانتهاء"), norm("تم الإنتهاء")].includes(norm(row.status_label))).length;
  const service = {
    name: "خدمة العملاء",
    ...makeMetrics(serviceRows, serviceFacts),
    working: serviceRows.filter((row) => norm(row.status_label) === norm("جاري العمل")).length,
    done: serviceDone,
    quality: serviceRows.length ? Math.round((serviceDone / serviceRows.length) * 100) : 0,
    detailKind: "service",
    detailValue: "customer_service",
  };

  return response.status(200).json({
    ok: true,
    filters: { from, to, q, department, branch: scope.branchManager ? scope.branchCodes[0] || "" : branch, agent, callCenter, source },
    totals: makeMetrics(reportRows, reportFacts),
    digitalSources: digitalSources.rows,
    directSources: directSources.rows,
    otherSources: otherSources.rows,
    sources: sourceRows,
    departments,
    agents,
    service,
    sectionSummaries: {
      digitalSources: digitalSources.summary,
      directSources: directSources.summary,
      otherSources: otherSources.summary,
      departments: makeMetrics(salesRows, salesOnlyFacts),
      agents: makeMetrics(agentSalesRows, agentSalesFacts),
    },
    quality: { ...quality, summary_cards: summaryCards },
  });
}
