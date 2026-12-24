import type { getSql } from "./_db.js";

type Sql = ReturnType<typeof getSql>;

/**
 * البيعة كاش ولا تمويل حسب نوع دفع العميل، مش حسب قسم المندوب اللي باع.
 * مبيعات الجملة وخدمة العملاء بتفضل في قسمها، ولو نوع الدفع مش متسجل بنرجع لقسم البيعة.
 */
export function saleChannelDepartmentSql(sql: Sql, department: any, paymentType: any) {
  return sql`(
    case
      when (${department}) in ('cash_sales','finance_sales','call_center') and btrim(coalesce(${paymentType},''))='تمويل' then 'finance_sales'
      when (${department}) in ('cash_sales','finance_sales','call_center') and btrim(coalesce(${paymentType},''))='كاش' then 'cash_sales'
      else (${department})
    end
  )`;
}
