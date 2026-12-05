import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const file='server/_campaign-attribution-evidence.ts';
const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
const module={exports:{}};
vm.runInNewContext(compiled.outputText,{module,exports:module.exports,require(){return {}}});
const {partitionCampaignEvidenceForReport:partition}=module.exports;
const catalog=[
 {platform:'tiktok',key:'tiktok:acc:A',campaignId:'A',campaignName:'A',accountId:'acc'},
 {platform:'tiktok',key:'tiktok:acc:B',campaignId:'B',campaignName:'B',accountId:'acc'},
 {platform:'meta',key:'meta:acc:C',campaignId:'C',campaignName:'C',accountId:'acc'},
];
const row=(id,provider,campaignId='')=>({id,agent:'rep-1',evidence:{provider,campaignId,campaignName:'',accountId:'acc'}});
const rows=[
 row('linked-tiktok','tiktok','A'),row('linked-tiktok','tiktok'), // Raw event without ID for a customer linked via another event
 row('linked-other','tiktok','B'),row('linked-other','tiktok'),
 row('unresolved','tiktok'),row('unresolved','tiktok'), // Retries must not duplicate
 row('linked-tiktok','meta'), // Distinct unresolved source for same CRM customer
 row('linked-meta','meta','C'),row('linked-meta','meta'),
];
const onlyKeys=x=>x.sourceOnlyByProvider.map(v=>`${v.evidence.provider}:${v.id}`).sort().join(',');
const chooseA=partition(rows,catalog,new Set(['tiktok:acc:A']));
const chooseB=partition(rows,catalog,new Set(['tiktok:acc:B']));
const chooseBoth=partition(rows,catalog,new Set(['tiktok:acc:A','tiktok:acc:B']));
assert.equal(chooseA.selectedMatches.length,1);
assert.equal(chooseB.selectedMatches.length,1);
assert.equal(chooseBoth.selectedMatches.length,2);
assert.equal(onlyKeys(chooseA),'meta:linked-tiktok,tiktok:unresolved');
assert.equal(onlyKeys(chooseB),onlyKeys(chooseA),'Switching campaigns must not alter unlinked source customers');
assert.equal(onlyKeys(chooseBoth),onlyKeys(chooseA),'Adding another campaign must not change source-only count');
assert.equal(chooseA.sourceOnlyByProvider.filter(r=>r.agent==='rep-1').length,2);
const source=fs.readFileSync('server/campaign-insights.ts','utf8');
assert.match(source,/partitionCampaignEvidenceForReport\(evidenceRows,catalogRows,selectedKeys\)/);
assert.doesNotMatch(source,/selectedCustomerIds/);
assert.match(source,/sourceOnlyByProvider\.filter\(lead=>lead\.evidence\.provider===platform\)/);
console.log('PASS: unlinked TikTok source-only count is independent of selected TikTok campaigns, provider-scoped, deduped');
