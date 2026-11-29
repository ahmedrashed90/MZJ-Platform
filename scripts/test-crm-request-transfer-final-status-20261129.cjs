const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
let ts; try { ts = require('typescript'); } catch { ts = require(path.join(require('node:child_process').execFileSync('npm',['root','-g'],{encoding:'utf8'}).trim(),'typescript')); }
const root = path.resolve(__dirname,'..');
const read = p => fs.readFileSync(path.join(root,p),'utf8');
const lifecycle = read('server/_crm-lifecycle.ts');
const policy = read('shared/crm-service-transfer.ts');
const policyModule = { exports: {} };
function compile(source, name) {
  const result = ts.transpileModule(source,{ fileName: name, reportDiagnostics:true, compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS} });
  assert.equal((result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,name);
  return result.outputText;
}
vm.runInNewContext(compile(policy,'policy.ts'),{exports:policyModule.exports});
const {canTransferServiceRequest,SERVICE_TRANSFER_FINAL_STATUSES} = policyModule.exports;
const forbidden = ['عميل جديد','مؤجل','لم يتم الرد','مؤهل - طلب ارسال الاوراق','تم رفع الطلب الى جهة التمويل','تم الانتهاء','ملغي','غير مؤهل مبدئيًا',null,''];
const allowed = ['تم البيع','غير مؤهل'];
for(const status of forbidden) assert.equal(canTransferServiceRequest(status),false,String(status));
for(const status of allowed) assert.equal(canTransferServiceRequest(status),true,status);
assert.equal(canTransferServiceRequest(' غير مؤهل '),true);
const source = lifecycle.slice(lifecycle.indexOf('export async function classifyConversationService('),lifecycle.indexOf('export async function syncLeadConversationContext('));
const compiled = compile(source,'classify.ts');
async function simulate({status,requested='service',method='customer_service_selection',existing=true,marketingFormImportRouting=false,race=false}) {
  const request={id:'old-request',lead_id:'lead',contact_id:'contact',service_key:'finance',department_code:'finance_sales',branch_code:'hall',assigned_to:'old-agent',call_center_assigned_to:'old-cc',status_label:status,source_code:'snapchat_lead',request_state:'open'};
  const queries=[];let assigned=0,transactions=0,templates=0;
  const sql=async(strings,...values)=>{
    const q=strings.join('?');queries.push({q,values});
    if(q.includes('from crm.conversations c join crm.contacts'))return [{id:'conversation',contact_id:'contact',channel_code:'whatsapp',unread_count:0}];
    if(q.includes('select status_label,source_code'))return [{status_label:'تم البيع',source_code:'snapchat_lead',source_name:'Snapchat',source_history:[]}];
    if(q.includes("update crm.service_requests set request_state='closed'"))return race?[]:[{id:'old-request'}];
    if(q.includes('insert into crm.service_requests('))return [{id:'new-request',lead_id:'lead',service_key:requested,assigned_to:'new-agent',status_label:'عميل جديد'}];
    return [];
  };
  sql.begin=async fn=>{transactions++;return fn(sql)};
  sql.json=v=>v;
  const exports={};
  const context={exports,canTransferServiceRequest,SERVICE_TRANSFER_FINAL_STATUSES,getSql:()=>sql,departmentKey:v=>v,
    withDatabaseAdvisoryLock:async(k,fn)=>fn(),findOpenServiceRequest:async()=>existing?request:null,
    clean:v=>String(v??'').trim(),resolveSourceName:async v=>v,departmentCodeFromKey:v=>v==='finance'?'finance_sales':v==='cash'?'cash_sales':'customer_service',branchForDepartment:v=>v==='service'?'customer_service':'hall',
    chooseAssignment:async()=>{assigned++;return {assignedTo:'new-agent',assignedName:'New',branchCode:'customer_service'}},chooseCallCenterAssignment:async()=>({assignedTo:null,assignedName:''}),
    ensureLeadForContact:async()=>({id:'lead'}),appendCrmSourceHistory:(history)=>history||[],recordOwnershipEvent:async()=>{},dispatchAutomaticEntryTemplate:async()=>{templates++;return {sent:true}}};
  vm.runInNewContext(compiled,context);
  let result,error;try{result=await exports.classifyConversationService({conversationId:'conversation',serviceKey:requested,classificationMethod:method,marketingFormImportRouting})}catch(e){error=e;}
  return {result,error,queries,assigned,transactions,templates};
}
(async()=>{
  for(const status of forbidden){
    for(const method of ['customer_service_selection','automation_flow','manual']){
      const r=await simulate({status,method});
      assert.ifError(r.error);assert.equal(r.result.transferBlocked,true);assert.equal(r.result.request.id,'old-request');assert.equal(r.result.request.assigned_to,'old-agent');assert.equal(r.result.request.branch_code,'hall');assert.equal(r.result.reused,true);assert.equal(r.assigned,0);assert.equal(r.transactions,0);assert.equal(r.templates,0);assert.equal(r.queries.length,2);assert.match(r.queries[1].q,/update crm.conversations set service_request_id/);
    }
  }
  for(const status of allowed){const r=await simulate({status});assert.ifError(r.error);assert.equal(r.result.reclassified,true);assert.equal(r.result.request.id,'new-request');assert.equal(r.result.request.status_label,'عميل جديد');assert.equal(r.transactions,1);assert.ok(r.queries.some(q=>q.q.includes("trim(coalesce(status_label,''))=any(")));}
  const race=await simulate({status:'غير مؤهل',race:true});assert.ok(race.error);assert.ok(!race.queries.some(q=>q.q.includes('insert into crm.service_requests(')));
  const same=await simulate({status:'مؤجل',requested:'finance'});assert.ifError(same.error);assert.equal(same.result.reused,true);assert.equal(same.assigned,0);
  const fresh=await simulate({existing:false});assert.ifError(fresh.error);assert.equal(fresh.result.request.id,'new-request');
  const implicit=await simulate({status:'غير مؤهل',method:'source_mapping'});assert.ifError(implicit.error);assert.equal(implicit.result.reused,true);assert.equal(implicit.assigned,0);
  const imported=await simulate({status:'غير مؤهل',marketingFormImportRouting:true});assert.ifError(imported.error);assert.equal(imported.result.reused,true);
  for(const file of ['server/_crm-lifecycle.ts','server/_integration-processor.ts','server/_crm-flow-engine.ts','server/crm/leads.ts','server/crm/inbox.ts','server/crm/transfer.ts','server/crm/data-review.ts','shared/crm-service-transfer.ts']) compile(read(file),file);
  assert.match(read('server/crm/leads.ts'),/departmentTransferBlocked\(tx, currentLead, input.departmentCode, true\)/);
  assert.match(read('server/crm/leads.ts'),/status_label=case when \$\{statusChanged\}::boolean then \$\{input.statusLabel\} else status_label end/);
  assert.match(read('server/crm/transfer.ts'),/if \(blockedLeadIds.length\) return/);
  assert.match(read('server/crm/inbox.ts'),/if \(result.transferBlocked\)/);
  assert.match(read('server/_integration-processor.ts'),/direction === "in" && serviceTransferBlocked/);
  assert.match(read('server/_crm-flow-engine.ts'),/if \(classification.transferBlocked\)/);
  console.log('PASS: 30 blocked cases, 2 terminal outcomes, stale-status race, same service, new contact, implicit and form routing; all changed TS files transpile.');
})().catch(e=>{console.error(e);process.exitCode=1});
