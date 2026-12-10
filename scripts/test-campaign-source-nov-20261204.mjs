import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function transpile(file){
 const source=fs.readFileSync(file,'utf8');
 const result=ts.transpileModule(source,{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
 assert.equal(result.diagnostics?.filter(d=>d.category===ts.DiagnosticCategory.Error).length||0,0,file);
 return result.outputText;
}
const c={console,Date,Set,Map,Number,String,Boolean,Math,JSON,Array,Intl};
const helperMod={exports:{}};
vm.runInNewContext(transpile('server/_campaign-attribution-evidence.ts'),{...c,module:helperMod,exports:helperMod.exports,require(){return {}}});
const {extractCampaignEvidence,resolveEvidenceCampaign,uniqueCustomerRows,uniqueCampaignCustomerRows,campaignIdKey,campaignSourceProvider}=helperMod.exports;
const campaigns=[
 {key:'snapchat:acc-1:snap-123',platform:'snapchat',accountId:'acc-1',campaignId:'snap-123',campaignName:'Leads - sales novemeber 2026'},
 {key:'meta:act_1:123',platform:'meta',accountId:'act_1',campaignId:'123',campaignName:'MZJ | MG 5 + MG GT | Cash | Nov 2026'},
 {key:'meta:act_2:456',platform:'meta',accountId:'act_2',campaignId:'456',campaignName:'Other'},
 {key:'tiktok:TT1:789',platform:'tiktok',accountId:'TT1',campaignId:'789',campaignName:'TikTok leads'},
];
assert.equal(campaignIdKey('c:120248650331900384'),'120248650331900384');
assert.equal(campaignSourceProvider('meta_lead'),'meta');
assert.equal(campaignSourceProvider('snapchat_lead'),'snapchat');
assert.equal(campaignSourceProvider('tiktok_lead'),'tiktok');
assert.equal(campaignSourceProvider('manual'),'');
const snap=extractCampaignEvidence({sourceCode:'snapchat_lead',raw:{campaignId:'snap-123',campaignName:'Leads - sales novemeber 2026',adAccountId:'acc-1',formName:'LEADS FORM 11/2026'},campaignName:'سوناتا',carName:'LEADS FORM 11/2026'},'lead-1','evt1');
assert.equal(snap.campaignName,'Leads - sales novemeber 2026');
assert.equal(snap.formName,'LEADS FORM 11/2026');
assert.equal(resolveEvidenceCampaign(snap,campaigns)?.key,'snapchat:acc-1:snap-123');
const fakeSnap=extractCampaignEvidence({sourceCode:'snapchat_lead',campaignName:'Leads - sales novemeber 2026',carName:'LEADS FORM 11/2026'},'lead-2');
assert.equal(resolveEvidenceCampaign(fakeSnap,campaigns),null,'A Snapchat customer response cannot be a campaign-name identity');
const meta=extractCampaignEvidence({sourceCode:'meta_lead',raw:{campaign_id:'c:123',campaign_name:'MZJ | MG 5 + MG GT | Cash | Nov 2026'}},'lead-3');
assert.equal(meta.campaignId,'123');
assert.equal(resolveEvidenceCampaign(meta,campaigns)?.key,'meta:act_1:123');
const metaNameOnly=extractCampaignEvidence({sourceCode:'meta_lead',sheetCampaignName:'MZJ | MG 5 + MG GT | Cash | Nov 2026'},'lead-4');
assert.equal(resolveEvidenceCampaign(metaNameOnly,campaigns)?.method,'name');
const collision=[...campaigns,{...campaigns[1],key:'meta:act_4:123',accountId:'act_4'}];
assert.equal(resolveEvidenceCampaign(meta,collision),null,'Duplicate IDs across accounts require account ID evidence');
assert.equal(resolveEvidenceCampaign(extractCampaignEvidence({sourceCode:'meta_lead',adAccountId:'act_1',raw:{campaign_id:'c:123'}},'x'),collision)?.key,'meta:act_1:123');
const wrongAccount=extractCampaignEvidence({sourceCode:'meta_lead',adAccountId:'act_WRONG',raw:{campaignId:'c:123',campaignName:'MZJ | MG 5 + MG GT | Cash | Nov 2026'}},'x');
assert.equal(resolveEvidenceCampaign(wrongAccount,campaigns),null,'Conflicting account ID cannot fall back to matching name');
const tiktok=extractCampaignEvidence({sourceCode:'tiktok_lead',raw:{'TikTok Lead ID':'tt-lead-2'},carName:'نيسان'},'lead-5');
assert.equal(resolveEvidenceCampaign(tiktok,campaigns),null,'TikTok lead ID is not an ad campaign ID');
const snapshots=[];
for(let i=0;i<68;i++) snapshots.push({id:`snap-${i}`,status:i<43?'غير مؤهل':i<62?'مؤجل':'عميل جديد',linkedCampaignKey:'snapchat:acc-1:snap-123'});
for(let i=0;i<19;i++) snapshots.push({...snapshots[i]}); // duplicate imports/Google Sheets
const once=uniqueCampaignCustomerRows(snapshots);
assert.equal(once.length,68);
assert.equal(uniqueCustomerRows(snapshots).length,68);
assert.equal(once.filter(x=>x.status==='غير مؤهل').length,43);
assert.equal(once.filter(x=>x.status==='مؤجل').length,19);
assert.equal(once.filter(x=>x.status==='عميل جديد').length,6);
assert.equal(uniqueCustomerRows([...once,{id:'snap-1',linkedCampaignKey:'snapchat:acc-2:other'}]).length,68,'Across campaigns a customer remains unique in grand total');
assert.equal(uniqueCampaignCustomerRows([...once,{id:'snap-1',linkedCampaignKey:'snapchat:acc-2:other'}]).length,69,'But a true response to another campaign remains recorded');
const source=fs.readFileSync('server/campaign-insights.ts','utf8');
assert.match(source,/marketing\.ad_tracking_resolved e/);
assert.match(source,/e\.occurred_at>=/);
assert.doesNotMatch(source,/l\.car_name as "carName"/);
assert.doesNotMatch(source,/coalesce\(l\.registered_at,l\.created_at\)/);
assert.match(source,/crmLeadScopeSql\(sql,userScope\(user\)\)/);
assert.match(source,/trackingStart\(sql\)/);
assert.doesNotMatch(source,/from marketing\.campaign_lead_evidence/);
const uiMarketing=fs.readFileSync('src/marketing/reports/MarketingReportsPage.tsx','utf8');
const uiCrm=fs.readFileSync('src/crm/reports/RepresentativeCampaignReport.tsx','utf8');
assert.doesNotMatch(uiMarketing,/type="date"/);assert.match(uiCrm,/type="date"/);for(const ui of [uiMarketing,uiCrm])assert.match(ui,/تصدير PDF/);
const worker=fs.readFileSync('workers/MZJ-Three-Platform-CRM-Sheets-Worker-V16-Forward-Attribution-FULL.js','utf8');
assert.match(worker,/identityScheme === "external-lead-id-v2"/);
assert.match(worker,/identityScheme:"external-lead-id-v2"/);
assert.match(worker,/lastSheetCampaignName|sheetCampaignName/);
console.log('PASS campaign evidence: 68 customers, duplicate rows, Meta c: ID, account isolation, TikTok unmapped, no car/date dependence, optional manual links');
