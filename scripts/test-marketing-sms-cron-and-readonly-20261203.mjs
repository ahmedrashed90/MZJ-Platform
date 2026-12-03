import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');

const changedFiles = [
  'server/_marketing-sms-reminders.ts', 'server/marketing/sms-settings.ts',
  'server/internal/marketing-sms-tick.ts', 'server/marketing/workflow.ts',
  'src/marketing/components/MarketingSmsSettings.tsx',
];
for (const file of changedFiles) {
  const result = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName:file,reportDiagnostics:true,
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},
  });
  assert.equal(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,file);
}

// Workflow GET is wrapped in SET TRANSACTION READ ONLY, so preparationDetail
// must not update publishing schedule while a user is merely opening a post.
const workflow = fs.readFileSync('server/marketing/workflow.ts','utf8');
const viewDetail = workflow.slice(workflow.indexOf('async function preparationDetail('), workflow.indexOf('async function savePreparation('));
assert.ok(viewDetail.includes('target.publish_options = {'), 'the returned hour can reflect settings');
assert.doesNotMatch(viewDetail,/await\s+sql\s*`\s*(?:update|insert|delete|alter|create)\s/i,
  'GET work_prep cannot write in a read-only transaction');
assert.match(fs.readFileSync('server/_marketing-bulkpublish-settings.ts','utf8'),/const moved = await syncWaitingPublishTimes\(sql, settings\)/,
  'saving BulkPublish settings continues to synchronize pending publishing times');

const ui=fs.readFileSync('src/marketing/components/MarketingSmsSettings.tsx','utf8');
assert.match(ui,/phoneDrafts\[\`\$\{status\}:\$\{rule\.stage\}\`\]/);
assert.doesNotMatch(ui,/onChange=\{event=>change\(status,rule\.stage,\{phones:/,
  'typing a newline must no longer reset textarea text');
assert.match(ui,/action:'run_due'/);

let configured = true;
let pending = {
  item_id:'00000000-0000-0000-0000-000000000007',cycle_key:'inquiry-1',
  item_status:'inquiry',task_no:'TSK-000025',requirement_no:2,task_name:'فيديو اختبار',
  assignee_name:'منفذ تجريبي',question:'استفسار تجريبي',elapsed_minutes:30,
};
let leaseHeld=false;
const queued=[];
const waSent=[];
const reserved=new Set();
let open = true;
let settings=[{status:'inquiry',stage:1,enabled:true,minutes:10,phones:['966501111111']},
  {status:'inquiry',stage:2,enabled:true,minutes:20,phones:['966502222222']},
  {status:'submitted',stage:1,enabled:true,minutes:10,phones:['966503333333']},
  {status:'submitted',stage:2,enabled:false,minutes:20,phones:[]}];
let health = { last_started_at:null,last_finished_at:null,last_state:'never',last_error:null,
  evaluated:0,queued:0,failed:0,active_rules:0};
function sql(strings,...values) {
  const q=strings.join(' ').replace(/\s+/g,' ').toLowerCase();
  if (q.includes('from crm.message_templates')) return Promise.resolve([{id:values[0],content:'مطلوب {{1}} - {{2}} - {{3}} - {{4}}',name:'mkt_alert',language_code:'ar'}]);
  if (q.includes('from marketing.sms_reminder_settings')) return Promise.resolve(settings.map(s=>({...s})));
  if (q.includes('from marketing.sms_reminder_runner_status')) return Promise.resolve([health]);
  if (q.includes('from marketing.work_items i join marketing.work_tasks t')) return Promise.resolve([pending]);
  if (q.includes('select 1 from marketing.work_items i')) return Promise.resolve(open ? [{exists:1}]:[]);
  if (q.includes('insert into marketing.sms_reminder_deliveries(')) {
    const key=values.join('|');
    if (reserved.has(key)) return Promise.resolve([]);
    reserved.add(key);
    return Promise.resolve([{id:'00000000-0000-0000-0000-000000000008'}]);
  }
  if (q.includes('set lease_expires_at=now()')) { if (leaseHeld) return Promise.resolve([]); leaseHeld=true; return Promise.resolve([{id:1}]); }
  if (q.includes('set lease_expires_at=null')) { leaseHeld=false; return Promise.resolve([]); }
  if (q.includes('update marketing.sms_reminder_runner_status')) {
    if (q.includes("last_state='running'")) health={...health,last_state:'running',last_started_at:new Date().toISOString()};
    if (q.includes("last_state='ok'")) health={...health,last_state:'ok',last_finished_at:new Date().toISOString(),evaluated:values[0],queued:values[1],failed:values[2],active_rules:values[3]};
    return Promise.resolve([]);
  }
  return Promise.resolve([]);
}
sql.begin=async work=>work(sql);
const importer = id => {
  if (id === './_db.js') return {getSql:()=>sql,tryWithDatabaseAdvisoryLock:async (_lock,fn)=>({acquired:true,result:await fn()})};
  if (id === './_firebase-sms.js') return {queueFirebaseSms:async data=>{queued.push(data);return {documentId:'doc-'+queued.length};}};
  if (id === './_crm-messaging.js') return {deliverDirectWhatsapp:async data=>{waSent.push(data);return {ok:true};}};
  if (id === './_phone-utils.js') return {normalizePhone:value=>String(value||'')};
  throw Error('Unexpected SMS dependency '+id);
};
const transpiled=ts.transpileModule(fs.readFileSync('server/_marketing-sms-reminders.ts','utf8'),{
  fileName:'server/_marketing-sms-reminders.ts',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
}).outputText;
const exports={};
vm.runInNewContext(transpiled,{exports,require:importer,process:{env:{CRON_SECRET:'present'}},console,Date,Error,Number,String,Object,Array,Set,Map,Math,RegExp},{filename:'server/_marketing-sms-reminders.ts'});
const storedRules=await exports.saveMarketingSmsSettings([
  {status:'inquiry',stage:1,enabled:true,minutes:10,phones:'966501111111\n966504444444'},
  {status:'inquiry',stage:2,enabled:true,minutes:20,phones:'966502222222'},
  {status:'submitted',stage:1,enabled:true,minutes:10,phones:'966503333333'},
  {status:'submitted',stage:2,enabled:false,minutes:20,phones:''},
], '00000000-0000-0000-0000-000000000001');
assert.equal(storedRules[0].phones.join(','),'966501111111,966504444444',
  'each phone on a different line must be saved independently');
let result=await exports.runMarketingSmsReminders();
assert.equal(result.queued,2,'both configured stages send for an unanswered inquiry');
assert.equal(queued.length,2);
assert.ok(queued.every(x=>x.source==='marketing' && x.message.includes('رقم المطلوب: TSK-000025 / 2')));
assert.equal((await exports.readMarketingSmsHealth()).state,'ok');
result=await exports.runMarketingSmsReminders();
assert.equal(result.queued,0,'same cycle cannot send duplicate SMS');
assert.equal(queued.length,2);
open=false;
pending={...pending,cycle_key:'inquiry-2'};
result=await exports.runMarketingSmsReminders();
assert.equal(result.queued,0,'answered inquiries may not send reminders');
open=true;
pending={...pending,item_status:'submitted',cycle_key:'review-1',question:''};
result=await exports.runMarketingSmsReminders();
assert.equal(result.queued,1,'pending reviews use their own active rules');
assert.equal(queued.length,3);
assert.equal(queued[2].phone,'966503333333');
open=false;
pending={...pending,cycle_key:'review-2'};
result=await exports.runMarketingSmsReminders();
assert.equal(result.queued,0,'completed reviews may not send reminders');
// A stuck lease (killed invocation) only blocks until it expires; a live one reports busy.
leaseHeld=true;
assert.equal((await exports.runMarketingSmsReminders()).busy,true,'held lease reports busy without sending');
leaseHeld=false;
// WhatsApp (Mersal template) channel: same cycle/dedup rules, requirement number in {{1}}.
const TPL='11111111-1111-1111-1111-111111111111';
settings=[{status:'inquiry',stage:1,enabled:true,minutes:10,phones:['966501111111'],channel:'whatsapp',templateId:TPL},
  {status:'inquiry',stage:2,enabled:true,minutes:20,phones:['966502222222','966504444444'],channel:'whatsapp',templateId:TPL},
  {status:'submitted',stage:1,enabled:false,minutes:10,phones:[]},{status:'submitted',stage:2,enabled:false,minutes:20,phones:[]}];
pending={...pending,item_status:'inquiry',cycle_key:'inquiry-wa',question:'سؤال\nمتعدد'};
open=true;
const smsBefore=queued.length;
result=await exports.runMarketingSmsReminders();
assert.equal(result.queued,3,'stage 1 to one number, stage 2 to two other numbers');
assert.equal(queued.length,smsBefore,'whatsapp rules never go through SMS+');
assert.equal(waSent.length,3);
assert.equal(waSent[0].text,'مطلوب TSK-000025 / 2 - فيديو اختبار - منفذ تجريبي - سؤال متعدد');
assert.ok(waSent.every(x=>x.template?.name==='mkt_alert' && x.idempotencyKey.startsWith('marketing-wa:')));
result=await exports.runMarketingSmsReminders();
assert.equal(result.queued,0,'whatsapp escalation is not duplicated for the same cycle');
await assert.rejects(()=>exports.saveMarketingSmsSettings(settings.map(r=>({...r,templateId:null,phones:r.phones.join(' ')||'966501111111'})),'00000000-0000-0000-0000-000000000001'),/اختر قالب واتساب/);
assert.ok(ui.includes('الرقم') || ui.includes('أرقام الجوال'));
console.log('PASS: read-only work_prep, multiline recipient drafts, cron heartbeat, two-stage SMS, deduplication, inquiry response and review cancellation');
