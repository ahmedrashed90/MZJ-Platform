import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source = file => fs.readFileSync(file,'utf8');
const compile = (file, jsx=false) => ts.transpileModule(source(file),{
  fileName:file, reportDiagnostics:true,
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,...(jsx?{jsx:ts.JsxEmit.ReactJSX}:{})},
});
for(const file of [
  'server/campaign-insights.ts',
  'src/marketing/reporting/campaignInsightsTypes.ts',
  'src/marketing/reporting/campaignInsightsPdf.ts',
  'src/marketing/pages/MarketingCampaignReportsPage.tsx',
  'src/crm/components/CrmCampaignPerformance.tsx',
]) {
  const output = compile(file,file.endsWith('tsx'));
  assert.equal((output.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,
    `${file}: syntax/transpile diagnostics`);
}
const evidence = {exports:{}};
vm.runInNewContext(compile('server/_campaign-attribution-evidence.ts').outputText,{
  exports:evidence.exports,module:evidence,require(){return{}},console});
const server = {exports:{}};
vm.runInNewContext(compile('server/campaign-insights.ts').outputText,{
  exports:server.exports,module:server,require(id){return id==='./_campaign-attribution-evidence.js'?evidence.exports:{}},
  console,Date,Set,Map,Number,String,Boolean,Math,JSON,Array,Intl,
});
const helpers=server.exports.campaignInsightTestHelpers;
const lead=(platform,source='meta_lead')=>({source,metaPlatform:platform,evidence:{metaPlatform:platform}});
assert.equal(helpers.campaignDisplayPlatform('meta',[lead('fb'),lead('facebook')]),'facebook');
assert.equal(helpers.campaignDisplayPlatform('meta',[lead('ig')]),'instagram');
assert.equal(helpers.campaignDisplayPlatform('meta',[lead('fb'),lead('ig')]),'meta_mixed');
assert.equal(helpers.campaignDisplayPlatform('meta',[lead('fb'),lead('')]),'meta');
assert.equal(helpers.campaignDisplayPlatform('meta',[lead('')]),'meta');
assert.equal(helpers.campaignDisplayPlatform('tiktok',[lead('fb')]),'tiktok');
assert.equal(helpers.verifiedDisplayPlatform(lead('','facebook_lead'),'meta'),'facebook');
const statuses=[
 {id:'a',status:'غير مؤهل',sold:false},
 {id:'b',status:'مؤهل',sold:false},
 {id:'c',status:'مؤجل',sold:false},
 {id:'d',status:'تم الانتهاء',sold:false},
 {id:'e',status:'عميل جديد',sold:false},
];
const s=helpers.rollup(statuses);
assert.equal(s.leads,5);
assert.deepEqual([s.unqualified,s.qualified,s.postponed,s.completed,s.newCustomers],[1,1,1,1,1]);
const types=source('src/marketing/reporting/campaignInsightsTypes.ts');
assert.match(types,/meta:'إعلانات ميتا'/);
assert.doesNotMatch(types,/ميتا \(غير محدد\)/);
for(const view of ['src/crm/components/CrmCampaignPerformance.tsx','src/marketing/pages/MarketingCampaignReportsPage.tsx']) {
  const code=source(view);
  assert.doesNotMatch(code,/report\.warnings\.map|report\.warnings\|\|\[\]/);
  assert.doesNotMatch(code,/ربط العملاء من أحداث الاستيراد الأصلية|بعض الحملات من سجلات CRM|وجود عميل بعد نوفمبر/);
  assert.match(code,/platformText\(row\.displayPlatform\|\|row\.platform\)/);
  assert.match(code,/تم الانتهاء/);
}
const pdf=source('src/marketing/reporting/campaignInsightsPdf.ts');
assert.doesNotMatch(pdf,/report\.warnings\.map|\$\{warnings\}/);
assert.match(pdf,/displayPlatform\|\|row\.platform/);
assert.match(pdf,/تم الانتهاء/);
const marketing=source('src/marketing/pages/MarketingCampaignReportsPage.tsx');
assert.match(marketing,/report\.plans\.length>0\?<section/);
assert.match(marketing,/report\.products\.length>0\?<section/);
assert.match(marketing,/عملاء المنصة بدون حملة موثقة/);
assert.doesNotMatch(marketing,/<p className="ci-muted">رقم الحملة/);
console.log('PASS clear Meta labels, verified Facebook/Instagram subtypes, separate statuses, no report notices (UI + PDF), no empty product/plan cards');
// Exercise the real PDF HTML generator (without opening a browser or printing).
let printed='';
const pdfModule={exports:{}};
vm.runInNewContext(compile('src/marketing/reporting/campaignInsightsPdf.ts').outputText,{
  exports:pdfModule.exports,module:pdfModule,Date,
  window:{open:()=>({document:{write(value){printed+=value},close(){}}})},
  require(id){if(id==='./campaignInsightsTypes')return{
    countText:value=>String(value??'—'),moneyText:value=>String(value??'—'),percentText:value=>String(value??'—'),
    platformText:value=>({facebook:'فيسبوك',instagram:'إنستجرام',meta:'إعلانات ميتا'}[value]||value),qualityLabel:()=>''};return{};},
});
const fakeReport={generatedAt:new Date().toISOString(),to:'2026-12-05',campaigns:[],plans:[],products:[],
  crm:{leads:1,unqualified:0,postponed:0,qualified:0,newCustomers:0,completed:1,sold:0,quality:0},
  crmByCampaign:[{name:'Campaign',platform:'meta',displayPlatform:'facebook',leads:1,unqualified:0,postponed:0,qualified:0,newCustomers:0,completed:1,sold:0}],
  byPlatform:[{platform:'facebook',leads:1,unqualified:0,postponed:0,qualified:0,newCustomers:0,completed:1,sold:0}],
  sourceOnlyByPlatform:[],warnings:['DO NOT SHOW THIS OR ANY NOTES'],spend:null,interactions:null};
pdfModule.exports.printCampaignInsightsPdf(fakeReport,'final','Test Rep');
assert.match(printed,/<td>فيسبوك<\/td>/);
assert.match(printed,/<th>تم الانتهاء<\/th>/);
assert.doesNotMatch(printed,/DO NOT SHOW THIS|<p class="note">|الربط بحملة الاستيراد الأصلية/);
console.log('PASS PDF export has clear labels, exact statuses and no incidental notes');
