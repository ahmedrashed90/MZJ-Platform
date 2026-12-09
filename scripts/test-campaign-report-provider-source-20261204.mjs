import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const compile=f=>ts.transpileModule(fs.readFileSync(f,'utf8'),{fileName:f,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const globals={console,Date,Set,Map,Number,String,Boolean,Math,JSON,Array,Intl};
const evidenceModule={exports:{}};
vm.runInNewContext(compile('server/_campaign-attribution-evidence.ts'),{...globals,module:evidenceModule,exports:evidenceModule.exports,require(){return {}}});
const SNAP='667a0098-1e9f-4144-8404-a6741ca948b4';
const SNAP_ACC='b8b1fd6a-227d-4ae6-ad2d-e7f712794d37';
const META_ID='120248650331900384';
const campaigns=[
  {key:`snapchat:${SNAP_ACC}:${SNAP}`,platform:'snapchat',platformName:'Snapchat',accountId:SNAP_ACC,accountName:'سناب الإعلاني',campaignId:SNAP,campaignName:'Leads - sales novemeber 2026',createdAt:'2026-11-01',spend:600,leads:68,interactions:100,creatives:[]},
  {key:`meta:act_1:${META_ID}`,platform:'meta',platformName:'Meta',accountId:'act_1',accountName:'Meta Ads',campaignId:META_ID,campaignName:'MZJ | MG 5 + MG GT | Cash | Nov 2026',createdAt:'2026-11-05',spend:800,leads:86,interactions:120,creatives:[{adId:'ad1',name:'كرييتيف',spend:600,leads:40,interactions:80}]},
];
const events=[];
for(let n=0;n<68;n++) events.push({id:`s${n}`,agent:n<50?'00000000-0000-4000-8000-000000000001':'00000000-0000-4000-8000-000000000002',source:'snapchat_lead',status:n<43?'غير مؤهل':n<62?'مؤجل':'عميل جديد',sold:false,
  eventPayload:{sourceCode:'snapchat_lead',carName:'LEADS FORM 11/2026',campaignName:'سوناتا',raw:{campaignId:SNAP,campaignName:'Leads - sales novemeber 2026',adAccountId:SNAP_ACC}},eventKey:`evt-s${n}`});
for(let n=0;n<5;n++) events.push({...events[n],eventKey:`retry-s${n}`});
for(let n=0;n<86;n++) events.push({id:`m${n}`,agent:'00000000-0000-4000-8000-000000000001',source:'meta_lead',status:'غير مؤهل',sold:false,
  eventPayload:{sourceCode:'meta_lead',campaignName:'فيسبوك',carName:'MZJ | MG 5 + MG GT | Cash | Nov 2026',raw:{campaign_id:`c:${META_ID}`,campaign_name:'MZJ | MG 5 + MG GT | Cash | Nov 2026'}},eventKey:`evt-m${n}`});
for(let n=0;n<71;n++) events.push({...events[68+5+n],eventKey:`from-second-sheet-${n}`});
events.push({id:'tt1',agent:'00000000-0000-4000-8000-000000000001',source:'tiktok_lead',status:'غير مؤهل',sold:false,eventPayload:{sourceCode:'tiktok_lead',raw:{'TikTok Lead ID':'tt1'}},eventKey:'evt-tt'});
const queries=[];
const sql=(parts,...params)=>{
  const q=parts.join('');queries.push(q);
  if(q.trim()==='true')return true;
  if(q.includes('to_regclass')&&q.includes('campaign_lead_evidence'))return Promise.resolve([{available:false}]);
  if(q.includes('to_regclass')&&q.includes('strategy_campaign_links'))return Promise.resolve([{links:false}]);
  if(q.includes('select distinct')&&q.includes('from crm.lead_events'))return Promise.resolve([
    {source:'snapchat_lead',accountId:SNAP_ACC,campaignId:SNAP,campaignName:'Leads - sales novemeber 2026'},
    {source:'meta_lead',accountId:'',campaignId:`c:${META_ID}`,campaignName:'MZJ | MG 5 + MG GT | Cash | Nov 2026'},
    {source:'snapchat_lead',accountId:SNAP_ACC,campaignId:'oct-old',campaignName:'Copy of 2026-10-25 - Lead Generation Campaign'},
  ]);
  if(q.includes('i.payload as "eventPayload"')){
    const allowed=params.find(x=>Array.isArray(x)&&x.every(v=>typeof v==='string'&&v.endsWith('_lead'))) || [];
    return Promise.resolve(events.filter(e=>allowed.includes(e.source)));
  }
  if(q.includes('from core.users'))return Promise.resolve([{id:'00000000-0000-4000-8000-000000000001',name:'مندوب 1'}]);
  throw Error('Unexpected SQL '+q.slice(0,250));
};
const mod={exports:{}};
vm.runInNewContext(compile('server/campaign-insights.ts'),{...globals,module:mod,exports:mod.exports,require(id){
  if(id==='./_campaign-attribution-evidence.js')return evidenceModule.exports;
  if(id==='./_db.js')return {getSql:()=>sql};
  if(id==='./_auth.js')return {requireUser:async()=>({id:'00000000-0000-4000-8000-000000000001'})};
  if(id==='./_crm-utils.js')return {userScope:()=>({all:true}),crmLeadScopeSql:()=>true};
  if(id==='../shared/system-access.js')return {hasPermission:()=>true};
  if(id==='../shared/campaign-report.js')return {campaignReportPlatformCode:x=>String(x),validateCampaignReportRange:(from,to)=>({from,to})};
  if(id==='./_marketing-campaign-report.js')return {consolidatedCampaignReport:async()=>({rows:campaigns,providers:[{platform:'snapchat',status:'ready',incomplete:false},{platform:'meta',status:'ready',incomplete:false}]})};
  throw Error('Unexpected require '+id);
}});
async function call(query){let data;const res={status(n){this.code=n;return this},json(x){data=x;return x}};await mod.exports.default({method:'GET',query},res);assert.equal(res.code,200,JSON.stringify(data));return data;}
const opts=await call({view:'marketing',mode:'options'});
assert.equal(opts.campaigns.length,3,'CRM-historical campaign also appears without fake ads metrics');
assert.equal(opts.campaigns.find(x=>x.campaignId==='oct-old')?.name,'Copy of 2026-10-25 - Lead Generation Campaign');
const snap=await call({view:'marketing',mode:'final',keys:`snapchat:${SNAP_ACC}:${SNAP}`});
assert.equal(snap.crm.leads,68,'Our proven Snapchat campaign has 68 distinct CRM customers');
assert.equal(snap.crm.unqualified,43);
assert.equal(snap.crm.postponed,19);
assert.equal(snap.crm.newCustomers,6);
assert.equal(snap.crm.sold,0);
assert.equal(snap.crmByCampaign[0].leads,68);
assert.equal(snap.quality,0);
assert.equal(snap.spend,600);
assert.equal(snap.sourceOnly,null,'TikTok source-only is not part of selected Snapchat platform');
const meta=await call({view:'marketing',mode:'final',keys:`meta:act_1:${META_ID}`});
assert.equal(meta.crm.leads,86,'Meta campaign in two sheets must not count the 71 copies twice');
assert.equal(meta.crmByCampaign[0].leads,86);
assert.equal(meta.attribution.matchedById,86);
const combined=await call({view:'marketing',mode:'final',keys:`snapchat:${SNAP_ACC}:${SNAP},meta:act_1:${META_ID}`});
assert.equal(combined.crm.leads,154);
const rep=await call({view:'crm',mode:'final',agent:'00000000-0000-4000-8000-000000000001',keys:`snapchat:${SNAP_ACC}:${SNAP}`});
assert.equal(rep.crm.leads,50);
assert.equal(rep.crm.unqualified,43);
assert.ok(queries.some(q=>q.includes('crm.sales_transactions')),'Must read actual sales without changing them');
assert.ok(!queries.some(q=>/^\s*update |^\s*delete |^\s*insert /i.test(q)),'Report is read only');
assert.ok(queries.some(q=>q.includes('crm.lead_events e')&&q.includes('integrations.inbound_events i')));
assert.ok(!queries.some(q=>q.includes('registered_at')),'No customer registration date filter');
assert.match(fs.readFileSync('src/crm/components/CrmCampaignPerformance.tsx','utf8'),/crm-table reports/,'Use existing CRM report table style');
assert.match(fs.readFileSync('src/marketing/reports/ReportContent.tsx','utf8'),/section\.ads/);assert.match(fs.readFileSync('server/marketing/unified-reports.ts','utf8'),/marketing\.strategy_campaign_links/);
console.log('PASS live-style campaign-insights: Snapchat 68, Meta duplicated sheets 86, rep scope, archived Oct, original sales, no SQL writes');
