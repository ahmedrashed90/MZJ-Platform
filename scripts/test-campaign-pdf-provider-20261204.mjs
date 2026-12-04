import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source=fs.readFileSync('src/marketing/reporting/campaignInsightsPdf.ts','utf8');
const compiled=ts.transpileModule(source,{fileName:'campaignInsightsPdf.ts',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
const mod={exports:{}};
let html='';
const window={open:()=>({document:{write(s){html+=s},close(){} }})};
const countText=(n)=>n==null?'—':String(n);
const moneyText=(n)=>n==null?'—':`${n} ر.س`;
const percentText=(n)=>n==null?'—':`${n}%`;
vm.runInNewContext(compiled.outputText,{module:mod,exports:mod.exports,window,Date,console,require(id){if(id==='./campaignInsightsTypes')return {countText,moneyText,percentText,platformText:x=>x,qualityLabel:()=> 'جيد'};throw Error(id)}});
const report={from:'2026-12-01',to:'2026-12-04',generatedAt:new Date().toISOString(),plans:[],
 campaigns:[{id:'meta:act_1:1',planNo:'Meta Ads',name:'حملة إعلانية حقيقية',accountName:'الحساب',campaignId:'1'}],
 products:[],creatives:[{campaignKey:'meta:act_1:1',campaignName:'حملة إعلانية حقيقية',platform:'meta',name:'الكرييتيف',spend:500,leads:5,interactions:30}],
 postCreatives:[],crm:{leads:20,unqualified:5,qualified:7,sold:6},spend:1400,interactions:300,quality:30,warnings:[]};
mod.exports.printCampaignInsightsPdf(report,'final');
assert.match(html,/الحملات الإعلانية المختارة من تفاعل النشر/);
assert.match(html,/رقم الحملة/);
assert.match(html,/حملة إعلانية حقيقية/);
assert.match(html,/المحتوى \/ الكرييتيف/);
assert.match(html,/1400 ر.س/);
html='';
mod.exports.printCampaignInsightsPdf(report,'final','المندوب التجريبي');
assert.match(html,/تقرير أداء المندوب في الحملات/);
assert.match(html,/جودة المندوب/);
assert.doesNotMatch(html,/المحتوى \/ الكرييتيف/);
assert.doesNotMatch(html,/المصروف الفعلي/);
console.log('PASS marketing/CRM campaign PDF output contract');
