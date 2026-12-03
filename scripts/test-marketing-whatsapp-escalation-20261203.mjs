import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
function load(file, stubs = {}) {
  const out = ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const mod = { exports:{} };
  new Function('module','exports','require',out)(mod,mod.exports,id => stubs[id] ?? (()=>{ throw new Error('unexpected import '+id); })());
  return mod.exports;
}
const src = fs.readFileSync('server/_marketing-sms-reminders.ts','utf8');
const r = load('server/_marketing-sms-reminders.ts',{
  './_db.js':{getSql:()=>null,tryWithDatabaseAdvisoryLock:async()=>null},
  './_firebase-sms.js':{queueFirebaseSms:async()=>({})},
  './_crm-messaging.js':{deliverDirectWhatsapp:async()=>({})},
  './_phone-utils.js':{normalizePhone:v=>String(v)},
});
const inquiry={item_status:'inquiry',task_no:'TSK-000084',requirement_no:2,task_name:'تعريفي - بالبراند',assignee_name:'محمود فؤاد',question:'سطر 1\nسطر   2',elapsed_minutes:12};
assert.deepEqual(r.marketingWhatsappValues(inquiry),['TSK-000084 / 2','تعريفي - بالبراند','محمود فؤاد','سطر 1 سطر 2']);
const review={...inquiry,item_status:'submitted',elapsed_minutes:5.9};
assert.equal(r.marketingWhatsappValues(review)[3],'5 دقيقة');
assert.equal(r.marketingWhatsappValues({...inquiry,question:''})[3],'يرجى مراجعة الاستفسار');
assert.equal(r.marketingWhatsappValues({...inquiry,assignee_name:'  '})[2],'-');
assert.equal(r.renderMarketingTemplate('أ {{1}} ب {{ 4 }} ج {{9}}',['x','y','z','w']),'أ x ب w ج -');
// Rendered text must round-trip through the CRM param extractor's regex shape (values single-line).
assert.ok(!r.marketingWhatsappValues(inquiry).some(v=>/\n/.test(v)));
assert.match(src,/deliverDirectWhatsapp\(\{ phone, text, template, idempotencyKey:`marketing-wa:/);
assert.match(src,/add column if not exists channel text not null default 'sms'/);
assert.match(src,/اختر قالب واتساب للتذكير المفعّل/);

const s = load('src/marketing/workflow/dashboardSearch.ts');
assert.deepEqual({...s.parseRequirementQuery('TSK-000084 / 2')},{taskDigits:'84',requirement:2});
assert.deepEqual({...s.parseRequirementQuery('tsk-000084/12')},{taskDigits:'84',requirement:12});
assert.deepEqual({...s.parseRequirementQuery('TSK-٠٠٠٠٨٤ - ٣')},{taskDigits:'84',requirement:3});
assert.equal(s.parseRequirementQuery('TSK-000084'),null);
assert.equal(s.parseRequirementQuery('TSK-000084 / 0'),null);
const tasks=[{id:'a',task_no:'TSK-000084',name:'x',assignee_names:[]},{id:'b',task_no:'TSK-000085',name:'y',assignee_names:[]}];
const found=s.searchMarketingDashboard(tasks,[],'TSK-000084 / 2','2026-12-03');
assert.deepEqual(found.tasks.map(t=>t.id),['a']);
assert.equal(s.searchMarketingDashboard(tasks,[],'TSK-000084','2026-12-03').tasks.length,1);

const ui=fs.readFileSync('src/marketing/components/MarketingSmsSettings.tsx','utf8');
assert.match(ui,/واتساب \(قالب مرسال\)/);
assert.match(ui,/templateId/);
const td=fs.readFileSync('src/marketing/workflow/TaskDetail.tsx','utf8');
assert.match(td,/focusRequirementNumber/);
console.log('marketing whatsapp escalation ok');
// Compact SMS: one short message, requirement number preserved.
assert.ok(/clip\(row.assignee_name, 20\)/.test(src) && /clip\(row.question \|\| 'يرجى مراجعة الاستفسار', 40\)/.test(src));
assert.equal(r.marketingWhatsappValues({...inquiry,task_name:'ا'.repeat(300)})[1].length,60);
const wf=fs.readFileSync('server/marketing/workflow.ts','utf8');
assert.match(wf,/SINGLE_FILE_KEYS = new Set<string>\(\['snapchat', 'google_my_business'\]\)/);
assert.ok((wf.match(/SINGLE_FILE_PUBLISH_PLATFORMS\.has/g)||[]).length===2,'both preparation and publish-time selection');
// CRM merge: jsonb_build_object parameters need explicit types (Postgres "could not determine data type of parameter $1").
const merge=fs.readFileSync('server/_crm-contact-merges.ts','utf8');
assert.match(merge,/jsonb_build_object\('mergedIntoContactId',\$\{canonical\.id\}::text,'mergeReason',\$\{String\(note\|\|''\)\.slice\(0,1000\)\}::text\)/);
