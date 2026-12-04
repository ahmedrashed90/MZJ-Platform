import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const original=fs.readFileSync('server/campaign-insights.ts','utf8');
const code=ts.transpileModule(original,{fileName:'server/campaign-insights.ts',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
assert.equal((code.diagnostics||[]).filter(x=>x.category===ts.DiagnosticCategory.Error).length,0);
const module={exports:{}};
vm.runInNewContext(code.outputText,{module,exports:module.exports,require:()=>({}),console,Date,Set,Map,Number,String,Boolean,Math,JSON,Array,Intl});
const {campaignAfterCutoff,sourceProvider,resolveLeadCampaign,rollup}=module.exports.campaignInsightTestHelpers;
const campaigns=[
 {key:'meta:act_1:111',platform:'meta',accountId:'act_1',campaignId:'111',campaignName:'MZJ | Riyadh | Hyundai Cash | Leads',createdAt:'2026-11-05'},
 {key:'meta:act_1:old',platform:'meta',accountId:'act_1',campaignId:'old',campaignName:'Legacy',createdAt:'2026-10-18'},
 {key:'meta:act_2:222',platform:'meta',accountId:'act_2',campaignId:'222',campaignName:'Other',createdAt:'2026-11-10'},
 {key:'tiktok:acc_1:tt1',platform:'tiktok',accountId:'acc_1',campaignId:'tt1',campaignName:'TikTok Test',createdAt:'2026-11-11'},
 {key:'snapchat:acc_1:s1',platform:'snapchat',accountId:'acc_1',campaignId:'s1',campaignName:'Snap Test'},
];
const recent=campaigns.filter(campaignAfterCutoff);
assert.equal(recent.length,4);
assert.equal(sourceProvider('meta_lead'),'meta');
assert.equal(sourceProvider('facebook_lead'),'meta');
assert.equal(sourceProvider('instagram_lead'),'meta');
assert.equal(sourceProvider('tiktok_lead'),'tiktok');
assert.equal(sourceProvider('snapchat_lead'),'snapchat');
assert.equal(sourceProvider('facebook'),''); // organic traffic cannot masquerade as paid leads
const eleven=Array.from({length:11},(_,i)=>({id:`l${i}`,agent:'rep1',source:'meta_lead',carName:'MZJ | Riyadh | Hyundai Cash | Leads',storedCampaignName:'فيسبوك',status:'غير مؤهل',sold:false}));
for(const lead of eleven) assert.equal(resolveLeadCampaign(lead,recent)?.key,'meta:act_1:111');
assert.equal(rollup(eleven,'rep1').leads,11);
assert.equal(resolveLeadCampaign({source:'meta_lead',carName:'Generic car name'},recent),null);
assert.equal(resolveLeadCampaign({source:'tiktok_lead',externalCampaignId:'tt1'},recent)?.key,'tiktok:acc_1:tt1');
assert.equal(resolveLeadCampaign({source:'snapchat_lead',externalCampaignId:'s1'},recent)?.key,'snapchat:acc_1:s1');
assert.equal(resolveLeadCampaign({source:'tiktok_lead',externalCampaignId:'111'},recent),null);
const dup=[...recent,{...campaigns[0],key:'meta:act_999:333',campaignId:'333'}];
assert.equal(resolveLeadCampaign(eleven[0],dup),null,'Duplicate names across accounts must remain unlinked');
assert.equal(resolveLeadCampaign({source:'meta_lead',externalCampaignId:'111'},dup)?.key,'meta:act_1:111','Explicit campaign ID outranks ambiguous names');
assert.equal(resolveLeadCampaign({source:'meta_lead',carName:'Toyota Corolla'},recent),null,'Car names may not be fuzzy matched');
assert.equal(resolveLeadCampaign({source:'meta_lead',externalCampaignId:'not-the-provider-id',carName:'MZJ Riyadh Hyundai Cash Leads'},recent)?.method,'name','Unique original name can recover an unrecognized imported ID');
assert.match(original,/coalesce\(l\.registered_at,l\.created_at\)/,'Period filter applies to CRM lead registration date');
assert.match(original,/crmLeadScopeSql\(sql, userScope\(user\)\)/,'Do not bypass CRM permissions');
assert.match(original,/sourceOnlyByPlatform/,'Platform-only leads must remain separate from campaign metrics');
console.log('PASS November campaign cutoff, source aliases, exact campaign attribution, 11 imported Meta leads, permissions, ambiguity');
