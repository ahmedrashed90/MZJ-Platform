import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(file) {
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(`(function(exports,module){${code}\n})`, { Date, Set, Map })(module.exports, module);
  return module.exports;
}
const { buildReportCustomerRows, isQualifiedCustomer } = load('server/_crm-report-customers.ts');

const qualifiedStatuses = new Set(['مؤجل']);
const lead = (id, status, registered) => ({ id, status_label: status, registered_at: `${registered}T09:00:00+03:00`, customer_name: id });
const sale = (leadId, quantity = 1) => ({ order_id: `o-${leadId}`, lead_id: leadId, quantity, sale_at: '2026-11-20T10:00:00+03:00', source_reference: `SO-${leadId}`, total_amount: 0 });

// November: an unqualified, a postponed, a November sale, a customer sold after
// November, and a sale to an October customer.
const rowCustomers = [lead('unq', 'غير مؤهل', '2026-11-03'), lead('later', 'تم البيع', '2026-11-04'), lead('wait', 'مؤجل', '2026-11-05'), lead('buy', 'تم البيع', '2026-11-06')];
const periodSaleLeadIds = new Set(['buy', 'old']);
const build = (status = '') => buildReportCustomerRows({
  rowCustomers, otherBuyers: [lead('old', 'تم البيع', '2026-10-10')], rowSales: [sale('buy'), sale('old', 2)],
  periodSaleLeadIds, qualifiedStatuses, from: '2026-11-01', status, search: '', page: 1, pageSize: 100, sourceName: () => 'x',
});

const all = build();
assert.equal(all.customerTotal, 4, 'popup customers equal the row total');
assert.equal(all.soldTotal, 3, 'popup sold quantity equals the row sold number');
assert.equal(all.total, 5);
assert.equal(all.rows.find((row) => row.id === 'old').from_earlier_period, true);
assert.equal(all.rows.find((row) => row.id === 'later').sale_outside_period, true);
assert.equal(rowCustomers[1].status_label, 'تم البيع', 'recorded status is untouched');
console.log('PASS: popup totals match the report row');

assert.equal(build('غير مؤهل').total, 1);
assert.equal(build('تم البيع').soldTotal, 3);
const qualified = rowCustomers.filter((row) => isQualifiedCustomer(row, qualifiedStatuses, periodSaleLeadIds)).map((row) => row.id);
assert.deepEqual(qualified, ['later', 'wait']);
assert.equal(build('__qualified__').rows.map((row) => row.id).sort().join(), 'later,wait');
console.log('PASS: status filters match the table columns');
