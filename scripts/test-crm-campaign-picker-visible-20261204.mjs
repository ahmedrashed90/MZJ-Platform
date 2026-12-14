// Rebuilt with the December 10 representative report; tests the new inline picker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const file='src/crm/reports/RepresentativeCampaignReport.tsx';
const source=fs.readFileSync(file,'utf8'),css=fs.readFileSync('src/crm/reports/representativeCampaignReport.css','utf8');
assert.match(css,/\.rc-options\{max-height:250px;overflow:auto\}/);assert.doesNotMatch(css,/\.rc-options\{[^}]*position:absolute/);
const compiled=ts.transpileModule(source,{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
assert.equal((compiled.diagnostics||[]).filter(x=>x.category===ts.DiagnosticCategory.Error).length,0);
let state=[],position=0,effectActive=false,effects=[];const jsx=(type,props)=>({type,props:props||{}});
function useState(initial){const i=position++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;return[state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v}];}
function useRef(initial){const i=position++;if(!(i in state))state[i]={current:initial};return state[i];}
const hooks={useState,useRef,useEffect:fn=>{if(effectActive)effects.push(fn)}};
const campaigns=Array.from({length:36},(_,i)=>({id:`campaign-${i}`,name:`Campaign ${i+1}`,detail:'Ad'}));const mod={exports:{}};let lastQuery;
const imports={react:hooks,'react/jsx-runtime':{jsx,jsxs:jsx},'@phosphor-icons/react':Object.fromEntries(['ChartBar','FilePdf','MagnifyingGlass','ArrowClockwise','CaretDown'].map(x=>[x,x])), '../api':{crmFetch:async url=>{lastQuery=new URL(url,'https://example.test').searchParams;return {from:lastQuery.get('from'),to:lastQuery.get('to'),campaigns,users:[{id:'agent-1',name:'Agent One'}]};}}, '../../../shared/marketing-unified-report':{REPORT_CAMPAIGN_START:'2026-11-01',qualityLevel:()=>''}, '../../../shared/crm-representative-campaign-report':{representativeReportPeriod:()=>({})}, './printRepresentativeReport':{printRepresentativeReport:()=>{}}, './representativeCampaignReport.css':{}};
vm.runInNewContext(compiled.outputText,{module:mod,exports:mod.exports,require(name){if(!(name in imports))throw new Error(name);return imports[name]},URLSearchParams,AbortController,Intl,Date});
const render=()=>{position=0;return mod.exports.RepresentativeCampaignReport();};
function nodes(node){if(!node||typeof node!=='object')return[];if(Array.isArray(node))return node.flatMap(nodes);return[node,...Object.values(node.props||{}).flatMap(nodes)];}
function cls(tree,c){return nodes(tree).find(n=>typeof n.props?.className==='string'&&n.props.className.split(/\s+/).includes(c));}
function opts(tree){return nodes(tree).filter(n=>n.props?.className==='rc-option');}function checkbox(node){return nodes(node).find(n=>n.type==='input'&&n.props.type==='checkbox');}
const flush=()=>new Promise(r=>setImmediate(r));render();effectActive=true;render();effectActive=false;effects.forEach(fn=>fn());await flush();let tree=render();assert.equal(opts(tree).length,0);assert.equal(lastQuery.get('from'),'2026-11-01');assert.equal(nodes(tree).filter(n=>n.type==='input'&&n.props.type==='date').length,2);
cls(tree,'rc-picker-button').props.onClick();tree=render();assert.equal(opts(tree).length,36);checkbox(opts(tree)[0]).props.onChange({target:{checked:true}});tree=render();assert.equal(checkbox(opts(tree)[0]).props.checked,true);
const tools=()=>nodes(cls(tree,'rc-picker-tools'));const search=tools().find(n=>n.type==='input');search.props.onChange({target:{value:'Campaign 1'}});tree=render();assert.equal(opts(tree).length,11);tools().find(n=>n.type==='input').props.onChange({target:{value:''}});tree=render();tools().filter(n=>n.type==='button')[0].props.onClick();tree=render();assert.equal(opts(tree).filter(n=>checkbox(n).props.checked).length,30);tools().filter(n=>n.type==='button')[1].props.onClick();tree=render();assert.equal(opts(tree).filter(n=>checkbox(n).props.checked).length,0);console.log('PASS new representative report picker: date fields, closed by default, search, bulk selection, limit and clear.');
