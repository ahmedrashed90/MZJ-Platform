import { getSql } from './_db.js';
import { crmLeadScopeSql, userScope } from './_crm-utils.js';
import type { SessionUser } from './_auth.js';

type Sql = ReturnType<typeof getSql>;
const text = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 500) : '';
const first = (...values: unknown[]) => values.map(text).find(Boolean) || '';
export const trackingRef = (value: unknown) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text(value)) ? text(value).toLowerCase() : '';
export function trackingProvider(value: unknown) {
  const v = text(value).toLowerCase();
  if (['meta','meta_lead','facebook','facebook_lead','instagram','instagram_lead','fb','ig'].includes(v)) return 'meta';
  if (['snapchat','snapchat_lead','snap'].includes(v)) return 'snapchat';
  if (['tiktok','tiktok_lead','tt'].includes(v)) return 'tiktok';
  if (['google','google_ads','google_lead','google_ads_lead','youtube','youtube_lead'].includes(v)) return 'google';
  if (['x','twitter','x_ads','twitter_ads'].includes(v)) return 'x';
  if (['linkedin','linkedin_ads','linkedin_lead'].includes(v)) return 'linkedin';
  return '';
}
export function trackingId(value: unknown, kind: string, provider: string) {
  const v=text(value);
  // Never accept a rounded/scientific identifier or a number converted through JS.
  if (!v || /^\d+(?:\.\d+)?e[+-]?\d+$/i.test(v) || /[\s\u0000-\u001f]/.test(v)) return '';
  if(provider!=='meta') return v;
  const prefix:Record<string,RegExp>={account:/^act_/i,campaign:/^c:/i,group:/^as:/i,ad:/^ag:/i,form:/^f:/i,lead:/^l:/i};
  return v.replace(prefix[kind] || /$^/, '');
}
export async function trackingReady(sql:Sql) {
  const [row]=await sql<{ready:boolean}[]>`select to_regclass('marketing.ad_tracking_config') is not null as ready`;
  return Boolean(row?.ready);
}
export async function trackingStart(sql:Sql):Promise<string|null> {
  if (!await trackingReady(sql)) return null;
  const [row]=await sql<{start:string|null}[]>`select activated_at::text as start from marketing.ad_tracking_config where singleton=true`;
  return row?.start || null;
}
export function validTrackingDate(value:unknown):string {
  const v=text(value);
  // Accept only a timestamp with a zone, not ambiguous locale dates or import time fallback.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(v)) return '';
  const ms=Date.parse(v);return Number.isFinite(ms)?new Date(ms).toISOString():'';
}
export function readTrackingIdentity(payload:any,sourceCode:string,routeSource:string) {
  const form=routeSource==='marketing-form'&&payload?.provider==='marketing_lead_form';
  const sheet=payload?.provider==='tsv_sheet'&&payload?.trackingVersion==='forward-v1';
  if (!form&&!sheet) return null;
  const provider=trackingProvider(form?payload?.raw?.formSource:sourceCode);
  if(!provider) return null;
  const date=validTrackingDate(form?payload?.trackingOccurredAt:payload?.leadCreatedAt);
  if(!date) return null;
  const id=(kind:string,...values:unknown[])=>trackingId(first(...values),kind,provider);
  // A Google ad that lands on the website carries only the numeric campaign/ad IDs
  // (utm_campaign={campaignid}, utm_content={creative}); readable names are ignored.
  const numeric=(value:unknown)=>/^\d{1,20}$/.test(text(value))?text(value):'';
  const googleForm=form&&provider==='google'&&!trackingRef(payload.trackingRef);
  const formCampaignId=googleForm?numeric(payload.raw?.campaignName):'';
  const formAdId=formCampaignId?numeric(payload.raw?.adId):'';
  return {provider,sourceCode,intake:form?'mzj_form':'sheet',date,
    accountId:form?'':id('account',payload.adAccountId,payload.account_id),
    campaignId:form?formCampaignId:id('campaign',payload.campaignId,payload.campaign_id),
    campaignName:form?'':first(payload.originalCampaignName,payload.original_campaign_name),
    groupId:form?'':id('group',payload.adGroupId,payload.adSetId,payload.ad_group_id),
    groupName:form?'':first(payload.adGroupName,payload.ad_group_name),
    adId:form?formAdId:id('ad',payload.adId,payload.ad_id),adName:form?'':first(payload.adName,payload.ad_name),
    formId:form?first(payload.raw?.formId):id('form',payload.formId,payload.form_id),
    formName:form?'':first(payload.formName,payload.form_name),
    externalLeadId:form?first(payload.raw?.formLeadId):id('lead',payload.externalLeadId,payload.external_lead_id),
    ref:form?trackingRef(payload.trackingRef):''};
}
// Independent, forward-only write. No CRM row or old event is modified by tracking.
export async function recordForwardAdEvent(sql:Sql,routeSource:string,eventKey:string,payload:any,sourceCode:string,lead:any,request:any,createdLead:boolean) {
  const identity=readTrackingIdentity(payload,sourceCode,routeSource);
  if(!identity) return;
  const start=await trackingStart(sql);
  if(!start||Date.parse(identity.date)<Date.parse(start)||Date.parse(identity.date)>Date.now()+300000||payload?.isTestLead===true||payload?.is_test_lead===true) return;
  // Require a genuinely new import event received since activation (not a retry of an old event).
  // Form submission date is server generated. Never attribute old requests to a later advertisement.
  const [inbound]=await sql<{received:boolean}[]>`select exists(select 1 from integrations.inbound_events i where i.source=${routeSource} and i.event_key=${eventKey} and i.received_at>=${start}::timestamptz) as received`;
  if(!inbound?.received) return;
  if(identity.intake==='mzj_form'&&identity.ref){
    const [link]=await sql<{valid:boolean}[]>`select exists(select 1 from marketing.ad_tracking_form_links where ref::text=${identity.ref} and provider=${identity.provider} and form_id::text=${identity.formId}) as valid`;
    if(!link?.valid) identity.ref='';
  }
  // For a pre-existing customer, record only a genuinely new request; never link a historical request.
  // Subsequent events for customers acquired after activation can be retained without claiming their sale.
  const requestId=createdLead && request?.id && request?.metadata?.eventKey===eventKey && Date.parse(String(request.opened_at || request.created_at || ''))>=Date.parse(start) ? String(request.id) : null;
  if(!requestId && !(Date.parse(String(lead.created_at || ''))>=Date.parse(start))) return;
  await sql`insert into marketing.ad_tracking_events(route_source,event_key,provider,source_code,intake,external_lead_id,account_id,campaign_id,campaign_name,group_id,group_name,ad_id,ad_name,form_id,form_name,tracking_ref,occurred_at,lead_id,request_id)
  values(${routeSource},${eventKey},${identity.provider},${sourceCode},${identity.intake},${identity.externalLeadId},${identity.accountId},${identity.campaignId},${identity.campaignName},${identity.groupId},${identity.groupName},${identity.adId},${identity.adName},${identity.formId},${identity.formName},${identity.ref},${identity.date}::timestamptz,${lead.id}::uuid,${requestId}::uuid) on conflict do nothing`;
}
export function destinationTrackingRef(value:unknown) {
  try {const url=new URL(text(value));return url.protocol==='https:'&&/^\/forms\/[a-z0-9-]+\/?$/.test(url.pathname)?trackingRef(url.searchParams.get('mzj_ref')):'';}catch{return '';}
}
// Catalog contains provider-verified relationships, not inferred from customers or vehicle names.
export async function syncTrackingCatalog(sql:Sql,providerInput:string,accountInput:string,campaignInput:string,details:any,campaignName='',objective='',discoveryOnly=false) {
  const provider=trackingProvider(providerInput==='youtube'?'google':providerInput);
  if(!provider||!await trackingReady(sql))return;
  const account=trackingId(accountInput,'account',provider),campaign=trackingId(campaignInput,'campaign',provider);
  if(!account||!campaign)return;
  const rows:Array<Record<string,string>>=[];
  const add=(groupId:string,groupName:string,adId:string,adName:string,creativeId:string,destination:string)=>rows.push({provider,account_id:account,campaign_id:campaign,campaign_name:text(campaignName),group_id:groupId,group_name:groupName,ad_id:adId,ad_name:adName,creative_id:creativeId,objective:text(objective),destination_url:destination,destination_ref:destinationTrackingRef(destination)});
  add('','','','','','');
  for(const g of details?.groups||[]){const gid=trackingId(g.groupId,'group',provider);if(gid)add(gid,text(g.groupName),'','','','');}
  for(const ad of details?.ads||[]){const gid=trackingId(ad.groupId,'group',provider),aid=trackingId(ad.adId,'ad',provider);if(gid&&aid)add(gid,text(ad.groupName),aid,text(ad.name),text(ad.creativeId),text(ad.destinationUrl));}
  // Avoid duplicate rows from a provider response. Retain last-known identity for inactive ads.
  const unique=[...new Map(rows.map(r=>[JSON.stringify([r.group_id,r.ad_id]),r])).values()];
  // Verify a returned reference against the registered form slug before storing it.
  const refs=[...new Set(unique.map(r=>r.destination_ref).filter(Boolean))];
  const links=refs.length?await sql<{ref:string;form_slug:string;provider:string}[]>`select ref::text,form_slug,provider from marketing.ad_tracking_form_links where ref::text=any(${refs}::text[])`:[];
  for(const r of unique){if(r.destination_ref){const l=links.find(x=>x.ref===r.destination_ref&&x.provider===provider);if(!l||new URL(r.destination_url).pathname.replace(/\/$/,'')!==`/forms/${l.form_slug}`)r.destination_ref='';}}
  for(let i=0;i<unique.length;i+=100){const chunk=unique.slice(i,i+100);await sql`insert into marketing.ad_tracking_catalog ${sql(chunk,'provider','account_id','campaign_id','campaign_name','group_id','group_name','ad_id','ad_name','creative_id','objective','destination_url','destination_ref')}
    on conflict(provider,account_id,campaign_id,group_id,ad_id) do update set
      campaign_name=coalesce(nullif(excluded.campaign_name,''),marketing.ad_tracking_catalog.campaign_name),
      group_name=coalesce(nullif(excluded.group_name,''),marketing.ad_tracking_catalog.group_name),
      ad_name=coalesce(nullif(excluded.ad_name,''),marketing.ad_tracking_catalog.ad_name),
      creative_id=coalesce(nullif(excluded.creative_id,''),marketing.ad_tracking_catalog.creative_id),
      objective=coalesce(nullif(excluded.objective,''),marketing.ad_tracking_catalog.objective),
      destination_url=coalesce(nullif(excluded.destination_url,''),marketing.ad_tracking_catalog.destination_url),
      destination_ref=case when excluded.destination_url<>'' then excluded.destination_ref else marketing.ad_tracking_catalog.destination_ref end,refreshed_at=now()
      where not ${discoveryOnly}`;
    const destinations=chunk.filter(r=>r.destination_ref).map(r=>({ref:r.destination_ref,provider:r.provider,account_id:r.account_id,campaign_id:r.campaign_id,group_id:r.group_id,ad_id:r.ad_id}));
    if(destinations.length) await sql`insert into marketing.ad_tracking_form_destinations ${sql(destinations,'ref','provider','account_id','campaign_id','group_id','ad_id')} on conflict do nothing`;
  }
}
export async function bindTrackingLink(sql:Sql,providerInput:string,body:any) {
  if(!await trackingReady(sql))throw new Error('نفذ ترحيل التتبع أولاً');
  const provider=trackingProvider(providerInput==='youtube'?'google':providerInput),ref=trackingRef(body.ref);
  const account=trackingId(body.adAccountId,'account',provider),campaign=trackingId(body.campaignId,'campaign',provider),group=trackingId(body.groupId,'group',provider),ad=trackingId(body.adId,'ad',provider);
  if(!provider||!ref||!account||!campaign||!group||!ad)throw new Error('بيانات الربط غير مكتملة');
  const [row]=await sql<{ref:string}[]>`update marketing.ad_tracking_form_links f set manual_account_id=${account},manual_campaign_id=${campaign},manual_group_id=${group},manual_ad_id=${ad}
    where f.ref::text=${ref} and f.provider=${provider} and (f.manual_ad_id='' or (f.manual_account_id=${account} and f.manual_campaign_id=${campaign} and f.manual_group_id=${group} and f.manual_ad_id=${ad}))
    and exists(select 1 from marketing.ad_tracking_catalog a where a.provider=${provider} and a.account_id=${account} and a.campaign_id=${campaign} and a.group_id=${group} and a.ad_id=${ad})
    and not exists(select 1 from marketing.ad_tracking_form_destinations a where a.ref=${ref} and (a.provider,a.account_id,a.campaign_id,a.group_id,a.ad_id)<>(${provider},${account},${campaign},${group},${ad})) returning f.ref::text`;
  if(!row)throw new Error('الرابط غير موجود، أو مرتبط بإعلان آخر، أو لم تتم قراءة الإعلان بعد');
  return {ok:true,ref:row.ref};
}
export async function campaignTrackingRows(sql:Sql,providerInput:string,accountInput:string,campaignInput:string,from:string,to:string) {
  const start=await trackingStart(sql),provider=trackingProvider(providerInput==='youtube'?'google':providerInput);
  if(!start||!provider)return {start,rows:[]};
  const account=trackingId(accountInput,'account',provider),campaign=trackingId(campaignInput,'campaign',provider);
  const rows=await sql<any[]>`select e.verified_group_id as "groupId",e.verified_ad_id as "adId",e.lead_id::text as "leadId",e.request_id::text as "requestId",r.status_label as status
    from marketing.ad_tracking_resolved e join crm.leads l on l.id=e.lead_id and not l.is_deleted
    left join crm.service_requests r on r.id=e.request_id and r.lead_id=e.lead_id
    where e.provider=${provider} and e.verified_account_id=${account} and e.verified_campaign_id=${campaign}
    and e.occurred_at>=${start}::timestamptz and (${from}='' or (e.occurred_at at time zone 'Asia/Riyadh')::date>=nullif(${from},'')::date)
    and (${to}='' or (e.occurred_at at time zone 'Asia/Riyadh')::date<=nullif(${to},'')::date)`;
  // Return aggregates only, never customer identifiers to marketing UI.
  const stats=(items:any[])=>{const ids=new Set(items.map(r=>r.leadId));const sold=new Set(items.filter(r=>r.status==='تم البيع').map(r=>r.leadId));const qualified=new Set(items.filter(r=>r.status==='مؤهل'&&!sold.has(r.leadId)).map(r=>r.leadId));const unqualified=new Set(items.filter(r=>r.status==='غير مؤهل'&&!sold.has(r.leadId)&&!qualified.has(r.leadId)).map(r=>r.leadId));return {registrations:items.length,customers:ids.size,sold:sold.size,qualified:qualified.size,unqualified:unqualified.size,quality:ids.size?sold.size*100/ids.size:null};};
  return {start,rows:[{groupId:'',adId:'',...stats(rows)},...[...new Set<string>(rows.map(r=>r.groupId).filter(Boolean))].map(groupId=>({groupId,adId:'',...stats(rows.filter(r=>r.groupId===groupId))})),...[...new Set<string>(rows.map(r=>r.adId).filter(Boolean))].map(adId=>({groupId:rows.find(r=>r.adId===adId)?.groupId||'',adId,...stats(rows.filter(r=>r.adId===adId))}))]};
}
export async function leadTrackingDetails(sql:Sql,user:SessionUser,leadId:string) {
  if(!trackingRef(leadId)||!await trackingReady(sql))return [];
  const scope=crmLeadScopeSql(sql,userScope(user));
  return sql<any[]>`select e.provider,e.intake,e.occurred_at,case when e.attribution_status='unresolved' and e.intake='mzj_form' and coalesce(e.tracking_ref,'')='' and e.campaign_id='' then 'no_ref' else e.attribution_status end as attribution_status,e.verified_campaign_name,e.verified_campaign_id,e.verified_group_name,e.verified_group_id,e.verified_ad_name,e.verified_ad_id,e.tracking_ref
  from marketing.ad_tracking_resolved e join crm.leads l on l.id=e.lead_id where l.id=${leadId}::uuid and not l.is_deleted and ${scope} order by e.occurred_at desc limit 30`;
}

/** CRM database read model. One deterministic acquisition per visible customer.
 * A linked post-activation request takes precedence over an unattached registration.
 * The drawer retains the full registration history. Never write back to crm.leads.
 */
export function crmAdTrackingJoin(sql:Sql,start:string) {
  return sql`left join lateral (
    select e.provider,case when e.attribution_status='unresolved' and e.intake='mzj_form' and coalesce(e.tracking_ref,'')='' and e.campaign_id='' then 'no_ref' else e.attribution_status end as attribution_status,e.occurred_at,
      nullif(e.verified_campaign_id,'') as campaign_id,
      nullif(e.verified_group_id,'') as group_id,
      nullif(e.verified_ad_id,'') as ad_id,
      nullif(e.verified_account_id,'') as account_id,
      coalesce(nullif(e.verified_campaign_name,''),nullif(e.verified_campaign_id,'')) as campaign_name,
      coalesce(nullif(e.verified_group_name,''),nullif(e.verified_group_id,'')) as group_name,
      coalesce(nullif(e.verified_ad_name,''),nullif(e.verified_ad_id,'')) as ad_name,
      case when e.verified_campaign_id<>'' then jsonb_build_array(e.provider,e.verified_account_id,e.verified_campaign_id)::text end as campaign_key,
      case when e.verified_group_id<>'' then jsonb_build_array(e.provider,e.verified_account_id,e.verified_campaign_id,e.verified_group_id)::text end as group_key,
      case when e.verified_ad_id<>'' then jsonb_build_array(e.provider,e.verified_account_id,e.verified_campaign_id,e.verified_group_id,e.verified_ad_id)::text end as ad_key,
      r.status_label as request_status
    from marketing.ad_tracking_resolved e
    left join crm.service_requests r on r.id=e.request_id and r.lead_id=e.lead_id
    where e.lead_id=l.id and e.occurred_at>=${start}::timestamptz and e.captured_at>=${start}::timestamptz
    order by (r.id is not null) desc,e.occurred_at desc,e.captured_at desc,e.route_source,e.event_key
    limit 1
  ) ad_tracking on true`;
}

/** Global filter options, constrained to CRM authorization scope (not a page). */
export async function crmAdTrackingOptions(sql:Sql,user:SessionUser) {
  const start=await trackingStart(sql);
  const scope=crmLeadScopeSql(sql,userScope(user));
  const legacy=await sql<{name:string}[]>`select distinct l.campaign_name as name from crm.leads l
    where l.is_deleted=false and ${scope} and nullif(btrim(l.campaign_name),'') is not null
    order by name`;
  const legacyCampaigns=legacy.map(row=>row.name);
  if(!start)return {start,options:[],legacyCampaigns};
  const options=await sql<any[]>`select distinct ad_tracking.provider,ad_tracking.account_id,ad_tracking.campaign_key,ad_tracking.campaign_name,
    ad_tracking.group_key,ad_tracking.group_name,ad_tracking.ad_key,ad_tracking.ad_name
    from crm.leads l ${crmAdTrackingJoin(sql,start)}
    where l.is_deleted=false and ${scope} and ad_tracking.campaign_key is not null
    order by ad_tracking.provider,ad_tracking.campaign_name,ad_tracking.group_name,ad_tracking.ad_name`;
  return {start,options,legacyCampaigns};
}

export function trackingPeriod(preset:string,since:string,until:string,period?:any) {
  if(/^\d{4}-\d{2}-\d{2}$/.test(since)&&/^\d{4}-\d{2}-\d{2}$/.test(until))return {from:since,to:until};
  if(period?.since&&period?.until)return {from:String(period.since),to:String(period.until)};
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const d=new Date(today+'T00:00:00Z');const day=(offset:number)=>{const x=new Date(d);x.setUTCDate(x.getUTCDate()+offset);return x.toISOString().slice(0,10);};
  if(preset==='maximum'||period?.lifetime)return {from:'',to:''};
  if(preset==='today')return {from:today,to:today};
  if(preset==='yesterday')return {from:day(-1),to:day(-1)};
  if(preset==='this_month')return {from:today.slice(0,7)+'-01',to:today};
  if(preset==='this_year')return {from:today.slice(0,4)+'-01-01',to:today};
  if(preset==='last_month'){const last=new Date(d);last.setUTCDate(0);const to=last.toISOString().slice(0,10);return {from:to.slice(0,7)+'-01',to};}
  const days=/^last_(7|14|30|90)d$/.exec(preset);return {from:day(-(days?Number(days[1]):30)+1),to:today};
}
