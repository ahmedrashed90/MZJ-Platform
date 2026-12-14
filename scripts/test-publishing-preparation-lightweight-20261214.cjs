'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const read = path => fs.readFileSync(path,'utf8');
function load(path, stubs) {
  const compiled = ts.transpileModule(read(path), {fileName:path,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
  assert.equal(compiled.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,path);
  const mod={exports:{}};new Function('require','module','exports',compiled.outputText)(name=>{assert.ok(Object.hasOwn(stubs,name),name);return stubs[name];},mod,mod.exports);return mod.exports;
}
const element=(type,props)=>({type,props});
const {PublishingProductLabel}=load('src/marketing/workflow/PublishingWorkspace.tsx',{'react/jsx-runtime':{jsx:element,jsxs:element},'@phosphor-icons/react':{},'../../../shared/marketing-campaign-link-order':{},'../../../shared/marketing-publish-preparation':{},'./publishingWorkspace.css':{}});
const rows=Array.from({length:316},(_,i)=>({idea_name:`Product ${i}`,task_no:`TSK-${i}`,task_name:'Agenda',preview_file_id:'legacy-image',files:[{id:'image-id',mime_type:'image/jpeg',category:'final',status:'ready'}]}));
for(const line of rows){const label=JSON.stringify(PublishingProductLabel({line}));assert.ok(label.includes(line.idea_name));assert.doesNotMatch(label,/"type":"img"|image-id|legacy-image|work_file/);}
console.log('PASS: 316 schedule rows render text only even with legacy media identifiers');
const dashboard=read('src/marketing/pages/MarketingDashboardPage.tsx'),workflow=read('server/marketing/workflow.ts');
assert.doesNotMatch(dashboard,/useWorkQuery<PlanProductsData>\('plan_products'/);
assert.doesNotMatch(dashboard,/\bchooserAgendaPlan\b/);
assert.match(dashboard,/async function exportChooserPdf\(\)[\s\S]*?window\.open\([\s\S]*?await workGet<PlanProductsData>\('plan_products',[\s\S]*?exportCampaignSummaryPdf\(options, popup\)/);
assert.match(dashboard,/onClick=\{\(\) => void exportChooserPdf\(\)\}/);
assert.match(dashboard,/pdfRequest\.current\?\.abort\(\)/);
assert.doesNotMatch(workflow,/preview_file_id/);
assert.doesNotMatch(read('src/marketing/workflow/publishingWorkspace.css'),/publishing-workspace-hero|mzp-product-thumb/);
assert.match(workflow,/and \(\$\{lineId\}='' or l\.id=nullif\(\$\{lineId\},''\)::uuid\)/);
assert.match(workflow,/async function preparationDetail[\s\S]*?const \[line\] = await planLines\(sql, user, '', lineId\)/);
assert.match(workflow,/can_reschedule_agenda_ideas: canRescheduleAgendaIdeas\(row, user, planReviewer\)/);
assert.match(workflow,/canRescheduleIdeas: canRescheduleAgendaIdeas\(plan, user, await canReviewPlan\(sql,user\)\)/);
assert.match(dashboard,/chooserSourceLines\[0\]\?\.can_reschedule_agenda_ideas === true/);
console.log('PASS: preparation avoids redundant product/plan reads, and the editor scopes its SQL to one line');
const {canRescheduleAgendaIdeas}=load('server/marketing/agenda-idea-schedule.ts',{'../../shared/system-access.js':{hasPermission:(u,p)=>u.permissions.includes(p)},'../../shared/marketing-workflow.js':{},'../../shared/marketing-workflow-labels.js':{}});
const owner={id:'owner',permissions:['marketing.agenda.edit']},reviewer={...owner,id:'reviewer'},noPermission={...owner,permissions:[]};const plan={created_by:'owner',kind:'agenda',review_status:'publishing'};
assert.equal(canRescheduleAgendaIdeas(plan,owner,false),true);assert.equal(canRescheduleAgendaIdeas(plan,reviewer,true),true);assert.equal(canRescheduleAgendaIdeas(plan,reviewer,false),false);assert.equal(canRescheduleAgendaIdeas(plan,noPermission,true),false);assert.equal(canRescheduleAgendaIdeas({...plan,kind:'campaign'},owner,true),false);assert.equal(canRescheduleAgendaIdeas({...plan,review_status:'submitted'},owner,true),false);assert.equal(canRescheduleAgendaIdeas({...plan,is_deleted:true},owner,true),false);
console.log('PASS: shared agenda permission preserves owner, reviewer, permission, approval and deletion checks');
