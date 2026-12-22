import { getSql } from "./_db.js";

/**
 * Period rule for every CRM report and the platform dashboard: a customer
 * belongs to the Riyadh-local date of registration and to no other period,
 * whatever status the customer moves to later. Sales are not part of this
 * rule; they are counted from crm.sales_transactions by sale date.
 *
 * The SQL fragment expects the CRM lead alias to be `l`, including when `l`
 * is an effective-lead report CTE. Read-only.
 */
export function crmRegisteredCustomerCohortSql(
  sql: ReturnType<typeof getSql>,
  from: string | null,
  to: string | null,
) {
  return sql`(
    (${from}::date is null or (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date >= ${from}::date)
    and (${to}::date is null or (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date <= ${to}::date)
  )`;
}

/**
 * The CRM working board only (the representatives' queue of customers), not a
 * report: open customers from earlier periods stay on the board so their
 * follow-up is not lost; "غير مؤهل" stays only when its latest transition is
 * inside the selected Riyadh-local interval (registration as legacy fallback).
 */
export function crmVisibleCustomerCohortSql(
  sql: ReturnType<typeof getSql>,
  from: string | null,
  to: string | null,
) {
  const exclusionDate = sql`
    (coalesce(
      (select max(e.created_at) from crm.lead_events e
       where e.lead_id=l.id and e.new_status='غير مؤهل'
         and e.event_type in ('status_change','department_transfer','manual_status_change')),
      l.registered_at, l.created_at
    ) at time zone 'Asia/Riyadh')::date
  `;
  return sql`
    (
      l.status_label is distinct from 'غير مؤهل'
      or (
        (${from}::date is null or ${exclusionDate} >= ${from}::date)
        and (${to}::date is null or ${exclusionDate} <= ${to}::date)
      )
    )
  `;
}
