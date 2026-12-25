/** Hidden ad campaigns, shared by Direct Publish, campaign linking and report merging. */
import type {getSql} from './_db.js';
import {trackingId,trackingProvider} from './_forward-ad-tracking.js';
import {isCampaignExcluded,type CampaignExclusion} from '../shared/campaign-exclusions.js';
type Sql=ReturnType<typeof getSql>;
type Row=Record<string,any>;
const clean=(v:unknown)=>typeof v==='string'?v.trim():'';
const providerOf=(p:unknown)=>trackingProvider(clean(p)==='youtube'?'google':clean(p));
export async function campaignExclusionsReady(sql:Sql){const [r]=await sql<{ready:boolean}[]>`select to_regclass('marketing.campaign_exclusions') is not null as ready`;return Boolean(r?.ready);}
export async function listCampaignExclusions(sql:Sql):Promise<CampaignExclusion[]>{
  if(!await campaignExclusionsReady(sql))return [];
  return await sql<CampaignExclusion[]>`select provider,account_id as "accountId",campaign_id as "campaignId",campaign_name as "campaignName",account_name as "accountName" from marketing.campaign_exclusions order by excluded_at desc,campaign_name`;
}
export async function setCampaignExclusions(sql:Sql,input:{items:unknown;excluded:boolean},userId:string){
  if(!await campaignExclusionsReady(sql))throw new Error('نفّذ ملف SQL الخاص باستبعاد الحملات أولًا (20261225_marketing_campaign_exclusions.sql).');
  const items=(Array.isArray(input.items)?input.items:[]).slice(0,500).map((r:Row)=>{
    const provider=providerOf(r?.provider);
    return {provider,account_id:trackingId(r?.accountId,'account',provider),campaign_id:clean(r?.campaignId)?trackingId(r.campaignId,'campaign',provider):'',campaign_name:clean(r?.campaignName).slice(0,300),account_name:clean(r?.accountName).slice(0,300),valid:!clean(r?.campaignId)||Boolean(trackingId(r.campaignId,'campaign',provider))};
  });
  if(!items.length||items.some(r=>!r.provider||!r.account_id||!r.valid))throw new Error('اختر حملة أو حسابًا إعلانيًا صالحًا.');
  await sql.begin(async transaction=>{
    const tx=transaction as unknown as Sql;
    for(const r of items){
      if(input.excluded)await tx`insert into marketing.campaign_exclusions(provider,account_id,campaign_id,campaign_name,account_name,excluded_by) values(${r.provider},${r.account_id},${r.campaign_id},${r.campaign_name},${r.account_name},${userId}::uuid) on conflict(provider,account_id,campaign_id) do nothing`;
      else await tx`delete from marketing.campaign_exclusions where provider=${r.provider} and account_id=${r.account_id} and campaign_id=${r.campaign_id}`;
    }
  });
  return {ok:true as const,count:items.length};
}
/** Remove hidden campaigns and accounts from a Direct Publish campaigns payload. */
export function applyCampaignExclusions(provider:string,payload:Row,list:CampaignExclusion[]){
  const p=providerOf(provider),mine=list.filter(e=>e.provider===p);
  const account=(v:unknown)=>trackingId(v,'account',p),campaign=(v:unknown)=>trackingId(v,'campaign',p);
  const campaigns=(payload.campaigns||[]).filter((c:Row)=>!isCampaignExcluded(mine,p,account(c.accountId),campaign(c.id)));
  const accounts=(payload.accounts||[]).filter((a:Row)=>!mine.some(e=>!e.campaignId&&e.accountId===account(a.id||a.accountId)))
    .map((a:Row)=>typeof a.campaignCount==='number'?{...a,campaignCount:campaigns.filter((c:Row)=>account(c.accountId)===account(a.id||a.accountId)).length}:a);
  return {...payload,campaigns,accounts,excluded:mine};
}
