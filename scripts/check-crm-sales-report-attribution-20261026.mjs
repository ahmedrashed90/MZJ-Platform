import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const report = read('server/crm/reports.ts');
const customers = read('server/_crm-report-customers.ts');
const page = read('src/crm/pages/CrmReportsPage.tsx');
const i = report.indexOf('const salesFacts = await sql<any[]>`');
const j = report.indexOf('const [storedQuality]', i);
assert(i >= 0 && j > i, 'Missing sales facts query');
const facts = report.slice(i, j);

const checks = [
  ['Sales totals use a single source and vehicle quantities', facts.includes('from crm.sales_transactions st') && report.includes('const soldCount = facts.reduce(') && report.includes('Math.max(1, Number(fact.quantity || 1))')],
  ['Sales are filtered on the sale branch, not the current CRM branch', facts.includes('(${transactionBranchCodeSql})=${branch || null}') && !facts.includes('then ${transactionCurrentBranchCodeSql} else')],
  ['The managers use the original sale branch and other scoped users retain current representative visibility', report.includes('const transactionAccessBranchSql = scope.branchManager ? transactionBranchCodeSql : transactionCurrentBranchCodeSql') && facts.includes('(${transactionAccessBranchSql})=any(${scope.branchCodes}::text[])')],
  ['Cash/finance rollup does not merge wholesale sales', report.includes('if (CASH_BRANCH_ROLLUP_CODES.has(branch)') && report.includes('return department;')],
  ['Sale details are built from the same transaction rows the tables count', report.includes('const rowSales = reportFacts.filter(inRowSale);') && report.includes('buildReportCustomerRows({')],
  ['Sale detail branch and salesperson come from the transaction matched to the period', ['department_code: latest.department_code', 'branch_code: latest.branch_code', 'assigned_to: latest.assigned_to', 'assigned_name: latest.assigned_name', 'branch_name: latest.branch_name'].every((part) => customers.includes(part))],
  ['Sale detail uses the period order references', customers.includes('sales.map((fact) => String(fact.source_reference') && customers.includes('طلبات البيع: ${orders}')],
  ['One customer can own several sale orders while displayed vehicle quantity sums the matching orders', customers.includes('sales.reduce((sum, fact) => sum + Math.max(1, Number(fact.quantity || 1)), 0)')],
  ['Representative sold report keeps transactions even without a currently assigned customer', report.includes('.filter((row) => Number(row.total || 0) >= 1 || Number(row.sold || 0) > 0)')],
  ['Customer/report terminology remains تم البيع', page.includes('تم البيع') && customers.includes('const soldStatus = "تم البيع";')],
  ['No DDL or persistence mutations are introduced in reporting handler', ![report, customers].some((text) => /\b(?:alter table|drop table|create table|update crm\.|delete from crm\.|insert into crm\.)\b/i.test(text))],
];
for (const [label, pass] of checks) {
  if (!pass) throw new Error(`FAIL: ${label}`);
  console.log(`PASS: ${label}`);
}
console.log(`CRM sales report attribution 2026-10-26: ${checks.length}/${checks.length} passed`);
