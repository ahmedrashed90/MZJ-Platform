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
assert.ok(server.includes('PBX_CALLS_START = "2027-01-01T00:00:00+03:00"'));
assert.ok(server.includes("if (dryRun) return"));
assert.ok(read("server/crm/sales-agent.ts").includes('body.action === "calls_import"'));
console.log("ok PBX calls import");
