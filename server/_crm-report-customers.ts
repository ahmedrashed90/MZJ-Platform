/**
 * Report customers of one period:
 *   - every customer registered in the period, and
 *   - every customer of an earlier period who bought inside this one.
 * A customer with a sale in the period is a buyer and nothing else, and is
 * placed where that sale is attributed (source, department, representative).
 * So in every row: غير مؤهل + مؤهل + لم يتم الاتصال + لم يتم الرد + المشترين
 * = إجمالي العملاء. "تم البيع" counts sold vehicles. Nothing is written back.
 */
export function mergeBuyersIntoPeriodCustomers(input: {
  registered: any[];
  earlierBuyers: any[];
  facts: any[];
  from: string;
}) {
  const latestSale = new Map<string, any>();
  for (const fact of input.facts) {
    const key = String(fact.lead_id || `sale:${fact.order_id}`);
    const current = latestSale.get(key);
    if (!current || new Date(fact.sale_at).getTime() > new Date(current.sale_at).getTime()) latestSale.set(key, fact);
  }

  const customers = new Map<string, any>();
  for (const lead of input.registered) customers.set(String(lead.id), { ...lead, bought: false, from_earlier_period: false });
  const details = new Map(input.earlierBuyers.map((lead) => [String(lead.id), lead]));

  for (const [key, fact] of latestSale) {
    const known = customers.get(key);
    const lead = known || details.get(key) || { id: key, customer_name: fact.source_reference || "—", status_label: "تم البيع" };
    const registered = String(fact.lead_registered_date || "");
    customers.set(key, {
      ...lead,
      bought: true,
      from_earlier_period: !known && Boolean(input.from && registered && registered < input.from),
      source_code: fact.source_code,
      source_name: fact.source_name,
      source_report_group: fact.source_report_group,
      department_code: fact.department_code,
      branch_code: fact.branch_code,
      branch_name: fact.branch_name,
      assigned_to: fact.assigned_to,
      assigned_name: fact.assigned_name,
      current_assigned_to: fact.assigned_to,
      current_assigned_name: fact.assigned_name,
      current_department_code: fact.department_code,
      current_branch_code: fact.branch_code,
      current_branch_name: fact.branch_name,
      car_name: fact.sale_car_name || lead.car_name,
    });
  }
  return [...customers.values()];
}

/** The report column a customer belongs to. Exactly one per customer. */
export function reportColumnOf(customer: any, notContactedStatuses: Set<string>) {
  if (customer.bought) return "bought";
  const status = String(customer.status_label || "").trim();
  if (status === "غير مؤهل") return "notQualified";
  if (status === "لم يتم الرد") return "noAnswer";
  if (!status || notContactedStatuses.has(status.toLowerCase())) return "notContacted";
  return "qualified";
}

export const QUALIFIED_GROUP_FILTER = "__qualified__";
/** The «إجمالي العملاء» status option is the new-customer status: «عميل جديد» (a blank status is shown as that too). */
export const TOTAL_CUSTOMERS_FILTER = "إجمالي العملاء";
export const NEW_CUSTOMER_STATUS = "عميل جديد";

/**
 * The customer list behind one report row, built from the same customers and
 * sale transactions the table counted: without a status filter it lists exactly
 * "إجمالي العملاء"; with "تم البيع" its sold quantity equals that column.
 */
export function buildReportCustomerRows(input: {
  rowCustomers: any[];
  rowSales: any[];
  customers: any[];
  notContactedStatuses: Set<string>;
  status: string;
  search: string;
  page: number;
  pageSize: number;
}) {
  const soldStatus = "تم البيع";
  const salesByLead = new Map<string, any[]>();
  for (const fact of input.rowSales) {
    const key = String(fact.lead_id || `sale:${fact.order_id}`);
    if (!salesByLead.has(key)) salesByLead.set(key, []);
    salesByLead.get(key)!.push(fact);
  }
  const rowIds = new Set(input.rowCustomers.map((customer) => String(customer.id)));
  const byId = new Map(input.customers.map((customer) => [String(customer.id), customer]));

  const describe = (customer: any) => {
    const sales = [...(salesByLead.get(String(customer.id)) || [])].sort((a, b) => new Date(b.sale_at).getTime() - new Date(a.sale_at).getTime());
    const latest = sales[0];
    const orders = [...new Set(sales.map((fact) => String(fact.source_reference || "")).filter(Boolean))].join(", ");
    return {
      ...customer,
      status_label: customer.bought ? soldStatus : customer.status_label,
      in_row_total: rowIds.has(String(customer.id)),
      sold_quantity: latest ? sales.reduce((sum, fact) => sum + Math.max(1, Number(fact.quantity || 1)), 0) : null,
      total_sales_amount: sales.reduce((sum, fact) => sum + Number(fact.total_amount || 0), 0),
      sold_at: latest ? latest.sale_at : customer.sold_at,
      sales_order_numbers: orders || null,
      status_note: [customer.status_note, orders ? `طلبات البيع: ${orders}` : ""].filter(Boolean).join(" · "),
    };
  };

  const soldView = input.status === soldStatus;
  let rows = soldView
    // Buyers of this row's sales, even one listed under another row for a later sale.
    ? [...salesByLead.entries()].map(([key, sales]) => describe(byId.get(key) || { id: key, customer_name: sales[0].source_reference || "—", bought: true }))
    : input.rowCustomers.map(describe);

  if (input.status === QUALIFIED_GROUP_FILTER) rows = rows.filter((row) => reportColumnOf(row, input.notContactedStatuses) === "qualified");
  else if (input.status === TOTAL_CUSTOMERS_FILTER) rows = rows.filter((row) => !row.bought && (!String(row.status_label || "").trim() || String(row.status_label).trim() === NEW_CUSTOMER_STATUS));
  else if (input.status && !soldView) rows = rows.filter((row) => !row.bought && row.status_label === input.status);

  const term = input.search.trim().toLowerCase();
  if (term) {
    rows = rows.filter((row) => [row.customer_name, row.phone, row.phone_normalized, row.car_name, row.source_name, row.notes, row.status_note, row.assigned_name, row.branch_name]
      .filter(Boolean).join(" ").toLowerCase().includes(term));
  }

  const time = (value: unknown) => (value ? new Date(value as string).getTime() || 0 : 0);
  rows.sort((a, b) => soldView
    ? time(b.sold_at) - time(a.sold_at)
    : time(b.registered_at || b.created_at) - time(a.registered_at || a.created_at));

  const offset = (input.page - 1) * input.pageSize;
  return {
    rows: rows.slice(offset, offset + input.pageSize),
    total: rows.length,
    customerTotal: rowIds.size,
    soldTotal: input.rowSales.reduce((sum, fact) => sum + Math.max(1, Number(fact.quantity || 1)), 0),
  };
}
