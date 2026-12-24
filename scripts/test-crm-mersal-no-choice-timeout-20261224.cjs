const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname,'..');
const read = p=>fs.readFileSync(path.join(root,p),'utf8');
const processor=read('server/_integration-processor.ts');
const engine=read('server/_crm-inbox-agent-engine.ts');
const lifecycle=read('server/_crm-lifecycle.ts');
function compile(text,name='test.ts') {
  const c=ts.transpileModule(text,{fileName:name,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.equal((c.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,name);
  return c.outputText;
}
for(const [name,src] of [['processor.ts',processor],['engine.ts',engine],['lifecycle.ts',lifecycle]]) compile(src,name);

const marker=processor.match(/  if \(!existingMessage && direction === "in" && routeSource === "whatsapp"[\s\S]*?(?=\n  const serviceSelectionOccurredAt)/)?.[0];
assert.ok(marker);
async function checkMarker(overrides={}) {
  let count=0,query='';
  const vars={existingMessage:null,direction:'in',routeSource:'whatsapp',source:'whatsapp',
    payload:{entryFlowProvider:'mersal',providerEntryFlowHandled:true},knownService:'',explicitServiceSelection:false,
    matchedLead:null,openRequest:null,conversation:{id:'conv'},
    sql:async parts=>{count++;query=parts.join('?')},clean:v=>String(v??'').trim(),
    first:(...values)=>values.find(Boolean)||'',bool:v=>v===true};
  Object.assign(vars,overrides);
  await vm.runInNewContext('(async()=>{'+marker+'})()',vars);
  return {count,query};
}
const gate=lifecycle.match(/    if \(input\.mersalNoSelectionTimeout\) \{[\s\S]*?(?=\n    \/\/ All intake paths)/)?.[0];
assert.ok(gate);
const fresh={pending_at:'2026-12-24T12:00:00Z',classification_state:'new',assigned_to:null,
  lead_id:null,service_request_id:null,explicit_choice:false,automation_choice:false,has_lead:false,has_request:false};
async function gateResult({pending=fresh,existing=null,serviceKey='finance',existingServiceKey='finance'}={}) {
  const fn=compile('async function check(){'+gate+'\nreturn {allowed:true};} check();');
  return vm.runInNewContext(fn,{input:{mersalNoSelectionTimeout:true,conversationId:'conv'},conversation:{contact_id:'contact'},
    serviceKey,existingServiceKey,existing,clean:v=>String(v??'').trim(),sql:async()=>pending?[pending]:[],Date,Boolean});
}

const candidate={id:'11111111-1111-4111-8111-111111111111',customer_name:'Test',channel_code:'whatsapp',
  pending_at:'2026-12-24T12:00:00Z',last_customer_message_at:'2026-12-24T12:00:00Z'};
function bed({queue=[candidate],claim=true,classification,phone='966500000000',noRule=false,logged=false}={}) {
  const calls=[],selected=[],alerts=[],logs=[];
  const settings={enabled:true,auto_classify_started_at:'2026-12-23T00:00:00Z',auto_assign_minutes:2,engine_v2:true,unassigned_alert_phone:phone};
  const sql=async(parts,...params)=>{
    const q=parts.join(' ? ').replace(/\s+/g,' ').trim();calls.push({q,params});
    if(q.includes('select * from crm.inbox_agent_settings where id='))return [settings];
    if(q.includes('select engine_v2 from crm.inbox_agent_settings'))return [{engine_v2:true}];
    if(q.includes('order by coalesce(c.metadata->>\'mersalNoSelectionAttemptAt\'')) return queue;
    if(q.includes("jsonb_build_object('mersalNoSelectionAttemptAt'"))return claim?[{id:candidate.id}]:[];
    if(q.includes('select c.id::text from crm.conversations c')&&q.includes('auto_assignment_unavailable'))return logged?[]:[{id:candidate.id}];
    if(q.includes('insert into crm.inbox_agent_logs')){logs.push(params);return []}
    return [];
  };
  sql.json=x=>x;
  const imports={
    './_db.js':{getSql:()=>sql,tryWithDatabaseAdvisoryLock:async()=>{throw Error('unexpected generic route')}},
    './_crm-utils.js':{clean:v=>String(v??'').trim(),normalizePhone:v=>String(v??''),sourceLabel:v=>v,chooseAssignment:async()=>{throw Error('must use canonical lifecycle only')}},
    './_crm-messaging.js':{deliverConversationMessage:async()=>{},deliverDirectWhatsapp:async x=>{alerts.push(x)}},
    './_crm-lifecycle.js':{findLatestServiceRequest:async()=>null,canStartNewServiceRequest:()=>false,classifyConversationService:async input=>{
      selected.push(input);
      if(noRule)throw Error('تعذر توزيع عميل واتساب على مندوب تمويل نشط حسب قواعد CRM');
      return classification||{leadId:'lead',request:{id:'request',service_key:'finance',assigned_to:'sales-1',branch_code:'hall'}};
    }},
    'node:crypto':{randomUUID:()=>candidate.id}
  };
  const m={exports:{}};
  vm.runInNewContext(compile(engine),{module:m,exports:m.exports,require:n=>{assert.ok(n in imports,n);return imports[n]},Date,Number,String,Math,Boolean,Set,Map,Error,process,console:{error(){},info(){}}});
  return {run:()=>m.exports.runAutoAssign(),calls,selected,alerts,logs};
}
(async()=>{
  const marked=await checkMarker();assert.equal(marked.count,1);
  assert.match(marked.query,/and c\.assigned_to is null and c\.lead_id is null and c\.service_request_id is null/);
  assert.match(marked.query,/not exists\(select 1 from crm\.service_requests/);
  for(const o of [{existingMessage:{}},{direction:'out'},{source:'facebook'},{routeSource:'facebook'},
    {knownService:'cash'},{explicitServiceSelection:true},{matchedLead:{}},{openRequest:{}},
    {payload:{entryFlowProvider:'other',providerEntryFlowHandled:true}},{payload:{entryFlowProvider:'mersal'}}])
    assert.equal((await checkMarker(o)).count,0,JSON.stringify(o));
  assert.equal((await gateResult()).allowed,true);
  for(const p of [{assigned_to:'rep'},{explicit_choice:true},{automation_choice:true},{has_lead:true},
    {has_request:true},{lead_id:'old-lead'},{pending_at:null},{classification_state:'closed'}])
    assert.equal((await gateResult({pending:{...fresh,...p}})).blocked,true,JSON.stringify(p));
  assert.equal((await gateResult({pending:null})).blocked,true);
  assert.equal((await gateResult({serviceKey:'cash'})).blocked,true);
  const pending={...fresh,classification_state:'classified',lead_id:'lead',service_request_id:'request',has_lead:true,has_request:true};
  const existing={id:'request',lead_id:'lead',opened_at:'2026-12-24T12:01:00Z',assigned_to:null,classification_method:'mersal_no_selection_timeout'};
  assert.equal((await gateResult({pending,existing})).allowed,true);
  for(const r of [{assigned_to:'old-rep'},{classification_method:'customer_service_selection'},{opened_at:'2026-12-20T12:01:00Z'},{id:'different'}])
    assert.equal((await gateResult({pending,existing:{...existing,...r}})).blocked,true);
  assert.equal((await gateResult({pending:{...pending,lead_assigned_to:'old-rep'},existing})).blocked,true);
  assert.equal((await gateResult({pending,existing,existingServiceKey:'cash'})).blocked,true);
  let t=bed(),out=await t.run();
  assert.equal(out.assigned,1);assert.equal(out.failed,0);assert.equal(t.selected.length,1);
  const input=t.selected[0];assert.equal(input.serviceKey,'finance');assert.equal(input.sourceCode,'whatsapp');
  assert.equal(input.requirePrimaryAssignment,true);assert.equal(input.mersalNoSelectionTimeout,true);
  assert.equal(input.skipAutomaticTemplate,true);assert.equal(input.assignmentOverride,undefined);
  const q=t.calls.find(x=>x.q.includes("order by coalesce(c.metadata->>'mersalNoSelectionAttemptAt'"));
  assert.ok(q);assert.ok(q.params.includes(2));assert.match(q.q,/mersalNoSelectionPendingAt'\)::timestamptz <= now\(\)/);
  assert.match(q.q,/not exists\(select 1 from crm\.service_selection_state/);
  assert.match(q.q,/not exists\(select 1 from crm\.automation_sessions/);
  assert.ok(t.calls.some(x=>x.q.includes("where c.service_request_id is null")&&x.q.includes("c.metadata->>'mersalNoSelectionPendingAt' is null")));
  assert.ok(t.calls.some(x=>x.q.includes("status='completed'")&&x.q.includes("selected_choice_id is null")));
  t=bed({queue:[]});out=await t.run();assert.equal(out.assigned,0);assert.equal(t.selected.length,0);
  t=bed({claim:false});out=await t.run();assert.equal(out.skipped,1);assert.equal(t.selected.length,0);
  t=bed({classification:{blocked:true,request:null}});out=await t.run();assert.equal(out.skipped,1);assert.equal(out.assigned,0);
  t=bed({classification:{request:{service_key:'finance',assigned_to:null}}});out=await t.run();assert.equal(out.failed,1);assert.equal(out.assigned,0);
  t=bed({noRule:true});out=await t.run();assert.equal(out.failed,1);assert.equal(out.assigned,0);assert.equal(t.alerts.length,1);
  t=bed({noRule:true,logged:true});out=await t.run();assert.equal(out.failed,1);assert.equal(t.alerts.length,0);
  t=bed({noRule:true,phone:''});out=await t.run();assert.equal(out.failed,1);assert.equal(t.alerts.length,0);
  console.log('PASS: new Mersal inbound marker, duplicate/old/explicit guards, finance-only timed intake, fresh unassigned finance repair, assignment acknowledgement and alert behavior');
})().catch(e=>{console.error(e);process.exitCode=1});
