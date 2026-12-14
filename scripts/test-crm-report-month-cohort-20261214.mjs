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
const { mergeBuyersIntoPeriodCustomers, reportColumnOf, buildReportCustomerRows } = load('server/_crm-report-customers.ts');
const { unifyReportSources } = load('server/_crm-report-sources.ts');

const notContactedStatuses = new Set(['عميل جديد']);
const lead = (id, status, registered) => ({ id, status_label: status, registered_at: `${registered}T09:00:00+03:00`, customer_name: id });
const sale = (leadId, quantity, registered) => ({ order_id: `o-${leadId}`, lead_id: leadId, quantity, sale_at: '2026-12-05T10:00:00+03:00', lead_registered_date: registered, source_reference: `SO-${leadId}`, total_amount: 0 });

// December: 2 unqualified, a postponed, a customer sold in a later month, a
// December buyer of two cars, and a November customer who bought in December.
const registered = [lead('u1', 'غير مؤهل', '2026-12-01'), lead('u2', 'غير مؤهل', '2026-12-02'), lead('wait', 'مؤجل', '2026-12-03'), lead('later', 'تم البيع', '2026-12-04'), lead('buy', 'تم البيع', '2026-12-05')];
const facts = [sale('buy', 2, '2026-12-05'), sale('old', 1, '2026-11-10')];
const customers = mergeBuyersIntoPeriodCustomers({ registered, earlierBuyers: [lead('old', 'تم البيع', '2026-11-10')], facts, from: '2026-12-01' });
const count = {};
for (const row of customers) { const column = reportColumnOf(row, notContactedStatuses); count[column] = (count[column] || 0) + 1; }
assert.equal(customers.length, 6, 'earlier buyer is part of the period total');
assert.equal(count.notQualified + count.qualified + count.bought, 6, 'columns add up to the total');
assert.equal(count.bought, 2);
assert.equal(customers.find((row) => row.id === 'old').from_earlier_period, true);
assert.equal(registered[3].status_label, 'تم البيع', 'recorded status is untouched');
console.log('PASS: columns add up to the period total');

const build = (status = '') => buildReportCustomerRows({ rowCustomers: customers, rowSales: facts, customers, notContactedStatuses, status, search: '', page: 1, pageSize: 100 });
assert.equal(build().total, 6, 'popup lists exactly the row total');
assert.equal(build().soldTotal, 3, 'popup sold vehicles equal the column');
assert.equal(build('تم البيع').total, 2);
assert.equal(build('غير مؤهل').total, 2);
assert.equal(build('__qualified__').rows.map((row) => row.id).sort().join(), 'later,wait');
console.log('PASS: popup and filters match the table');

const items = [{ source_code: 'facebook' }, { source_code: 'facebook_post' }];
unifyReportSources(items, [{ code: 'facebook', name: 'فيسبوك', report_group: 'digital' }], (code) => (code.includes('facebook') ? 'فيسبوك' : code));
assert.equal(items.map((item) => `${item.source_name}:${item.source_report_group}`).join(), 'فيسبوك:digital,فيسبوك:digital');
console.log('PASS: one row per source name');
