'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const ts=require('typescript');
const {createLoader,scriptedSql}=require('./marketing-workflow-test-support.cjs');
const root=path.resolve(__dirname,'..');
const load=createLoader(root,{'./_marketing-workflow-schema.js':{marketingStrategyCampaignAdGroupLinksReady:async()=>true,marketingStrategyCampaignCreativeLinksReady:async()=>true,marketingStrategyCampaignSharedAdsReady:async()=>true}});
const {projectPublishCatalog,listPublishCatalog,publishCatalogDetails,verifyPublishCatalogAssignments,assertPublishCatalogLinePlatforms}=load('server/_publish-campaign-catalog.ts');
const {publishCatalogProvider}=load('shared/publish-campaign-catalog.ts');
const row=(group='',ad='',extra={})=>({campaign_name:'Official campaign',group_id:group,group_name:group&&`Group ${group}`,ad_id:ad,ad_name:ad&&`Ad ${ad}`,creative_id:ad&&`Creative ${ad}`,objective:'LEADS',group_conflict:false,ad_conflict:false,...extra});
const rows=[row(),row('G1'),row('G2'),row('G1','A1'),row('G1','A2'),row('G2','A3'),row('G2','BAD',{ad_conflict:true}),row('G3','A4',{group_conflict:true})];
const campaignDb=(provider='meta',data=rows)=>scriptedSql([{match:"to_regclass('marketing.ad_tracking_catalog')",rows:[{ready:true}]},{match:'from marketing.ad_tracking_catalog c where c.provider=',check:v=>assert.deepEqual(v,[provider,'account','campaign']),rows:data}]);
// Exercise the real modal handlers without a production API or database.
async function testIncrementalLinkButton(){
 const {campaignLinkBatch}=load('src/marketing/workflow/campaignLinkBatch.ts');
 const groups=[{groupId:'G1',groupName:'Group 1'},{groupId:'G2',groupName:'Group 2'}];
 const ads=[['OLD','G1'],['A1','G1'],['A2','G1'],['A3','G2'],['A4','G1']].map(([adId,groupId])=>({adId,groupId,groupName:groups.find(g=>g.groupId===groupId).groupName,name:adId,kind:'unknown',creativeId:`C-${adId}`,mediaUrls:[],thumbnailUrl:'',videoUrl:'',variantCount:1}));
 const common={groups,ads};
 const result=campaignLinkBatch({...common,lineIds:['ok','empty','wrong','dup1','dup2','occupied'],groupByLine:{ok:'G1',wrong:'G2',dup1:'G1',dup2:'G1',occupied:'G1'},creativeByLine:{ok:'A1',wrong:'A1',dup1:'A2',dup2:'A2',occupied:'OLD'}});
 assert.deepEqual(result.ready,[{lineId:'ok',adGroupId:'G1',adId:'A1'},{lineId:'dup1',adGroupId:'G1',adId:'A2'},{lineId:'dup2',adGroupId:'G1',adId:'A2'},{lineId:'occupied',adGroupId:'G1',adId:'OLD'}]);assert.equal(result.remainingCount,2);assert.equal(result.missingGroupCount,1);assert.equal(result.missingCreativeCount,2);
 // Even the same provider ad can be assigned to every different selected post.
 const ids=Array.from({length:6},(_,i)=>`shared-${i}`);
 const shared=campaignLinkBatch({...common,lineIds:[...ids,ids[0]],groupByLine:Object.fromEntries(ids.map(id=>[id,'G1'])),creativeByLine:Object.fromEntries(ids.map(id=>[id,'OLD']))});assert.equal(shared.ready.length,6);assert.equal(shared.remainingCount,0);
 const slots=[],effects=[],posts=[];let cursor=0,tree,changed=0,failNext=false;
 const jsx=(type,props)=>({type,props:props||{}});
 const hooks={useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],v=>{slots[i]=typeof v==='function'?v(slots[i]):v}];},useEffect(fn,deps){const i=cursor++;const prev=slots[i];if(!prev||deps.some((v,j)=>!Object.is(v,prev.deps[j])))effects.push(()=>{prev?.cleanup?.();slots[i]={deps,cleanup:fn()};});}};
 const campaign={key:'meta:account:campaign',platform:'meta',platformName:'Meta',accountId:'account',accountName:'Account',campaignId:'campaign',campaignName:'Official campaign',refreshedAt:'2026-12-13T10:00:00Z'};
 const details={...campaign,groups,ads,schemaReady:true,creativeSchemaReady:true,sharedAdsReady:true,warnings:[]};
 const oldLink={platform:'meta',accountId:'account',campaignId:'campaign',campaignName:'Official campaign',adGroupId:'G1',adGroupName:'Group 1',adId:'OLD',adName:'OLD',linkedOn:'2026-12-02'};
 const makeLine=(id,day,link=null)=>({id,idea_name:id,platform_code:'instagram',platform_name:'Instagram',plan_id:'plan',strategy_draft_id:'draft',strategy_funding_on:day,task_no:'TSK-1',task_name:'Task',media_kind:'image',strategy_campaign_link:link});
 const lines=[makeLine('old','2026-12-02',oldLink),makeLine('legacy','2026-12-02',{...oldLink,adGroupId:null,adId:null}),...Array.from({length:16},(_,i)=>makeLine(`new${i+1}`,i<8?'2026-12-13':'2026-12-16'))];
 const component=createLoader(root,{'react/jsx-runtime':{jsx,jsxs:jsx},react:hooks,'@phosphor-icons/react':{},'../../components/Modal':{Modal:'Modal'},'./components':{Empty:'Empty',WorkAlert:'WorkAlert',W:{invalid:'Invalid'}},'./api':{showDate:v=>v,workGet:async(_action,params)=>params.campaignId?details:{rows:[campaign]},workPost:async(action,payload)=>{posts.push({action,payload});if(failNext){failNext=false;throw new Error('Server rejected');}}},'../api':{},'./PlanExecutorDates':{},'./TaskDetail':{},'./StrategyProductsTable':{},'./strategyDrafts.css':{},'./PublishingWorkspace':{PublishingProductLabel:'PublishingProductLabel',PublishingPlatformIcon:'PublishingPlatformIcon'}})('src/marketing/workflow/StrategyDrafts.tsx').StrategyCampaignLinkModal;
 const render=()=>{cursor=0;tree=component({lines,canExceptTiming:true,onClose:()=>{},onChanged:()=>{changed++;}});for(const effect of effects.splice(0))effect();};
 const nodes=n=>Array.isArray(n)?n.flatMap(nodes):n&&typeof n==='object'?[n,...nodes(n.props?.children)]:[];
 const find=fn=>nodes(tree).find(fn);
 const text=n=>Array.isArray(n)?n.map(text).join(''):typeof n==='string'||typeof n==='number'?String(n):n&&typeof n==='object'?text(n.props?.children):'';
 const button=()=>find(n=>n.type==='button'&&n.props.className==='primary'&&text(n).startsWith('ربط'));
 const checkbox=id=>find(n=>n.type==='input'&&n.props['aria-label']===`اختيار ${id}`);
 const select=(id,group,ad)=>{find(n=>n.type==='select'&&n.props['aria-label']===`المجموعة الإعلانية للبوست ${id}`).props.onChange({target:{value:group}});render();find(n=>n.type==='select'&&n.props['aria-label']===`الكرييتيف للبوست ${id}`).props.onChange({target:{value:ad}});render();};
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 render();assert(button().props.disabled);await flush();render();find(n=>n.type==='input'&&n.props.type==='radio').props.onChange();render();await flush();render();
 assert(!checkbox('old'),'linked posts are collapsed by default');
 find(n=>n.type==='button'&&text(n).startsWith('عرض المنشورات المرتبطة')).props.onClick();render();
 assert(!checkbox('old').props.checked);assert(!checkbox('legacy').props.checked&&!checkbox('new16').props.checked,'nothing is pre-selected');for(const id of ['legacy',...Array.from({length:16},(_,i)=>`new${i+1}`)]){checkbox(id).props.onChange({target:{checked:true}});render();}assert(checkbox('legacy').props.checked);assert(checkbox('new16').props.checked);assert(button().props.disabled,'no valid assignments: explicit disabled state, not a silent save failure');
 button().props.onClick();await flush();render();assert.equal(posts.length,0,'no invalid submission');
 select('new1','G1','A1');select('new2','G1','A2');select('new3','G1','A2');select('new4','G1','OLD');select('new16','G2','A3');
 assert(!button().props.disabled);assert.match(text(button()),/ربط 5 منشور/);button().props.onClick();await flush();render();
 assert.equal(posts.length,1);assert.equal(posts[0].action,'strategy_link_campaign');assert.deepEqual(posts[0].payload.lineIds,['new1','new2','new3','new4','new16']);assert.deepEqual(posts[0].payload.lineAssignments,[{lineId:'new1',adGroupId:'G1',adId:'A1'},{lineId:'new2',adGroupId:'G1',adId:'A2'},{lineId:'new3',adGroupId:'G1',adId:'A2'},{lineId:'new4',adGroupId:'G1',adId:'OLD'},{lineId:'new16',adGroupId:'G2',adId:'A3'}]);assert.equal(changed,1);
 for(const id of posts[0].payload.lineIds)assert(!checkbox(id).props.checked);
 assert(checkbox('legacy').props.checked);assert(!checkbox('old').props.checked);assert.deepEqual(lines[0].strategy_campaign_link,oldLink);
 // Same ad reused again on a later funding date, with retry and other rows left intact.
 select('new5','G1','OLD');select('new12','G1','OLD');assert.match(text(button()),/ربط 2 منشور/);failNext=true;button().props.onClick();await flush();render();assert.equal(changed,1);assert(checkbox('new5').props.checked&&checkbox('new12').props.checked);button().props.onClick();await flush();render();assert.equal(changed,2);assert.deepEqual(posts.at(-1).payload.lineIds,['new5','new12']);assert(!checkbox('new5').props.checked&&!checkbox('new12').props.checked);assert(checkbox('new6').props.checked);
 // A legacy partial link may have an on-time original first link date. Selecting
 // a waiver must not block completion or invent a late exception.
 select('legacy','G1','A1');const waiver=find(n=>n.type==='input'&&n.props.type==='checkbox'&&!n.props['aria-label']);assert(waiver);waiver.props.onChange({target:{checked:true}});render();assert(!button().props.disabled);
 // The migration guard still blocks incomplete schema, independently of waiver.
 details.sharedAdsReady=false;render();assert(button().props.disabled);details.sharedAdsReady=true;render();assert(!button().props.disabled);
 button().props.onClick();await flush();render();assert.deepEqual(posts.at(-1).payload.lineIds,['legacy']);assert(!('timingExceptionReason' in posts.at(-1).payload));assert.equal(changed,3);assert.equal(lines[1].strategy_campaign_link.linkedOn,'2026-12-02');
 console.log('PASS link button: 18 posts across funding dates, repeated/previously linked ads accepted, incomplete rows retained, old links preserved, retry and migration guard.');
}
(async()=>{
 for(const [code,name,provider] of [['facebook','', 'meta'],['instagram','','meta'],['tiktok','','tiktok'],['snapchat','','snapchat'],['google_ads','','google'],['youtube','','google'],['custom','سناب شات','snapchat']])assert.equal(publishCatalogProvider(code,name),provider);
 assert.equal(publishCatalogProvider('whatsapp',''),'');
 const projected=projectPublishCatalog(rows);assert.deepEqual(projected.groups.map(x=>[x.groupId,x.adCount]),[['G1',2],['G2',1]]);assert.deepEqual(projected.ads.map(x=>x.adId),['A1','A2','A3']);assert(projected.warnings.length);assert(projected.ads.every(a=>a.spend===null&&a.leads===null));
 const listDb=scriptedSql([{match:"to_regclass('marketing.ad_tracking_catalog')",rows:[{ready:true}]},{match:'select distinct on (provider,account_id,campaign_id)',check:v=>assert.deepEqual(v,['meta','meta']),rows:[{provider:'meta',account_id:'account',campaign_id:'campaign',campaign_name:'Same Name',objective:'LEADS',refreshed_at:'2026-12-09T20:00:00Z'},{provider:'meta',account_id:'account2',campaign_id:'campaign2',campaign_name:'Same Name',objective:'LEADS',refreshed_at:'2026-12-09T20:00:00Z'}]},{match:"to_regclass('marketing.ad_tracking_sync_state')",rows:[{ready:true}]},{match:"overview->'accounts'",rows:[{provider:'meta',accounts:[{id:'account',name:'Account one'}],campaigns:[{id:'campaign',accountId:'act_account',startTime:'2026-11-01T12:00:00Z'},{id:'campaign2',accountId:'account2',startTime:'2026-10-31T12:00:00Z'}]}]}]);
 const list=await listPublishCatalog(listDb,'meta');listDb.assertDone();assert.equal(list.rows.length,2);assert.notEqual(list.rows[0].key,list.rows[1].key);assert.equal(list.rows[0].accountName,'Account one');assert.equal(list.rows[1].accountName,'account2');assert.equal(list.rows[0].startDate,'2026-11-01');assert.equal(list.rows[1].startDate,'2026-10-31');
 for(const provider of ['meta','tiktok','snapchat','google']){
   const db=campaignDb(provider);const detail=await publishCatalogDetails(db,provider,'account','campaign');db.assertDone();assert.equal(detail.ads.length,3);assert(detail.schemaReady&&detail.creativeSchemaReady&&detail.sharedAdsReady);
   const verifyDb=campaignDb(provider);const verified=await verifyPublishCatalogAssignments(verifyDb,provider,'account','campaign',[{lineId:'line1',adGroupId:'G1',adId:'A1',adName:'FORGED',adGroupName:'FORGED'}]);verifyDb.assertDone();assert.deepEqual(verified,{campaignName:'Official campaign',assignments:[{lineId:'line1',adGroupId:'G1',adGroupName:'Group G1',adId:'A1',adName:'Ad A1',creativeId:'Creative A1'}]});
 }
 const assignment={lineId:'line1',adGroupId:'G1',adId:'A1'};
 await assert.rejects(verifyPublishCatalogAssignments(campaignDb(),'meta','account','campaign',[{...assignment,adGroupId:'G2'}]),/لا يتبع/);
 await assert.rejects(verifyPublishCatalogAssignments(campaignDb(),'meta','account','campaign',[{...assignment,adGroupId:'G2',adId:'BAD'}]),/لا يتبع/);
 const repeated=await verifyPublishCatalogAssignments(campaignDb(),'meta','account','campaign',[assignment,{...assignment,lineId:'line2'}]);assert.deepEqual(repeated.assignments.map(a=>[a.lineId,a.adId]),[['line1','A1'],['line2','A1']]);
 await assert.rejects(verifyPublishCatalogAssignments(campaignDb(),'meta','account','campaign',[assignment,{...assignment,adId:'A2'}]),/تكرار نفس المنشور/);
 await assert.rejects(verifyPublishCatalogAssignments(campaignDb('google',[row('','',{objective:'PERFORMANCE_MAX'})]),'google','account','campaign',[assignment]),/لا يتبع/);
 await assert.rejects(publishCatalogDetails(campaignDb('meta',[]),'meta','account','campaign'),/غير موجودة/);
 assertPublishCatalogLinePlatforms('meta',[{platform_code:'facebook'},{platform_code:'instagram'}]);assertPublishCatalogLinePlatforms('google',[{platform_code:'youtube'},{platform_code:'google_ads'}]);
 assert.throws(()=>assertPublishCatalogLinePlatforms('meta',[{platform_code:'tiktok'}]),/مختلفة/);
 const read=f=>fs.readFileSync(path.join(root,f),'utf8');
 const modal=read('src/marketing/workflow/StrategyDrafts.tsx');assert(modal.includes("workGet<PublishCatalogList>('publish_campaign_catalog'"));assert(modal.includes("workGet<PublishCatalogDetails>('publish_campaign_catalog'"));assert(!modal.includes('/api/campaign-insights'));assert(!modal.includes("resource: 'campaign_report'"));assert(modal.includes('previewAds.find(item=>item.adId===ad.adId&&item.groupId===ad.groupId)'));
 for(const [file,fn] of [['server/marketing/workflow.ts','async function savePrepCampaignLink'],['server/marketing/strategy-drafts.ts','export async function linkStrategyCampaign']]){
  const source=read(file);const segment=source.slice(source.indexOf(fn),source.indexOf('\n}\n',source.indexOf(fn)));
  assert(segment.includes('verifyPublishCatalogAssignments'));assert(segment.includes('assertPublishCatalogLinePlatforms(platform,valid)'));assert(!segment.includes('_campaign-ad-choices'));assert(!segment.includes('body.campaignName'));assert(!segment.includes('line_id<>all(${lineIds}::uuid[])'));assert(!segment.includes('set ad_id=null'));assert(segment.includes('marketingStrategyCampaignSharedAdsReady(sql)'));assert(!segment.includes('linked_on=excluded.linked_on'));assert(segment.includes('on conflict(line_id) do update'));assert(segment.includes("['publishing', 'published']"));
 }
 assert(!/\b(?:insert into|update|delete from|alter table)\s+marketing\./i.test(read('server/_publish-campaign-catalog.ts')));
 await testIncrementalLinkButton();
 for(const f of ['src/marketing/workflow/campaignLinkBatch.ts','shared/publish-campaign-catalog.ts','server/_publish-campaign-catalog.ts','server/marketing/workflow.ts','server/marketing/strategy-drafts.ts','src/marketing/workflow/StrategyDrafts.tsx','src/marketing/pages/MarketingDashboardPage.tsx']){
 const res=ts.transpileModule(read(f),{fileName:f,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}});
 assert.equal((res.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,`${f} syntax`);
 }
 console.log('PASS Direct Publish catalog selection and save validation for all four providers; exact IDs, shared ads, no reporting range, historical identities, approval and original link date retained');
})().catch(e=>{console.error(e);process.exitCode=1});
