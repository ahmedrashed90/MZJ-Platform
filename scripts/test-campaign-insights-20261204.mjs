import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const helper={exports:{}};
const globals={console,Date,Set,Map,Number,String,Boolean,Math,JSON,Array,Intl};
vm.runInNewContext(compile('server/_campaign-attribution-evidence.ts'),{...globals,module:helper,exports:helper.exports,require(){return {}}});
const mod={exports:{}};
vm.runInNewContext(compile('server/campaign-insights.ts'),{...globals,module:mod,exports:mod.exports,require(id){if(id==='./_campaign-attribution-evidence.js')return helper.exports;return {}}});
const {quality,rollup,leadPlatform,campaignAfterCutoff,mergeCampaignCatalog}=mod.exports.campaignInsightTestHelpers;
assert.equal(quality(5,50),10);
assert.equal(quality(8,25),32);
assert.equal(quality(0,0),null);
const rows=[
 {id:'a',agent:'rep1',status:'غير مؤهل',sold:false},
 {id:'a',agent:'rep1',status:'غير مؤهل',sold:false},
 {id:'b',agent:'rep1',status:'مؤهل',sold:false},
 {id:'c',agent:'rep1',status:'تم البيع',sold:true,soldAgent:'rep2'},
 {id:'d',agent:'rep2',status:'تم البيع',sold:true,soldAgent:'rep2'},
];
assert.equal(rollup(rows,'rep1').leads,3);
assert.equal(rollup(rows,'rep1').sold,0);
assert.equal(rollup(rows,'rep2').sold,1);
assert.equal(rollup(rows,'').leads,4);
assert.equal(rollup(rows,'').quality,50);
assert.equal(rollup([{id:'post',status:'مؤجل',sold:false},{id:'new',status:'عميل جديد',sold:false}]).postponed,1);
assert.equal(rollup([{id:'post',status:'مؤجل',sold:false},{id:'new',status:'عميل جديد',sold:false}]).newCustomers,1);
assert.equal(leadPlatform('facebook_lead','meta'),'facebook');
assert.equal(leadPlatform('instagram_lead','meta'),'instagram');
const provider=[{key:'meta:act_1:3',platform:'meta',campaignId:'3',accountId:'act_1',campaignName:'Nov',createdAt:'2026-11-11'}];
assert.equal(campaignAfterCutoff({createdAt:'2026-10-20'}),false);
assert.equal(campaignAfterCutoff({createdAt:'2026-11-01'}),true);
const merged=mergeCampaignCatalog(provider,[{provider:'meta',accountId:'',campaignId:'3',campaignName:'Nov'},{provider:'snapchat',accountId:'ACC',campaignId:'OCT',campaignName:'Oct – imported in Nov'}]);
assert.equal(merged.length,2);
assert.equal(merged[1].status,'crm_import_only');
assert.equal(merged[1].spend,null);
const source=fs.readFileSync('server/campaign-insights.ts','utf8');
assert.match(source,/linkedCampaigns/);
assert.match(source,/work_publish_targets/);
assert.match(source,/marketing\.ad_tracking_resolved/);
assert.match(source,/r\.id=e\.request_id/);
assert.doesNotMatch(source,/from crm\.sales_transactions/);
assert.match(source,/uniqueCampaignCustomerRows/);
assert.doesNotMatch(source,/update crm\.leads|insert into crm\.sales_transactions/i);
console.log('PASS campaign rollup dedupe, rep sales attribution, forward-only independent catalogue, read-only campaign report');
