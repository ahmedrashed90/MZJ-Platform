import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source = fs.readFileSync('server/campaign-insights.ts','utf8');
const compile = ts.transpileModule(source,{fileName:'server/campaign-insights.ts',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
const mod={exports:{}};
vm.runInNewContext(compile.outputText,{
  module:mod,exports:mod.exports,require(id){
    if(id==='../shared/campaign-report.js')return {campaignReportPlatformCode:x=>x,validateCampaignReportRange:()=>({from:'2026-12-01',to:'2026-12-31'})};
    if(id==='./_marketing-campaign-report.js')return {consolidatedCampaignReport:async()=>({rows:[],providers:[]})};
    if(id==='./_db.js')return {getSql:()=>{throw new Error('no database queries expected')}};
    if(id==='./_auth.js')return {requireUser:()=>{throw new Error('no authentication expected')}};
    if(id==='./_crm-utils.js')return {userScope:()=>{throw new Error('no CRM queries expected')},crmLeadScopeSql:()=>{throw new Error('no CRM queries expected')}};
    if(id==='../shared/system-access.js')return {hasPermission:()=>false};
    throw new Error(`Unexpected import ${id}`);
  },console,Date,Set,Map,Number,String,Boolean,Math,JSON,Array,Intl});
const {quality,rollup,leadPlatform}=mod.exports.campaignInsightTestHelpers;
assert.equal(quality(5,50),10);
assert.equal(quality(0,0),null);
assert.equal(quality(8,25),32);
const rows=[
  {id:'a',agent:'rep1',source:'facebook_lead',status:'غير مؤهل',sold:false},
  {id:'b',agent:'rep1',source:'instagram',status:'مؤهل',sold:false},
  {id:'c',agent:'rep1',source:'instagram',status:'تم البيع',sold:true,soldAgent:'rep2'},
  {id:'d',agent:'rep2',source:'instagram',status:'تم البيع',sold:true,soldAgent:'rep2'},
];
const result=rollup(rows,'rep1');
assert.equal(result.leads,3);
assert.equal(result.unqualified,1);
assert.equal(result.qualified,1);
assert.equal(result.sold,0,'A sale by rep2 cannot be credited to rep1');
assert.equal(rollup(rows,'rep2').sold,1);
assert.equal(rollup(rows,'').quality,50);
assert.equal(leadPlatform('facebook_lead','meta'),'facebook');
assert.equal(leadPlatform('instagram_lead','meta'),'instagram');
assert.equal(leadPlatform('website','google'),'google');
const sourceUi=fs.readFileSync('src/marketing/pages/MarketingCampaignReportsPage.tsx','utf8');
assert.match(sourceUi,/تاريخ التمويل/);
assert.match(sourceUi,/التقرير الأولي/);
assert.match(sourceUi,/التقرير النهائي/);
assert.match(sourceUi,/printCampaignInsightsPdf/);
assert.match(fs.readFileSync('src/crm/components/CrmCampaignPerformance.tsx','utf8'),/نسبة جودة المندوب/);
assert.match(source,/const selectedKeys = new Set\(requestedKeys\)/,'Only explicitly selected provider campaign keys are counted');
assert.match(source,/const chosenRows = selectedRows\.filter/,'Selection uses actual paid ads report rows');
assert.match(source,/work_publish_targets/,'Organic creative engagement requires a work-plan post ID bridge');
assert.match(source,/spend:null,interactions:null,leads:null/,'Unproven product metrics stay unknown');
assert.match(source,/crmLeadScopeSql\(sql, userScope\(user\)\)/,'CRM scope must filter imported leads');
console.log('PASS campaign-insights 20261204: quality, attribution, scope and PDF/initial/final contracts');
