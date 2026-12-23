const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const read=(p)=>fs.readFileSync(p,"utf8").replace(/\r\n/g,"\n");
const mod={exports:{}};
new Function("exports","module",ts.transpileModule(read("shared/pbx-cdr.ts"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(mod.exports,mod);
const {readCdrCsv,classifyCdr,batchCdrRows,customerPhone,CDR_COLUMNS,OTHER_EXTENSION}=mod.exports;

assert.equal(customerPhone("0501234567"),"966501234567");
assert.equal(customerPhone("501234567"),"966501234567");
assert.equal(customerPhone("+966501234567"),"966501234567");
for(const bad of ["4007","055036",""]) assert.equal(customerPhone(bad),"");

// [Session, Unique ID, Caller, Callee, Start, Talk, Status, Action, Dest ext]
const t="2027-01-05 10:00:00";
const inbound=(key,answeredBy)=>[
 [key,key,"501111111","+966114819566",t,"60","ANSWERED","DIAL","+966114819566"],
 [key,key,"501111111","7000",t,"10","ANSWERED","IVR[7000]","7000"],
 [key,key,"501111111","6400",t,"0","ANSWERED","RINGGROUP[6400]","6400"],
 [key,key,"501111111","4007",t,answeredBy==="4007"?"50":"0",answeredBy==="4007"?"ANSWERED":"NO ANSWER","RINGGROUP[6400]","4007"],
 [key,key,"501111111","2002",t,answeredBy==="2002"?"40":"0",answeredBy==="2002"?"ANSWERED":"NO ANSWER","RINGGROUP[6400]","2002"],
];
const rows=[
 ...inbound("a","4007"), ...inbound("b","2002"), ...inbound("c",null),
 ["d","d","4007","0502222222",t,"30","ANSWERED","DIAL","trunk_1"],
 ["e","e","4007","0503333333",t,"0","NO ANSWER","DIAL","trunk_1"],
 ["f","f","2002","0503333333",t,"0","NO ANSWER","DIAL","trunk_1"],
 ["g","g","4007","3002",t,"30","ANSWERED","DIAL","3002"],
 ["h","h","501111111","4007",t,"8","ANSWERED","VM","4007"],
];
const calls=classifyCdr(rows,["4007","3002"]);
const by=Object.fromEntries(calls.map((c)=>[c.callKey,c]));
assert.deepEqual([by.a.extension,by.a.direction,by.a.talkSeconds],["4007","in",50]);
assert.deepEqual([by.b.extension,by.b.answered],[OTHER_EXTENSION,true]);
assert.deepEqual([by.c.extension,by.c.direction],["","missed"]);
assert.deepEqual([by.d.extension,by.d.answered,by.d.phone],["4007",true,"966502222222"]);
assert.deepEqual([by.e.answered,by.e.talkSeconds],[false,0]);
assert.ok(!by.f && !by.g,"unanswered unlinked and internal calls are ignored");
assert.equal(by.h.direction,"missed","voicemail is not an answer");
assert.equal(by.a.startedAt,"2027-01-05T10:00:00+03:00");

// CSV: header order independent, quoted commas and doubled quotes.
const header=["CDR","Caller ID",...CDR_COLUMNS];
const q=(v)=>`"${String(v).replace(/"/g,'""')}"`;
const csv=[header.join(","),...rows.map((r)=>["x",'"a, b" <1>',...r].map(q).join(","))].join("\r\n");
assert.deepEqual(readCdrCsv(csv),rows);
assert.throws(()=>readCdrCsv("a,b\n1,2"));
const batches=batchCdrRows(rows,6);
assert.deepEqual(batches.flat(),rows);
assert.ok(batches.every((b)=>b.every((r)=>batches.filter((x)=>x.some((y)=>y[0]===r[0])).length===1)));

const server=read("server/crm/_sales-agent-calls.ts");
// وضع التجربة: من يوم التشغيل 22 ديسمبر لحد آخر 2026، ومن أول 2027 يختفي لوحده.
assert.equal(mod.exports.pbxVisibleFrom(Date.parse("2026-12-31T23:59:59+03:00")),"2026-12-22T00:00:00+03:00");
assert.equal(mod.exports.pbxVisibleFrom(Date.parse("2027-01-01T00:00:00+03:00")),"2027-01-01T00:00:00+03:00");
assert.equal(server.split("started_at>=${pbxVisibleFrom()}").length-1,3,"every read is limited to the visible period");
assert.ok(server.includes("if (dryRun) return"));
assert.ok(read("server/crm/sales-agent.ts").includes('body.action === "calls_import"'));
console.log("ok PBX calls import");

// رد cdrapi (البرنامج التلقائي) لازم يتصنف زي ملف CSV بالظبط.
const toLeg=(r)=>({session:r[0],uniqueid:r[1],src:r[2],dst:r[3],start:r[4],billsec:r[5],disposition:r[6],action_type:r[7],dstchannel_ext:r[8]});
const root=[
 {cdr:"a",main_cdr:toLeg(rows[0]),sub_cdr_1:toLeg(rows[1]),sub_cdr_2:toLeg(rows[2]),sub_cdr_3:toLeg(rows[3]),sub_cdr_4:toLeg(rows[4])},
 {cdr:"d",legs:[toLeg(rows.find((r)=>r[0]==="d"))]},
];
assert.deepEqual(classifyCdr(mod.exports.rowsFromCdrApi(root),["4007","3002"]),[by.a,by.d]);
assert.deepEqual(mod.exports.rowsFromCdrApi(undefined),[]);

const ingest=read("server/internal/pbx-ingest.ts");
for(const needle of ["PBX_INGEST_KEY","safeSecretEquals","body.dryRun !== false"]) assert.ok(ingest.includes(needle),needle);
assert.ok(read("api/index.ts").includes('["internal/pbx-ingest"'));
const agent=read("tools/pbx-agent/pbx-agent.ps1");
assert.ok(!/action = '(deleteCDR|applyChanges|update|delete|add)/.test(agent) && !/\bdelete\s*=/.test(agent),"agent is read-only on the PBX");
console.log("ok PBX automatic pull");
for(const needle of ["readCdrCsv","batchCdrRows","fromEmail"]) assert.ok(ingest.includes(needle),needle);
const gs=read("tools/pbx-email/Code.gs");
new Function(gs);
assert.ok(gs.includes("if (!SENDER) throw"),"only mail from the PBX is accepted");
console.log("ok PBX emailed CDR");

// مكالمات العميل في ملفه: لازم تتقيد بصلاحية رؤية العميل.
assert.ok(/loadLeadCalls[\s\S]*crmLeadScopeSql[\s\S]*and \$\{scope\}/.test(read("server/crm/_sales-agent-calls.ts")));
assert.ok(read("server/crm/leads.ts").includes('request.query.view === "calls"'));
assert.ok(read("src/crm/components/LeadDrawer.tsx").includes("<LeadCallsPanel leadId={lead.id}/>"));
console.log("ok lead calls");

// الإرسال اللحظي: البيانات (Basic أو Digest) والمسار.
const push=read("server/internal/pbx-cdr.ts");
for(const token of ["Digest realm=","Basic realm=","pushAuthorized","receivePushedLegs","markAgentSeen(\"push\")"]) assert.ok(push.includes(token),token);
assert.ok(read("api/index.ts").includes('["internal/pbx-cdr", internalPbxCdrHandler]'));
console.log("ok PBX real-time push");

// المكالمة الواردة من رقم جديد = ليد «الرقم الموحد»؛ الرقم الموجود ما يتغيرش، ومفيش رسايل.
const pbxLeads=read("server/crm/_pbx-leads.ts");
for(const token of ["unified_number","if (existingLeadId) {","skipAutomaticTemplate: true","assignmentOverride","direction in ('in','missed')","PBX_LEADS_START"]) assert.ok(pbxLeads.includes(token),token);
assert.ok(!/update crm\.(leads|contacts)\b|insert into crm\.messages/.test(pbxLeads));
assert.ok(JSON.parse(read("vercel.json")).crons.some((c)=>c.path==="/api/internal/pbx-leads-tick"));
assert.ok(!pbxLeads.includes("MISSED_WAIT"));
assert.ok(pbxLeads.includes("notifyPbxCall(call, outcome.leadId, outcome.kind)"));
const pbxClaim=read("server/crm/_pbx-lead-claim.ts");
for(const token of ["'pbxMissed'='true'","l.status_label='عميل جديد'","l.assigned_to is not distinct from r.assigned_to"]) assert.ok(pbxClaim.includes(token),token);
assert.ok(!/insert into crm\.|update crm\./.test(read("server/crm/_pbx-notify.ts")));
console.log("ok PBX inbound leads");
