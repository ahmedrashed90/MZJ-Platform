/**
 * The customer list behind one report row. It is built from exactly the rows
 * and sale transactions the table counted, so that:
 *   - customers with in_row_total = true are the row's "إجمالي العملاء"
 *   - the sum of sold_quantity is the row's "تم البيع"
 */
export function soldOutsidePeriod(lead: any, periodSaleLeadIds: Set<string>) {
  return String(lead.status_label || "").trim() === "تم البيع" && !periodSaleLeadIds.has(String(lead.id || ""));
}

/** The "مؤهل" column: one definition for the tables and the popup filter. */
export function isQualifiedCustomer(lead: any, qualifiedStatuses: Set<string>, periodSaleLeadIds: Set<string>) {
  if (soldOutsidePeriod(lead, periodSaleLeadIds)) return true;
  const status = String(lead.status_label || "").trim();
  return status !== "تم البيع" && qualifiedStatuses.has(status.toLowerCase());
}

export const QUALIFIED_GROUP_FILTER = "__qualified__";

function riyadhDate(value: unknown) {
  if (!value) return "";
  const parsed = new Date(value as string);
  return Number.isNaN(parsed.getTime()) ? "" : new Date(parsed.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}

export function buildReportCustomerRows(input: {
  rowCustomers: any[];
  otherBuyers: any[];
  rowSales: any[];
  periodSaleLeadIds: Set<string>;
  qualifiedStatuses: Set<string>;
  from: string;
  status: string;
  search: string;
  page: number;
  pageSize: number;
  sourceName: (fact: any) => string;
}) {
  const soldStatus = "تم البيع";
  const salesByLead = new Map<string, any[]>();
  for (const fact of input.rowSales) {
    // A transaction whose customer record no longer exists still counts as sold.
    const key = String(fact.lead_id || `sale:${fact.order_id}`);
    if (!salesByLead.has(key)) salesByLead.set(key, []);
    salesByLead.get(key)!.push(fact);
  }

  const customers = new Map<string, { lead: any; inTotal: boolean }>();
  for (const lead of input.rowCustomers) customers.set(String(lead.id), { lead, inTotal: true });
  for (const lead of input.otherBuyers) if (!customers.has(String(lead.id))) customers.set(String(lead.id), { lead, inTotal: false });
  for (const [key, sales] of salesByLead) {
    if (!customers.has(key)) customers.set(key, { lead: { id: key, customer_name: sales[0].source_reference || "—", status_label: soldStatus }, inTotal: false });
  }

  const soldView = input.status === soldStatus;
  let rows = [...customers.entries()].map(([key, { lead, inTotal }]) => {
    const sales = [...(salesByLead.get(key) || [])].sort((a, b) => new Date(b.sale_at).getTime() - new Date(a.sale_at).getTime());
    const latest = sales[0];
    const orders = [...new Set(sales.map((fact) => String(fact.source_reference || "")).filter(Boolean))].join(", ");
    const registered = riyadhDate(lead.registered_at || lead.created_at);
    return {
      ...lead,
      // The recorded status is shown as is; only the sold view lists by sale.
      status_label: soldView && latest ? soldStatus : lead.status_label,
      in_row_total: inTotal,
      from_earlier_period: Boolean(!inTotal && input.from && registered && registered < input.from),
      sale_outside_period: inTotal && soldOutsidePeriod(lead, input.periodSaleLeadIds),
      sold_quantity: latest ? sales.reduce((sum, fact) => sum + Math.max(1, Number(fact.quantity || 1)), 0) : null,
      total_sales_amount: sales.reduce((sum, fact) => sum + Number(fact.total_amount || 0), 0),
      sold_at: latest ? latest.sale_at : lead.sold_at,
      sales_order_numbers: orders || null,
      status_note: [lead.status_note, orders ? `طلبات البيع: ${orders}` : ""].filter(Boolean).join(" · "),
      // A sold line carries the attribution stored on the sale transaction.
      ...(latest && (soldView || !inTotal) ? {
        source_code: latest.source_code,
        source_name: input.sourceName(latest),
        department_code: latest.department_code,
        branch_code: latest.branch_code,
        branch_name: latest.branch_name,
        assigned_to: latest.assigned_to,
        assigned_name: latest.assigned_name,
        car_name: latest.sale_car_name || lead.car_name,
      } : {}),
    };
  });

  if (soldView) rows = rows.filter((row) => row.sold_quantity != null);
  else if (input.status === QUALIFIED_GROUP_FILTER) rows = rows.filter((row) => row.in_row_total && isQualifiedCustomer(row, input.qualifiedStatuses, input.periodSaleLeadIds));
  else if (input.status) rows = rows.filter((row) => row.in_row_total && row.status_label === input.status);

  const term = input.search.trim().toLowerCase();
  if (term) {
    rows = rows.filter((row) => [row.customer_name, row.phone, row.phone_normalized, row.car_name, row.source_name, row.notes, row.status_note, row.assigned_name, row.branch_name]
      .filter(Boolean).join(" ").toLowerCase().includes(term));
  }

  const time = (value: unknown) => (value ? new Date(value as string).getTime() || 0 : 0);
  rows.sort((a, b) => soldView
    ? time(b.sold_at) - time(a.sold_at)
    : Number(b.in_row_total) - Number(a.in_row_total) || time(b.registered_at || b.created_at) - time(a.registered_at || a.created_at));

  const offset = (input.page - 1) * input.pageSize;
  return {
    rows: rows.slice(offset, offset + input.pageSize),
    total: rows.length,
    customerTotal: rows.filter((row) => row.in_row_total).length,
    soldTotal: rows.reduce((sum, row) => sum + Number(row.sold_quantity || 0), 0),
    otherBuyerTotal: rows.filter((row) => !row.in_row_total).length,
  };
}
