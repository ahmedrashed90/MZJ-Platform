/** Report-only eligibility evidence. Never assigns CRM customers to an advertising campaign. */
import type {getSql} from './_db.js';
import {listPublishCatalog} from './_publish-campaign-catalog.js';
import {REPORT_CAMPAIGN_START,reportCampaignEligible,reportKey,reportStartDay} from '../shared/marketing-unified-report.js';
import {legacySourcePlatform,legacySourceProvider} from '../shared/marketing-report-crm-links.js';
type Sql=ReturnType<typeof getSql>;
export async function listReportCatalog(sql:Sql){
  const all=await listPublishCatalog(sql,'');
  const candidates=all.rows.filter(c=>!reportCampaignEligible(c)&&(!reportStartDay(c.endDate)||reportStartDay(c.endDate)>=REPORT_CAMPAIGN_START));
  if(!candidates.length)return all;
  // Exact same name and CRM source can make a historical catalog entry selectable for review
  // only when the name identifies one candidate on that provider. No automatic association.
  const aliases=await sql<{name:string;sourceKey:string;sourceName:string}[]>`select distinct n.name,
    case when nullif(trim(l.source_code),'') is not null then 'code:'||trim(l.source_code) else 'name:'||trim(coalesce(l.source_name,'')) end as "sourceKey",
    coalesce(nullif(src.name,''),nullif(l.source_name,''),l.source_code,'') as "sourceName"
    from crm.leads l left join core.sources src on src.code=l.source_code
    cross join lateral (values(l.campaign_name),(l.car_name)) n(name)
    where not l.is_deleted and n.name=any(${[...new Set(candidates.map(c=>c.campaignName))]}::text[])
      and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date between ${REPORT_CAMPAIGN_START}::date and (now() at time zone 'Asia/Riyadh')::date`;
  const evidence=new Set(aliases.map(a=>reportKey(legacySourceProvider(legacySourcePlatform(a.sourceKey,a.sourceName)),a.name)));
  const counts=new Map<string,number>();for(const c of all.rows){const key=reportKey(c.platform,c.campaignName);counts.set(key,(counts.get(key)||0)+1);}
  const eligibleKeys=new Set(candidates.filter(c=>{const key=reportKey(c.platform,c.campaignName);return counts.get(key)===1&&evidence.has(key);}).map(c=>c.key));
  return {...all,rows:all.rows.map(c=>eligibleKeys.has(c.key)?{...c,reportActivitySinceNovember:true}:c)};
}
