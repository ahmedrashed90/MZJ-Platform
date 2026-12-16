/** Explicit opt-in, isolated Marketing-only attribution of verified paid ads to
 * already-approved content ideas. No CRM, publishing, or provider write paths. */
import type {VercelRequest,VercelResponse} from '@vercel/node';
import {getSql} from './_db.js';
import {requireUser} from './_auth.js';
import {hasPermission} from '../shared/system-access.js';
import {validateCampaignReportRange} from '../shared/campaign-report.js';
import {campaignAdChoices,loadCampaignAdChoices} from './_campaign-ad-choices.js';
import {marketingStrategyCampaignCreativeLinksReady} from './_marketing-workflow-schema.js';

const UUID=/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const safeText=(value:unknown)=>String(value||'').trim();
const canEdit=(user:any)=>['marketing.campaign.edit','marketing.publish_prep.manage','platform.superadmin']
  .some(permission=>hasPermission(user,permission));
function validCampaign(input:any){
  const platform=safeText(input.platform).toLowerCase(),accountId=safeText(input.accountId),campaignId=safeText(input.campaignId);
  if(!['tiktok','snapchat','meta'].includes(platform)||![accountId,campaignId].every(v=>v.length>0&&v.length<=180&&!/[\x00-\x1f]/.test(v)))
    throw new Error('اختر منصة وحسابًا وحملة صحيحين');
  return {platform,accountId,campaignId};
}
function validPeriod(body:any){
  const from=safeText(body.from),to=safeText(body.to);
  return validateCampaignReportRange(from,to);
}
function errorCode(error:unknown){return String((error as {code?:string})?.code||'');}
export default async function handler(req:VercelRequest,res:VercelResponse){
  if(!['GET','POST'].includes(req.method||''))return res.status(405).json({ok:false,error:'طريقة الطلب غير مدعومة'});
  const user=await requireUser(req,res);if(!user)return;
  if(!hasPermission(user,'marketing.dashboard.view')&&!hasPermission(user,'platform.superadmin'))return res.status(403).json({ok:false,error:'لا توجد صلاحية لعرض حملات التسويق'});
  res.setHeader('Cache-Control','private, no-store');
  const sql=getSql();
  const input=req.method==='POST'&&req.body&&typeof req.body==='object'?req.body:req.query;
  try{
    const mode=safeText(input.mode||'links');
    if(mode==='ideas'&&req.method==='GET'){
      const term=safeText(input.search).slice(0,100);
      const phrase=`%${term.replace(/[\\%_]/g,'\\$&')}%`;
      const rows=await sql<Array<{id:string;name:string;taskNo:string;mediaKind:string}>>`
        select i.id::text as id,coalesce(nullif(btrim(i.idea_name),''),left(i.idea,90),'فكرة بدون اسم') as name,
          t.task_no as "taskNo",i.media_kind as "mediaKind"
        from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
        where i.status='approved' and i.delivery_mode='files' and t.is_deleted=false and
          (${term}='' or i.idea_name ilike ${phrase} or i.idea ilike ${phrase} or t.task_no ilike ${phrase})
        order by i.updated_at desc,i.id desc limit 40`;
      return res.status(200).json({ok:true,ideas:rows});
    }
    const {platform,accountId,campaignId}=validCampaign(input);
    // Read the post-specific creative links written in Publish Preparation, even
    // when the older standalone idea-link table has not been migrated yet.
    const creativeReady=mode==='links'&&req.method==='GET' && await marketingStrategyCampaignCreativeLinksReady(sql);
    const postLinks=creativeReady ? await sql<Array<{lineId:string;adId:string;adGroupId:string;ideaName:string;taskNo:string;adName:string;creativeId:string}>>`
      select l.line_id::text as "lineId",l.ad_id as "adId",l.ad_group_id as "adGroupId",
        coalesce(nullif(btrim(i.idea_name),''),left(i.idea,90),'فكرة بدون اسم') as "ideaName",
        t.task_no as "taskNo",l.ad_name as "adName",l.creative_id as "creativeId"
      from marketing.strategy_campaign_links l
        join marketing.work_plan_items p on p.id=l.line_id and p.is_deleted=false
        join marketing.work_items i on i.id=p.product_id
        join marketing.work_tasks t on t.id=i.task_id
      where l.platform=${platform} and l.account_id=${accountId} and l.campaign_id=${campaignId}
        and l.ad_id is not null order by t.task_no,p.scheduled_on` : [];
    const [status]=await sql<Array<{ready:boolean}>>`select to_regclass('marketing.campaign_ad_idea_links') is not null as ready`;
    if(!status?.ready){
      if(req.method==='GET')return res.status(200).json({ok:true,schemaReady:false,links:[],postLinks,canEdit:canEdit(user)});
      return res.status(409).json({ok:false,error:'قاعدة بيانات ربط الإعلانات بالفكرة لم تُجهّز بعد. نفّذ Migration الجديدة بعد مراجعتها.'});
    }
    if(mode==='links'&&req.method==='GET'){
      const links=await sql<Array<{adId:string;itemId:string;ideaName:string;taskNo:string}>>`
        select l.ad_id as "adId",l.item_id::text as "itemId",
          coalesce(nullif(btrim(i.idea_name),''),left(i.idea,90),'فكرة بدون اسم') as "ideaName",t.task_no as "taskNo"
        from marketing.campaign_ad_idea_links l join marketing.work_items i on i.id=l.item_id
        join marketing.work_tasks t on t.id=i.task_id
        where l.platform=${platform} and l.account_id=${accountId} and l.campaign_id=${campaignId}`;
      return res.status(200).json({ok:true,schemaReady:true,links,postLinks,canEdit:canEdit(user)});
    }
    if(req.method!=='POST'||!['save','unlink'].includes(mode))return res.status(400).json({ok:false,error:'نوع الطلب غير صالح'});
    if(!canEdit(user))return res.status(403).json({ok:false,error:'لا توجد صلاحية لربط الإعلانات بالأفكار'});
    if(input.confirmed!==true)return res.status(400).json({ok:false,error:'راجع اختيار الإعلان والفكرة أولاً ثم أكد الحفظ'});
    // Normalize request input to a real string[] before passing IDs to Postgres.js.
    // Without this boundary, Vercel's typed query values become unknown[].
    const rawAdIds: unknown = input.adIds;
    const adIds: string[] = Array.isArray(rawAdIds)
      ? Array.from(new Set(rawAdIds.map((value: unknown) => safeText(value))))
      : [];
    if(!adIds.length||adIds.length>30||adIds.some(v=>v.length<1||v.length>180||/[\x00-\x1f]/.test(v)))
      return res.status(400).json({ok:false,error:'اختر من إعلان واحد إلى 30 إعلانًا'});
    // Unlink only pre-existing Marketing associations. Do not trigger remote
    // provider reads: removed/expired ads still need a safe unlink option.
    if(mode==='unlink'){
      const removed=await sql<Array<{adId:string}>>`delete from marketing.campaign_ad_idea_links
        where platform=${platform} and account_id=${accountId} and campaign_id=${campaignId}
          and ad_id=any(${adIds}::text[]) returning ad_id as "adId"`;
      return res.status(200).json({ok:true,unlinked:removed.length,message:'تم فك الربط فقط، بدون تغيير الإعلانات أو العملاء'});
    }
    // Only saving a new association needs a live provider-ownership check.
    const {from,to}=validPeriod(input);
    const details=await loadCampaignAdChoices(sql,platform,accountId,campaignId,from,to);
    if(details.incomplete)return res.status(409).json({ok:false,error:'بيانات الإعلانات جزئية. أعد التحميل قبل حفظ الربط.'});
    const choices=new Map(campaignAdChoices(details).map(ad=>[ad.adId,ad]));
    if(adIds.some(id=>!choices.has(id)))return res.status(422).json({ok:false,error:'إعلان مختار غير موثق داخل الحملة الحالية؛ حدّث القائمة'});
    const itemId=safeText(input.itemId);
    if(!UUID.test(itemId))return res.status(400).json({ok:false,error:'اختر فكرة صحيحة'});
    const [idea]=await sql<Array<{id:string;name:string}>>`
      select i.id::text as id,coalesce(nullif(btrim(i.idea_name),''),left(i.idea,90),'فكرة بدون اسم') as name
      from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
      where i.id=${itemId}::uuid and i.status='approved' and i.delivery_mode='files' and t.is_deleted=false limit 1`;
    if(!idea)return res.status(422).json({ok:false,error:'الفكرة لم تعد معتمدة أو لم تعد موجودة'});
    try{
      await sql.begin(async tx=>{
        const conflicts=await tx<Array<{adId:string}>>`select ad_id as "adId" from marketing.campaign_ad_idea_links
          where platform=${platform} and account_id=${accountId} and campaign_id=${campaignId}
          and ad_id=any(${adIds}::text[]) and item_id<>${itemId}::uuid for update`;
        if(conflicts.length && input.replaceExisting!==true)throw new Error('بعض الإعلانات مرتبطة بفكرة أخرى؛ يلزم تأكيد تغيير الربط');
        for(const id of adIds){
          const ids=choices.get(id)!.memberAdIds;
          const json=JSON.stringify(ids);
          await tx`insert into marketing.campaign_ad_idea_links
            (platform,account_id,campaign_id,ad_id,variant_ad_ids,item_id,linked_by)
            values(${platform},${accountId},${campaignId},${id},${json}::jsonb,${itemId}::uuid,${user.id}::uuid)
            on conflict(platform,account_id,campaign_id,ad_id) do update set
              variant_ad_ids=excluded.variant_ad_ids,item_id=excluded.item_id,
              linked_by=excluded.linked_by,updated_at=now()
              where marketing.campaign_ad_idea_links.item_id=excluded.item_id or ${input.replaceExisting===true}`;
        }
      });
    }catch(e){if(String(e).includes('يلزم تأكيد تغيير الربط'))return res.status(409).json({ok:false,error:'الإعلان مرتبط بفكرة أخرى. أكّد استبدال الربط صراحةً.'});throw e;}
    return res.status(200).json({ok:true,linked:adIds.length,ideaName:idea.name});
  }catch(error){
    const message=error instanceof Error?error.message:'تعذر التعامل مع ربط الإعلانات';
    if(errorCode(error)==='42P01')return res.status(409).json({ok:false,error:'جدول الربط غير متاح؛ راجع Migration المطلوبة'});
    console.error('Marketing campaign ad idea link failed',errorCode(error)||message);
    return res.status(500).json({ok:false,error:message});
  }
}
