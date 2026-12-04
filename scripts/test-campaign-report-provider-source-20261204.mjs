import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source=fs.readFileSync('server/campaign-insights.ts','utf8');
const compiled=ts.transpileModule(source,{fileName:'campaign-insights.ts',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
assert.equal(compiled.diagnostics?.filter(x=>x.category===ts.DiagnosticCategory.Error).length||0,0);
const module={exports:{}};
const paidRows=[
  {key:'meta:act_123:987',platform:'meta',platformName:'Meta Ads',accountId:'act_123',accountName:'حساب رئيسي',campaignId:'987',campaignName:'حملة مدفوعة مستقلة',spend:1400,leads:20,interactions:300,creatives:[{adId:'ad1',name:'الكرييتيف 1',campaignKey:'meta:act_123:987',platform:'meta',spend:500,leads:8,interactions:130,storyId:'s_1'}]},
  {key:'google:456:555',platform:'google',platformName:'Google Ads',accountId:'456',accountName:'يوتيوب',campaignId:'555',campaignName:'حملة يوتيوب',spend:700,leads:10,interactions:210,creatives:[{adId:'ad2',name:'الفيديو 2',campaignKey:'google:456:555',platform:'google',spend:null,leads:null,interactions:null,storyId:''}]},
];
const reported=[];
let linked=false;
let narrowMissing=false;
const plannedId='10000000-0000-4000-8000-000000000001';
const productId='10000000-0000-4000-8000-000000000002';
const lineId='10000000-0000-4000-8000-000000000003';
const sql=(strings,...params)=>{
  const query=strings.join('');reported.push(query);
  if(query.trim()==='true')return true;
  if(query.includes('to_regclass')&&query.includes('strategy_campaign_links')&&query.includes('strategy_plan_line_meta'))return Promise.resolve([{links:true,meta:true}]);
  if(query.includes('to_regclass')&&query.includes('strategy_campaign_links'))return Promise.resolve([{links:linked}]);
  if(query.includes('to_regclass')&&query.includes('work_publish_targets'))return Promise.resolve([{targets:true,posts:true}]);
  if(query.includes('from marketing.strategy_campaign_links sc'))return Promise.resolve([{planId:plannedId,platform:'meta',accountId:'act_123',campaignId:'987'}]);
  if(query.includes('from marketing.work_plans p'))return Promise.resolve([{id:plannedId,planNo:'CMP-001',name:'خطة منتجات',productCount:1,plannedBudget:500}]);
  if(query.includes('from marketing.work_plan_items l'))return Promise.resolve([{lineId,planId:plannedId,productId,budget:500,productName:'منتج فعلي',platformCode:'facebook'}]);
  if(query.includes('from marketing.strategy_plan_line_meta'))return Promise.resolve([{id:lineId,fundingOn:'2026-12-02'}]);
  if(query.includes('from marketing.strategy_campaign_links where'))return Promise.resolve([{lineId,platform:'meta',accountId:'act_123',campaignId:'987',campaignName:'حملة مدفوعة مستقلة',linkedOn:'2026-12-02'}]);
  if(query.includes('from marketing.work_publish_targets wpt'))return Promise.resolve([{lineId,postId:'post1',platform:'facebook',creativeName:'محتوى إعلاني',publishedAt:'2026-12-03',syncStatus:'synced',likes:10,comments:3,shares:2}]);
  if(query.includes('from core.users'))return Promise.resolve([{id:'a',name:'مندوب'}]);
  if(query.includes('from crm.leads'))return Promise.resolve([
    {id:'lead1',agent:'rep1',source:'facebook_lead',externalCampaignId:'987',sold:true,soldAgent:'rep1',status:'تم البيع'},
    {id:'lead2',agent:'rep1',source:'instagram_lead',externalCampaignId:'987',sold:false,status:'مؤهل'},
  ]);
  throw Error('Unexpected SQL: '+query.slice(0,140));
};
vm.runInNewContext(compiled.outputText,{
  module,exports:module.exports,require(id){
    if(id==='./_db.js')return {getSql:()=>sql};
    if(id==='./_auth.js')return {requireUser:async()=>({id:'rep1'})};
    if(id==='./_crm-utils.js')return {userScope:()=>({all:true,branchCodes:[],departmentCodes:[],branchRestricted:false}),crmLeadScopeSql:()=>true};
    if(id==='../shared/system-access.js')return {hasPermission:()=>true};
    if(id==='../shared/campaign-report.js')return {campaignReportPlatformCode:v=>String(v),validateCampaignReportRange:(from,to)=>({from,to})};
    if(id==='./_marketing-campaign-report.js')return {consolidatedCampaignReport:async(_sql,from)=>({rows:narrowMissing&&from==='2026-12-01'?[paidRows[0]]:paidRows,providers:[{platform:'meta',status:'ready',incomplete:false},{platform:'google',status:'ready',incomplete:false}]})};
    throw Error('Unexpected import '+id);
  },console,Date,Set,Map,Number,String,Boolean,Math,JSON,Array,Intl}, {timeout:10000});
const handler=module.exports.default;
async function call(query){
  let output;
  const res={status(code){this.code=code;return this},json(data){output=data;return data}};
  await handler({method:'GET',query},res);
  assert.equal(res.code,200,JSON.stringify(output));return output;
}
const opts=await call({view:'marketing',mode:'options',from:'2026-12-01',to:'2026-12-04'});
assert.equal(opts.campaigns.length,2,'External provider campaigns are the real options source');
assert.equal(opts.campaigns[0].id,'meta:act_123:987');
const marketing=await call({view:'marketing',mode:'final',keys:'meta:act_123:987',from:'2026-12-01',to:'2026-12-04'});
assert.equal(marketing.spend,1400);
assert.equal(marketing.interactions,300);
assert.equal(marketing.crm.leads,2);
assert.equal(marketing.crm.sold,1);
assert.equal(marketing.quality,50);
assert.equal(marketing.creatives[0].name,'الكرييتيف 1');
assert.equal(marketing.plans.length,0,'Ad campaign not linked to a marketing plan must still work');
const crm=await call({view:'crm',mode:'final',keys:'meta:act_123:987',agent:'rep1',from:'2026-12-01',to:'2026-12-04'});
assert.equal(crm.crm.leads,2);
assert.equal(crm.crm.sold,1);
assert.equal(crm.quality,50);
assert.ok(reported.some(q=>q.includes('crm.leads')),'CRM leads need the original scoped source');
assert.ok(!reported.some(q=>q.includes("p.kind='campaign'")),'An unlinked ad campaign must not be restricted to internal plans');
// With an explicit line -> publish target -> published post bridge,
// organic creative engagement is attributable to the real marketing product.
linked=true;
const byProduct=await call({view:'marketing',mode:'final',keys:'meta:act_123:987',from:'2026-12-01',to:'2026-12-04'});
assert.equal(byProduct.products.length,1);
assert.equal(byProduct.products[0].name,'منتج فعلي');
assert.equal(byProduct.products[0].fundingOn,'2026-12-02');
assert.equal(byProduct.products[0].postInteractions,15,'10 likes + 3 comments + 2 shares');
assert.equal(byProduct.postCreatives[0].creativeName,'محتوى إعلاني');
assert.equal(byProduct.postCreatives[0].platform,'facebook');
assert.equal(byProduct.products[0].interactions,null,'Do not conflate organic posts with paid ad engagement');
assert.equal(byProduct.spend,1400,'Campaign spend must not duplicate across linked products');
// When a period has no paid-ad rows for a historical selected campaign,
// retain its identity but NEVER take prior-period metrics as current.
linked=false;narrowMissing=true;
const older=await call({view:'marketing',mode:'final',keys:'google:456:555',from:'2026-12-01',to:'2026-12-04'});
assert.equal(older.campaigns[0].name,'حملة يوتيوب');
assert.equal(older.spend,null);
assert.equal(older.interactions,null);
assert.equal(older.creatives[0].interactions,null);
narrowMissing=false;
const crmPage=fs.readFileSync('src/crm/pages/CrmReportsPage.tsx','utf8');
assert.ok(crmPage.indexOf('<CrmCampaignPerformance />')>crmPage.indexOf('crm-report-sections'));
const marketingUi=fs.readFileSync('src/marketing/pages/MarketingCampaignReportsPage.tsx','utf8');
assert.match(marketingUi,/المحتوى \/ الكرييتيف/);
assert.match(marketingUi,/postCreatives/);
assert.match(source,/work_publish_targets/);
assert.match(source,/published_posts/);
assert.match(source,/mode==='options'\?catalogFrom:from/);
console.log('PASS campaign-provider report: source directory, linked post creatives, campaign totals, CRM rep attribution, UI placement');
