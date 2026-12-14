import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

// Isolated runtime tests of the ACTUAL CRM lifecycle module. No production DB,
// external services, API keys, or network requests are used.
const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = fs.readFileSync(new URL('../server/_crm-lifecycle.ts', import.meta.url), 'utf8');
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  reportDiagnostics: true,
});
assert.deepEqual((output.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error), []);

const uuid = {
  contact: '22222222-2222-4222-8222-222222222222',
  lead: '11111111-1111-4111-8111-111111111111',
  conversation: '33333333-3333-4333-8333-333333333333',
  request: '44444444-4444-4444-8444-444444444444',
  cashOwner: '55555555-5555-4555-8555-555555555555',
  financeOwner: '66666666-6666-4666-8666-666666666666',
};

function harness({ initialService = 'cash', customerStatus = 'مؤهل', initialRequest = true, initialLead = true, previousClosed = false, previousStatus = customerStatus, closedAt = "2026-11-28T10:00:00Z", failOnRequest = false, orphanRequest = false, recovery = false, recoverable = false, noOwner = false } = {}) {
  let state = {
    lead: initialLead ? {
      id: uuid.lead, contact_id: uuid.contact, status_label: customerStatus,
      status_code: 'qualified', source_code: 'other_website', source_name: 'السوق المفتوح', platform_code: 'other_website',
      source_history: [], registered_at: '2026-10-01T00:00:00Z', created_at: '2026-10-01T00:00:00Z',
      service_key: initialService, department_code: initialService === 'finance' ? 'finance_sales' : 'cash_sales',
      assigned_to: initialService === 'finance' ? uuid.financeOwner : uuid.cashOwner,
      current_request_id: initialRequest ? uuid.request : null, is_deleted: false,
    } : null,
    conversation: { id: uuid.conversation, contact_id: uuid.contact, lead_id: initialLead ? uuid.lead : null,
      service_request_id: initialRequest ? uuid.request : null, channel_code: 'facebook',
      display_name: 'العميل', primary_phone: '0505050000', primary_phone_normalized: '966505050000', unread_count: 0 },
    requests: initialRequest ? [{ id: uuid.request, lead_id: uuid.lead, contact_id: uuid.contact,
      service_key: initialService, status_label: customerStatus, department_code: initialService === 'finance' ? 'finance_sales' : 'cash_sales',
      branch_code: 'hall', source_code: 'other_website', request_state: 'open',
      assigned_to: initialService === 'finance' ? uuid.financeOwner : uuid.cashOwner,
      assigned_name: 'المندوب القديم', call_center_assigned_to: null }] : [],
    events: [], ownership: [], allocationWrites: 0,
  };
  if (previousClosed) state.requests.push({id:uuid.request,lead_id:uuid.lead,contact_id:uuid.contact,
    service_key:initialService,department_code:initialService==='finance'?'finance_sales':'cash_sales',
    branch_code:'hall',status_label:previousStatus,request_state:'closed',closed_at:closedAt,
    assigned_to:initialService==='finance'?uuid.financeOwner:uuid.cashOwner,metadata:{eventKey:'previous-event'}});
  if (orphanRequest) state.requests.push({ id: uuid.request, lead_id: "99999999-9999-4999-8999-999999999999", contact_id: uuid.contact, request_state: "open", deletedLead: true });
  if (recovery && state.lead) Object.assign(state.lead, {service_key:"cash",department_code:"cash_sales",payment_type:"كاش",status_label:"عميل جديد",status_code:null,assigned_to:null,current_request_id:null,source_code:"facebook",source_name:"facebook",extra_data:{contactModel:true}});
  let txActive = false;
  let sqlWrites = 0, activeLocks = 0, maximumLocks = 0, lockedKeys = [];
  const lockQueues = new Map();

  async function sql(strings, ...values) {
    const q = strings.join('?').replace(/\s+/g, ' ').trim().toLowerCase();
    if (q === 'for update of l' || q === '') return {fragment:q};
    if (q.includes('join integrations.inbound_events e')) {
      assert.match(q, /l\.created_at>=e\.received_at/);
      assert.match(q, /not exists\(select 1 from crm.service_requests r where r.lead_id=l.id\)/);
      assert.match(q, /not exists\(select 1 from crm.ownership_events/);
      assert.match(q, /not exists\(select 1 from crm.sales_transactions/);
      assert.match(q, /c.metadata->>'lasteventid'=/);
      return recoverable ? [{id:uuid.lead}] : [];
    }
    if (q.startsWith("update crm.service_requests r set request_state='closed'")) {
      assert.equal(txActive,true); assert.match(q,/l.is_deleted=true/);
      for(const row of state.requests) if(row.deletedLead && row.request_state==='open') row.request_state='closed';
      return [];
    }
    const val = index => values[index];
    if (q.startsWith('select contact_id::text from crm.leads')) return state.lead ? [{contact_id:state.lead.contact_id}] : [];
    if (q.includes('from crm.crm_runtime_settings')) return [{closed_statuses:{cash:['تم البيع'],finance:['تم البيع'],service:['تم الانتهاء']}}];
    if (q.startsWith('select *,id::text,current_request_id::text from crm.leads')) return state.lead ? [{...state.lead}] : [];
    if (q.startsWith('select *,id::text from crm.service_requests')) return state.requests.filter(r=>r.id===values[0] && r.request_state==='open');
    if (q.startsWith('update crm.leads set current_request_id=null')) { state.lead.current_request_id=null;return []; }
    if (q.includes('from crm.conversations c join crm.contacts ct')) return [{ ...state.conversation }];
    if (q.includes('from crm.leads') && q.includes('where contact_id=') && !q.startsWith('update')) return state.lead ? [{ ...state.lead }] : [];
    if (q.startsWith('select status_label,source_code,source_name,source_history,registered_at,created_at from crm.leads')) return state.lead ? [{ ...state.lead }] : [];
    if (q.startsWith('insert into crm.leads')) {
      assert.equal(txActive,true,'Lead must be created inside the same transaction as its request');
      if (state.lead) throw Error('Duplicate insert of existing lead');
      state.lead = { id: uuid.lead, contact_id: uuid.contact, status_label: 'عميل جديد', status_code: null,
        source_code: val(4), source_name: val(5), platform_code: val(6), source_history: val(7),
        service_key:val(8), department_code:val(9), payment_type:val(10),
        assigned_to: null, current_request_id: null, is_deleted: false };
      return [{ ...state.lead }];
    }
    if (q.startsWith('update crm.service_requests set request_state=\'closed\'')) {
      sqlWrites++;
      const row = state.requests.find(r => r.id === val(values.length - 1) && r.request_state === 'open');
      if (!row) return [];
      row.request_state = 'closed';row.status_label=values[0];row.closed_at='2026-11-29T09:00:00Z';
      return [{ ...row }];
    }
    if (q.startsWith('insert into crm.service_requests')) {
      sqlWrites++;
      if (failOnRequest) throw Error('Simulated request insert failure');
      if(state.requests.some(r=>r.request_state==='open')) throw Error('crm_service_requests_one_open_per_contact');
      const request = { id: `77777777-7777-4777-8777-${String(state.requests.length + 1).padStart(12, '0')}`,
        contact_id: uuid.contact, lead_id: uuid.lead, conversation_id: uuid.conversation,
        service_key: val(3), department_code: val(4), branch_code: val(5), status_label: 'عميل جديد', request_state: 'open',
        source_code: val(6), classification_method: val(7), assigned_to: val(8), call_center_assigned_to: val(9) };
      state.requests.push(request);
      return [{ ...request }];
    }
    if (q.startsWith("update crm.leads set status_label='عميل جديد'")) {
      assert.equal(txActive,true);
      Object.assign(state.lead,{status_label:'عميل جديد',status_code:null,follow_up_at:null});
      return [];
    }
    if (q.startsWith('update crm.leads set')) {
      sqlWrites++;
      // The customer status is deliberately never writable during classification.
      assert.doesNotMatch(q, /\bstatus_label\s*=|\bstatus_code\s*=/);
      assert.match(q, /source_code=coalesce\(nullif\(source_code,''\),\?\)/);
      state.lead = { ...state.lead,
        current_request_id: val(1), service_key: val(2), department_code: val(3), branch_code: val(4),
        payment_type: val(5), source_code: state.lead.source_code || val(6),
        source_name: state.lead.source_name || val(7), platform_code: state.lead.platform_code || val(8),
        source_history: val(9), assigned_to: val(10), call_center_assigned_to: val(11),
      };
      return [];
    }
    if (q.startsWith('update crm.conversations c set') || q.includes('service_request_id=null,')) { state.conversation.service_request_id=null; return []; }
    if (q.startsWith('update crm.conversations set')) {
      sqlWrites++;
      // The non-explicit reuse branch begins with service_request_id; the creation
      // branch begins with lead_id; same-service reuse begins with service_request_id.
      if (q.includes('classification_state=\'classified\'')) {
        const nextRequestId = q.startsWith('update crm.conversations set service_request_id') ? val(0) : val(1);
        const nextLeadId = q.startsWith('update crm.conversations set service_request_id') ? val(1) : val(0);
        state.conversation.service_request_id = nextRequestId;
        state.conversation.lead_id = nextLeadId;
      }
      return [];
    }
    if (q.startsWith('insert into crm.lead_events')) {
      sqlWrites++;
      const eventType = q.includes('service_request_reclassified') ? 'service_request_reclassified' : 'service_request_created';
      const status = val(2);
      // historical new_status cannot be the new request status for existing leads
      assert.equal(status, state.lead.status_label);
      if (eventType === 'service_request_reclassified') assert.equal(val(2), state.lead.status_label);
      state.events.push({ type: eventType, status });
      return [];
    }
    if (q.startsWith('insert into crm.ownership_events')) { state.ownership.push(q); return []; }
    if (q.startsWith('select') && q.includes('from crm.service_requests')) {
      if (q.includes("order by (r.request_state='open')")) return state.requests.filter(r=>!r.deletedLead).sort((a,b)=>Number(b.request_state==='open')-Number(a.request_state==='open')).slice(0,1);
      return state.requests.filter(r => r.request_state === 'open' && !r.deletedLead);
    }
    throw Error(`Unmocked SQL: ${q.slice(0, 280)}`);
  }
  sql.json = value => value;
  sql.begin = async (callback) => {
    const backup = structuredClone(state);
    txActive=true;
    try { return await callback(sql); }
    catch (error) { state = backup; throw error; }
    finally {txActive=false;}
  };

  const lock = async (key, work) => {
    lockedKeys.push(key);
    const previous = lockQueues.get(key) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    lockQueues.set(key, previous.then(() => current));
    await previous;
    activeLocks++;
    maximumLocks = Math.max(maximumLocks, activeLocks);
    try { return await work(); }
    finally { activeLocks--; release(); }
  };
  const serviceOwner = (service) => service === 'finance' ? uuid.financeOwner : uuid.cashOwner;
  const dependencies = {
    './_crm-utils.js': {
      clean: v => String(v ?? '').trim(),
      departmentKey: v => String(v || '').includes('finance') ? 'finance' : String(v || '').includes('service') ? 'service' : 'cash',
      departmentCodeFromKey: v => v === 'finance' ? 'finance_sales' : v === 'service' ? 'customer_service' : 'cash_sales',
      branchForDepartment: () => 'hall',
      chooseAssignment: async (service) => ({ assignedTo: serviceOwner(service), assignedName: 'المندوب', branchCode: 'hall' }),
      chooseSheetImportAssignment: async (service,_source,transaction) => {
        assert.equal(transaction,sql);assert.equal(txActive,true);state.allocationWrites++;
        return { assignedTo:noOwner?null:serviceOwner(service), assignedName:'المندوب',branchCode:'hall' };
      },
      chooseFinanceImportAssignment: async () => ({ assignedTo: uuid.financeOwner, assignedName: 'التمويل', branchCode: 'hall' }),
      chooseCallCenterAssignment: async () => ({ assignedTo: null, assignedName: '' }),
      resolveSourceName: async (source) => source,
      normalizePhone: v => String(v || ''),
      appendCrmSourceHistory: (value, code, name, at) => {
        const history = Array.isArray(value) ? [...value] : [];
        if (!history.some(x => (x.sourceCode || x.source) === code)) history.push({ source: code, sourceCode: code, sourceName: name, at });
        return history;
      },
    },
    './_db.js': { getSql: () => sql, withDatabaseAdvisoryLock: lock },
    // CRM contact merging owns its schema. This isolated lifecycle test must never
    // run schema setup or open a real database connection.
    './_crm-contact-merges.js': { ensureCrmContactMergeSchema: async () => {
      throw new Error('Unexpected contact-merge schema setup during service classification');
    } },
    './_crm-auto-template.js': { dispatchAutomaticEntryTemplate: async () => ({ skipped: true }) },
    'node:crypto': require('node:crypto'),
  };
  const module = { exports: {} };
  new Function('require', 'module', 'exports', output.outputText)((name) => {
    if (!Object.hasOwn(dependencies, name)) throw Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  }, module, module.exports);
  // Database lookups are intercepted so there is no dependency on the real schema.
  // The module uses its own named export findOpenServiceRequest, so its SQL
  // lookup must also be modeled with a query rule above (already included).
  return { classify: module.exports.classifyConversationService, close: module.exports.closeCurrentServiceRequest, snapshot: () => structuredClone(state), metrics: () => ({ sqlWrites, maximumLocks, lockedKeys }) };
}

const input = (serviceKey, method = 'customer_service_selection') => ({
  conversationId: uuid.conversation, serviceKey, sourceCode: 'facebook', classificationMethod: method,
  skipAutomaticTemplate: true, assignCallCenter: false, eventKey: `test:${method}:${serviceKey}`, eventOccurredAt:'2026-11-29T10:00:00Z',
});

// Active requests cannot be closed or reclassified by incoming choices, even
// if the lead status looks final: actual closed request is mandatory.
let blockedCases=0;
for(const status of ['عميل جديد','مؤجل','لم يتم الرد','مؤهل','تم رفع الطلب الى جهة التمويل','غير مؤهل','تم البيع']) {
  for(const method of ['customer_service_selection','automation_flow','source_mapping','manual','lead_import']) {
    const h=harness({initialService:'finance',customerStatus:status});
    const result=await h.classify(input('service',method));
    const state=h.snapshot();
    assert.equal(result.reused,true);assert.equal(result.reclassified,false);
    assert.equal(state.requests.length,1);assert.equal(state.requests[0].request_state,'open');
    assert.equal(state.lead.status_label,status);assert.equal(state.lead.assigned_to,uuid.financeOwner);
    assert.equal(state.lead.service_key,'finance');assert.equal(state.events.length,0);assert.equal(state.ownership.length,0);
    blockedCases++;
  }
}
console.log(`PASS: ${blockedCases} open request cases preserve status, request, department and owner`);

// 2. New social interactions cannot move an existing finance request to cash.
const social = harness({ initialService: 'finance', customerStatus: 'غير مؤهل' });
const socialResult = await social.classify(input('cash', 'meta_post_comment'));
const afterSocial = social.snapshot();
assert.equal(socialResult.reused, true);
assert.equal(socialResult.reclassified, false);
assert.equal(afterSocial.requests.length, 1);
assert.equal(afterSocial.requests[0].request_state, 'open');
assert.equal(afterSocial.lead.service_key, 'finance');
assert.equal(afterSocial.lead.status_label, 'غير مؤهل');
assert.equal(afterSocial.lead.source_code, 'other_website');
assert.equal(afterSocial.events.length, 0);
console.log('PASS: a comment/like/source mapping cannot reclassify a finance customer into cash');

// Real closure is required; only the latest closed terminal request permits a
// new request, including same-service return. History and customer ID survive.
for (const status of ['غير مؤهل','تم البيع']) {
  for (const service of ['cash','finance','service']) {
    const h=harness({initialRequest:false,previousClosed:true,previousStatus:status,customerStatus:status});
    const result=await h.classify(input(service,'lead_import'));
    const state=h.snapshot();
    assert.equal(result.returning,true);assert.equal(result.reused,false);
    assert.equal(state.requests.length,2);assert.equal(state.requests[0].request_state,'closed');
    assert.equal(state.requests[0].status_label,status);assert.equal(state.requests[0].assigned_to,uuid.cashOwner);
    assert.equal(state.requests[1].status_label,'عميل جديد');assert.equal(state.lead.status_label,'عميل جديد');
    assert.equal(state.lead.id,uuid.lead);assert.equal(state.lead.source_code,'other_website');
    assert.equal(state.lead.current_request_id,state.requests[1].id);
  }
}
for (const status of ['مؤجل','عميل جديد','مؤهل','تم الانتهاء']) {
  const h=harness({initialRequest:false,previousClosed:true,previousStatus:status,customerStatus:status});
  const result=await h.classify(input('finance','customer_service_selection'));
  assert.equal(result.blocked,true);assert.equal(h.snapshot().requests.length,1);assert.equal(h.snapshot().lead.assigned_to,uuid.cashOwner);
}
for (const arrival of [{eventOccurredAt:'2026-11-27T10:00:00Z'},{eventOccurredAt:'2026-11-28T10:00:00Z'},{eventKey:'previous-event'}]) {
  const h=harness({initialRequest:false,previousClosed:true,previousStatus:'غير مؤهل'});
  const result=await h.classify({...input('finance'),...arrival});assert.equal(result.blocked,true);assert.equal(h.snapshot().requests.length,1);
}
const legacy=harness({initialRequest:false,customerStatus:'مؤجل'});
assert.equal((await legacy.classify(input('finance'))).blocked,true);
assert.equal(legacy.snapshot().requests.length,0);
console.log('PASS: 6 genuine terminal returns; 4 non-terminal closures, 3 stale/replayed arrivals and missing legacy request blocked');

// 4. New customer starts as new with the usual distribution and source.
const fresh = harness({ initialRequest: false, initialLead: false });
await fresh.classify(input('cash', 'lead_import'));
assert.equal(fresh.snapshot().lead.status_label, 'عميل جديد');
assert.equal(fresh.snapshot().lead.source_code, 'facebook');
assert.equal(fresh.snapshot().requests[0].status_label, 'عميل جديد');
console.log('PASS: genuinely new customers still start at عميل جديد with original intake source');

// 5. Same-service selection reuses the same request without status changes.
const same = harness();
const sameResult = await same.classify(input('cash'));
assert.equal(sameResult.reused, true);
assert.equal(same.snapshot().requests.length, 1);
assert.equal(same.snapshot().lead.status_label, 'مؤهل');
assert.equal(same.snapshot().lead.assigned_to, uuid.cashOwner);
console.log('PASS: selecting the same service reuses the active request');

// 6. Rollback protects the original open request on a failed insertion.
const failing = harness({ initialRequest:false, previousClosed:true, previousStatus:'غير مؤهل',customerStatus:'غير مؤهل',failOnRequest: true });
await assert.rejects(failing.classify(input('finance')), /Simulated request insert failure/);
assert.equal(failing.snapshot().requests[0].request_state, 'closed');
assert.equal(failing.snapshot().requests.length, 1);
assert.equal(failing.snapshot().lead.status_label, 'غير مؤهل');
assert.equal(failing.snapshot().events.length, 0);
console.log('PASS: failed new request insertion keeps the previous final request and customer unchanged');

// 7. Concurrent selections for a contact use the same advisory-lock key.
const concurrent = harness({initialRequest:false,previousClosed:true,previousStatus:'تم البيع',customerStatus:'تم البيع'});
await Promise.all([concurrent.classify(input('finance')), concurrent.classify(input('finance'))]);
assert.equal(concurrent.metrics().maximumLocks, 1);
assert.equal(new Set(concurrent.metrics().lockedKeys).size, 1);
assert.equal(concurrent.snapshot().requests.filter(r => r.request_state === 'open').length, 1);
assert.equal(concurrent.snapshot().requests.length,2);
console.log('PASS: simultaneous service selections serialize per contact and keep one open request');

// 8. Reproduce a soft-deleted lead leaving an open request, exactly as in 23505.
const formInput = {...input('finance','lead_import'),marketingFormImportRouting:true, eventKey:'marketing-form:test'};
const orphan = harness({initialRequest:false,initialLead:false,orphanRequest:true});
await orphan.classify(formInput);
assert.equal(orphan.snapshot().requests[0].request_state,'closed');
assert.equal(orphan.snapshot().requests.filter(r=>r.request_state==='open').length,1);
assert.equal(orphan.snapshot().lead.department_code,'finance_sales');
assert.equal(orphan.snapshot().lead.payment_type,'تمويل');
assert.equal(orphan.snapshot().lead.assigned_to,uuid.financeOwner);
assert.equal(orphan.snapshot().allocationWrites,1);
console.log('PASS: orphan request closed and one new assigned finance lead committed');
// 9. If insertion or assignment fails, no placeholder or allocation is left behind.
for(const options of [{failOnRequest:true},{noOwner:true}]) {
  const h=harness({initialRequest:false,initialLead:false,orphanRequest:true,...options});
  await assert.rejects(h.classify(formInput));
  assert.equal(h.snapshot().lead,null);
  assert.equal(h.snapshot().requests[0].request_state,'open');
  assert.equal(h.snapshot().allocationWrites,0);
}
console.log('PASS: failed form request and missing owner both roll back new customer, old request closure and allocation');
// 10. Repair only a proven partial record, never a real cash customer.
const repair=harness({initialRequest:false,initialLead:true,orphanRequest:true,recovery:true,recoverable:true});
await repair.classify({...formInput,recoverMarketingFormLeadId:uuid.lead});
assert.equal(repair.snapshot().lead.id,uuid.lead);
assert.equal(repair.snapshot().lead.department_code,'finance_sales');
assert.equal(repair.snapshot().lead.assigned_to,uuid.financeOwner);
assert.equal(repair.snapshot().requests.filter(r=>r.request_state==='open').length,1);
const unsafe=harness({initialRequest:false,initialLead:true,recovery:true,recoverable:false});
await assert.rejects(unsafe.classify({...formInput,recoverMarketingFormLeadId:uuid.lead}),/سجل العميل تغيّر/);
assert.equal(unsafe.snapshot().lead.department_code,'cash_sales');
assert.equal(unsafe.snapshot().allocationWrites,0);
const realCash=harness({initialRequest:true,initialLead:true});
assert.equal((await realCash.classify(formInput)).reused,true);
assert.equal(realCash.snapshot().lead.department_code,'cash_sales');
assert.equal(realCash.snapshot().allocationWrites,0);
console.log('PASS: exact partial record repaired; unproven records and real cash requests preserved');

// A normal status save may close only the appropriate terminal request. The
// lifecycle helper never changes a normal/non-final customer status itself.
for (const service of ['cash','finance']) {
  for (const status of ['عميل جديد','مؤجل','مؤهل','لم يتم الرد','تم البيع','غير مؤهل']) {
    const h=harness({initialService:service,customerStatus:status});
    const terminal=['تم البيع','غير مؤهل'].includes(status);
    const result=await h.close({leadId:uuid.lead,statusLabel:status,expectedRequestId:uuid.request});
    const state=h.snapshot();
    assert.equal(result.closed,terminal);assert.equal(state.lead.status_label,status);
    assert.equal(state.requests[0].request_state,terminal?'closed':'open');
    assert.equal(state.lead.current_request_id,terminal?null:uuid.request);
    assert.equal(state.requests.length,1);
    assert.equal(state.lead.assigned_to,service==='finance'?uuid.financeOwner:uuid.cashOwner);
  }
}
const mismatch=harness({customerStatus:'مؤجل'});
assert.equal((await mismatch.close({leadId:uuid.lead,statusLabel:'غير مؤهل',expectedRequestId:uuid.request})).closed,false);
const wrong=harness({customerStatus:'غير مؤهل'});
assert.equal((await wrong.close({leadId:uuid.lead,statusLabel:'غير مؤهل',expectedRequestId:'other'})).closed,false);
console.log('PASS: 12 ordinary status/closure cases plus mismatched status and changed request rejected; closure never creates a request');
