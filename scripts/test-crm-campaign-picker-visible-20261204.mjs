import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source=fs.readFileSync('src/crm/components/CrmCampaignPerformance.tsx','utf8');
const css=fs.readFileSync('src/crm/components/CrmCampaignPerformance.css','utf8');
assert.doesNotMatch(source,/<details|<summary|position:absolute/,'The picker must be inline, not hidden in a popup');
assert.match(source,/<div className="crm-campaign-options" role="group"/);
assert.match(css,/\.crm-campaign-report \.crm-campaign-options\{position:static;/);
assert.doesNotMatch(css,/\.crm-campaign-report \.crm-campaign-options\{position:absolute/);
const compiled=ts.transpileModule(source,{
 fileName:'CrmCampaignPerformance.tsx',reportDiagnostics:true,
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
});
const parseErrors=compiled.diagnostics?.filter(x=>x.category===ts.DiagnosticCategory.Error)||[];
assert.equal(parseErrors.length,0,'TSX must parse');

let hookState=[],hookIndex=0,runEffects=false,effects=[];
const jsx=(type,props)=>({type,props:props||{}});
function useState(initial){
 const position=hookIndex++;
 if(!(position in hookState))hookState[position]=initial;
 return [hookState[position],value=>{hookState[position]=typeof value==='function'?value(hookState[position]):value}];
}
const hooks={useState,useMemo:callback=>callback(),useEffect:effect=>{if(runEffects)effects.push(effect)}};
const campaignList=Array.from({length:36},(_,index)=>({id:`campaign-${index}`,name:`Campaign ${index+1}`,planNo:'Meta',platform:index%2?'snapchat':'meta',accountId:'acc',accountName:'Account'}));
const module={exports:{}};
const imports={
 'react':hooks,
 'react/jsx-runtime':{jsx,jsxs:jsx},
 '@phosphor-icons/react':Object.fromEntries(['ChartBar','FilePdf','MagnifyingGlass','ArrowClockwise'].map(name=>[name,name])),
 '../api':{crmFetch:async()=>({campaigns:campaignList,users:[{id:'agent-1',name:'Agent One'}]})},
 '../../marketing/reporting/campaignInsightsPdf':{printCampaignInsightsPdf:()=>{}},
 '../../marketing/reporting/campaignInsightsTypes':{countText:x=>String(x),percentText:x=>String(x),qualityLabel:()=>'',platformText:x=>x},
 './CrmCampaignPerformance.css':{},
};
vm.runInNewContext(compiled.outputText,{module,exports:module.exports,require(name){if(!(name in imports))throw new Error(`Unexpected import ${name}`);return imports[name]},URLSearchParams});
const Component=module.exports.CrmCampaignPerformance;
function render(){hookIndex=0;return Component()}
function allNodes(node){if(!node||typeof node!=='object')return[];if(Array.isArray(node))return node.flatMap(allNodes);return[node,...Object.values(node.props||{}).flatMap(allNodes)]}
function firstByClass(tree,name){return allNodes(tree).find(x=>typeof x.props?.className==='string' && x.props.className.split(/\s+/).includes(name))}
function options(tree){const group=firstByClass(tree,'crm-campaign-options');return allNodes(group).filter(x=>typeof x.props?.className==='string'&&x.props.className.split(/\s+/).includes('crm-campaign-option')&&!x.props.className.includes('detail'))}
let tree=render();
runEffects=true;render();runEffects=false;
assert.equal(effects.length,1);
await Promise.all(effects.map(e=>e()));
await new Promise(resolve=>setImmediate(resolve));
tree=render();
assert.equal(options(tree).length,36,'Campaigns must be visible without clicking or searching');
const first=options(tree)[0];
const firstCheckbox=allNodes(first).find(x=>x.type==='input'&&x.props?.type==='checkbox');
firstCheckbox.props.onChange({target:{checked:true}});
tree=render();
assert.equal(allNodes(tree).filter(x=>x.type==='input'&&x.props?.type==='checkbox'&&x.props.checked).length,1);
const selectAll=firstByClass(tree,'crm-campaign-pick-all');
const selectAllCheckbox=allNodes(selectAll).find(x=>x.type==='input');
selectAllCheckbox.props.onChange({target:{checked:true}});
tree=render();
let picked=options(tree).map(row=>allNodes(row).find(x=>x.type==='input'&&x.props.type==='checkbox'));
assert.equal(picked.filter(x=>x.props.checked).length,30,'Bulk selection must cap at 30');
assert.equal(picked.filter(x=>x.props.disabled).length,6,'Unselected rows must lock at limit');
const clear=firstByClass(tree,'crm-campaign-clear');
clear.props.onClick();
tree=render();
assert.equal(options(tree).filter(row=>allNodes(row).some(x=>x.type==='input'&&x.props?.checked)).length,0,'Clear must reset selection');
console.log('PASS: inline visible 36 campaigns; selectable; 30 max; no disappearing selection; clear resets');
