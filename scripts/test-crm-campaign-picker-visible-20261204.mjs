import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source=fs.readFileSync('src/crm/components/CrmCampaignPerformance.tsx','utf8');
const css=fs.readFileSync('src/crm/components/CrmCampaignPerformance.css','utf8');
assert.doesNotMatch(source,/<details|<summary|position:absolute/,'Campaign picker must remain inline, not clipped behind a popup');
assert.match(source,/aria-expanded=\{pickerOpen\}/);
assert.match(source,/<div className="crm-campaign-options" role="group"/);
assert.match(css,/\.crm-campaign-report \.crm-campaign-options\{position:static;/);
assert.doesNotMatch(css,/\.crm-campaign-report \.crm-campaign-options\{position:absolute/);
const compiled=ts.transpileModule(source,{
 fileName:'CrmCampaignPerformance.tsx',reportDiagnostics:true,
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
});
assert.equal((compiled.diagnostics||[]).filter(x=>x.category===ts.DiagnosticCategory.Error).length,0);
let state=[],position=0,effectActive=false,effects=[];
const jsx=(type,props)=>({type,props:props||{}});
function useState(initial){const i=position++;if(!(i in state))state[i]=initial;return[state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v}]}
const hooks={useState,useMemo:fn=>fn(),useEffect:fn=>{if(effectActive)effects.push(fn)}};
const campaigns=Array.from({length:36},(_,i)=>({id:`campaign-${i}`,name:`Campaign ${i+1}`,planNo:'Ad',platform:i%2?'snapchat':'meta',accountId:'acc',accountName:'Account'}));
const mod={exports:{}};
const imports={
 react:hooks,'react/jsx-runtime':{jsx,jsxs:jsx},
 '@phosphor-icons/react':Object.fromEntries(['ChartBar','FilePdf','MagnifyingGlass','ArrowClockwise','CaretDown','CaretLeft','CaretRight','X','FunnelSimple'].map(x=>[x,x])),
 '../api':{crmFetch:async()=>({campaigns,users:[{id:'agent-1',name:'Agent One'}]})},
 '../../marketing/reporting/campaignInsightsPdf':{printCampaignInsightsPdf:()=>{}},
 '../../marketing/reporting/campaignInsightsTypes':{countText:x=>String(x),percentText:x=>String(x),qualityLabel:()=>'',platformText:x=>x},
 './CrmCampaignPerformance.css':{},
};
vm.runInNewContext(compiled.outputText,{module:mod,exports:mod.exports,require(name){if(!(name in imports))throw new Error(name);return imports[name]},URLSearchParams});
const Component=mod.exports.CrmCampaignPerformance;
const render=()=>{position=0;return Component()};
function allNodes(node){if(!node||typeof node!=='object')return[];if(Array.isArray(node))return node.flatMap(allNodes);return[node,...Object.values(node.props||{}).flatMap(allNodes)]}
function firstClass(tree,c){return allNodes(tree).find(n=>typeof n.props?.className==='string'&&n.props.className.split(/\s+/).includes(c))}
function options(tree){const group=firstClass(tree,'crm-campaign-options');return allNodes(group).filter(n=>typeof n.props?.className==='string'&&n.props.className.split(/\s+/).includes('crm-campaign-option'))}
function inputOf(node){return allNodes(node).find(n=>n.type==='input'&&n.props.type==='checkbox')}
let tree=render();
effectActive=true;render();effectActive=false;
assert.equal(effects.length,1);await Promise.all(effects.map(fn=>fn()));await new Promise(r=>setImmediate(r));
tree=render();
assert.equal(options(tree).length,0,'Large campaign selector should be closed by default');
const open=firstClass(tree,'crm-campaign-toggle');open.props.onClick();
tree=render();assert.equal(options(tree).length,8,'Only one compact page should be rendered');
assert.equal(inputOf(options(tree)[0]).props.checked,false);
inputOf(options(tree)[0]).props.onChange({target:{checked:true}});
tree=render();assert.equal(inputOf(options(tree)[0]).props.checked,true);
assert.equal(firstClass(tree,'crm-campaign-selected-item').props.title,'إزالة Campaign 1');
const next=allNodes(firstClass(tree,'crm-campaign-page-buttons')).find(n=>n.type==='button'&&n.props?.['aria-label']==='الصفحة التالية');
next.props.onClick();tree=render();assert.equal(options(tree).length,8,'Next page should be exactly 8 campaigns');
const search=allNodes(firstClass(tree,'crm-campaign-search')).find(n=>n.type==='input');
search.props.onChange({target:{value:'Campaign 1'}});tree=render();
assert.equal(options(tree).length,8,'Searching across 11 campaigns still returns one page');
const platform=allNodes(firstClass(tree,'crm-campaign-platform-filter')).find(n=>n.type==='select');
platform.props.onChange({target:{value:'meta'}});tree=render();
assert.ok(options(tree).length>0&&options(tree).length<=8,'Platform filter should reduce options');
platform.props.onChange({target:{value:'all'}});
allNodes(firstClass(tree,'crm-campaign-search')).find(n=>n.type==='input').props.onChange({target:{value:''}});
tree=render();
inputOf(firstClass(tree,'crm-campaign-pick-all')).props.onChange({target:{checked:true}});
tree=render();
assert.equal(firstClass(tree,'crm-campaign-selection-summary').props.children.length>0,true);
assert.equal(allNodes(firstClass(tree,'crm-campaign-selected')).filter(n=>typeof n.props?.className==='string'&&n.props.className==='crm-campaign-selected-item').length,4,'Show at most four chips by default');
assert.ok(allNodes(firstClass(tree,'crm-campaign-selected')).find(n=>n.props?.className==='crm-campaign-show-selected'));
assert.equal(inputOf(options(tree)[0]).props.checked,true);
assert.equal(inputOf(options(tree)[0]).props.disabled,false);
const clear=firstClass(tree,'crm-campaign-clear');clear.props.onClick();tree=render();
assert.equal(allNodes(firstClass(tree,'crm-campaign-selected')).filter(n=>n.props?.className==='crm-campaign-selected-item').length,0);
console.log('PASS: compact inline picker, 8/page, search, platform filter, selected chips, clear, non-clipped design');
