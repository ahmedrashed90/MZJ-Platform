/** Read-only, evidence-based campaign/CRM reporting. Never attribute a provider
 * campaign's totals to each marketing product without an ad-level link. */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getSql } from './_db.js';
import { requireUser, type SessionUser } from './_auth.js';
import { userScope, crmLeadScopeSql } from './_crm-utils.js';
import { hasPermission } from '../shared/system-access.js';
import { campaignReportPlatformCode, validateCampaignReportRange, type CampaignReportRow } from '../shared/campaign-report.js';
import { consolidatedCampaignReport } from './_marketing-campaign-report.js';

type Sql = ReturnType<typeof getSql>;
type Row = Record<string, any>;

// Campaign plan, funding and ad-link queries have separate, explicit contracts.
// Keeping these contracts typed prevents Map() from silently inferring unknown
// keys/values and preserves product/plan identifiers through the report.
type CampaignPlanLineRow = {
  lineId: string;
  planId: string;
  productId: string;
  budget: number | string | null;
  scheduled: string | null;
  productName: string | null;
  platformCode: string | null;
};
type CampaignFundingRow = { id: string; fundingOn: string | null };
type CampaignAdLinkRow = {
  lineId: string;
  platform: string | null;
  accountId: string | null;
  campaignId: string | null;
  campaignName: string | null;
  linkedOn: string | null;
};
type CampaignLine = Omit<CampaignPlanLineRow, 'budget'> & {
  budget: number;
  fundingOn: string | null;
  link: CampaignAdLinkRow | null;
};
type LinkedCampaign = {
  key: string;
  campaignId: string;
  platform: string;
  accountId: string;
  planIds: Set<string>;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const finite = (x: unknown) => Number.isFinite(Number(x)) ? Number(x) : 0;
const norm = (x: unknown) => String(x ?? '').trim().toLocaleLowerCase('ar').replace(/\s+/g, ' ');
const quality = (sold: number, leads: number) => leads > 0 ? Math.round(sold * 10000 / leads) / 100 : null;
function leadPlatform(source: unknown, provider: string) {
  const value = norm(source);
  if (value.includes('facebook') || value === 'fb' || value === 'فيسبوك') return 'facebook';
  if (value.includes('instagram') || value === 'ig' || value === 'انستجرام') return 'instagram';
  if (value.includes('tiktok') || value === 'تيك توك') return 'tiktok';
  if (value.includes('snap')) return 'snapchat';
  return provider;
}

export type CampaignInsightProduct = {
  productId: string; name: string; fundingOn: string | null; plannedBudget: number;
  spend: number | null; interactions: number | null; leads: number | null;
  qualified: number | null; unqualified: number | null; sold: number | null; costPerLead: number | null;
  attribution: 'unlinked';
};

async function campaignPlans(sql: Sql, ids: string[] | null) {
  const rows = await sql<Row[]>`
    select p.id::text as id,p.plan_no as "planNo",p.name,p.created_at::text as "createdAt",
      coalesce(sum(l.budget_amount),0)::numeric as "plannedBudget",
      min(l.scheduled_on)::text as "from",max(l.scheduled_on)::text as "to",
      count(distinct l.product_id)::int as "productCount"
    from marketing.work_plans p left join marketing.work_plan_items l on l.plan_id=p.id and l.is_deleted=false
    where p.kind='campaign' and p.is_deleted=false
      and (${ids === null}::boolean or p.id=any(${ids || []}::uuid[]))
    group by p.id,p.plan_no,p.name,p.created_at
    order by p.created_at desc limit 500`;
  return rows.map(row => ({ ...row, plannedBudget: finite(row.plannedBudget), productCount: finite(row.productCount) }));
}

async function campaignLines(sql: Sql, ids: string[]): Promise<CampaignLine[]> {
  const [flags] = await sql<{ meta: boolean; links: boolean }[]>`
    select to_regclass('marketing.strategy_plan_line_meta') is not null as meta,
      to_regclass('marketing.strategy_campaign_links') is not null as links`;
  const rows = await sql<CampaignPlanLineRow[]>`
    select l.id::text as "lineId",l.plan_id::text as "planId",l.product_id::text as "productId",
      l.budget_amount::numeric as budget,l.scheduled_on::text as scheduled,
      wi.idea_name as "productName",pf.code as "platformCode"
    from marketing.work_plan_items l join marketing.work_items wi on wi.id=l.product_id
    left join marketing.platform_post_types pt on pt.id=l.post_type_id
    left join marketing.platforms pf on pf.id=pt.platform_id
    where l.plan_id=any(${ids}::uuid[]) and l.is_deleted=false`;
  const lineIds = rows.map(row => row.lineId);
  const dates: CampaignFundingRow[] = flags?.meta && lineIds.length ? await sql<CampaignFundingRow[]>`
    select line_id::text as id,funding_on::text as "fundingOn"
    from marketing.strategy_plan_line_meta where line_id=any(${lineIds}::uuid[])` : [];
  const links: CampaignAdLinkRow[] = flags?.links && lineIds.length ? await sql<CampaignAdLinkRow[]>`
    select line_id::text as "lineId",platform,account_id as "accountId",
      campaign_id as "campaignId",campaign_name as "campaignName",linked_on::text as "linkedOn"
    from marketing.strategy_campaign_links where line_id=any(${lineIds}::uuid[])` : [];
  const datesByLine = new Map<string, string | null>(dates.map(date => [date.id, date.fundingOn]));
  const linksByLine = new Map<string, CampaignAdLinkRow>(links.map(link => [link.lineId, link]));
  return rows.map(row => ({
    ...row,
    budget: finite(row.budget),
    fundingOn: datesByLine.get(row.lineId) ?? null,
    link: linksByLine.get(row.lineId) ?? null,
  }));
}

/** The selected ad-campaign IDs are evidence; names alone are not. Matching a
 * generic campaign_name (e.g. 'Facebook') would overstate lead attribution. */
async function attributedCrmLeads(sql: Sql, externalIds: string[], from: string, to: string, user: SessionUser, view: string) {
  if (!externalIds.length) return [];
  const scopeFilter = view === 'crm' ? crmLeadScopeSql(sql, userScope(user)) : sql`true`;
  return sql<Row[]>`
    select l.id::text as id,coalesce(l.extra_data->>'originalCampaignAgentId',l.assigned_to::text) as agent,l.source_code as source,
      coalesce(sr.status_label,l.status_label) as status,
      coalesce(nullif(l.extra_data->>'originalCampaignId',''),nullif(l.extra_data->>'campaign_id',''),nullif(l.extra_data->>'campaignId',''),
        nullif(l.extra_data->>'adCampaignId','')) as "externalCampaignId",
      exists(select 1 from crm.sales_transactions st where st.lead_id=l.id
        and st.is_cancelled=false and (st.sale_at at time zone 'Asia/Riyadh')::date <= ${to}::date) as sold,
      (select st.assigned_to::text from crm.sales_transactions st where st.lead_id=l.id
        and st.is_cancelled=false and (st.sale_at at time zone 'Asia/Riyadh')::date <= ${to}::date
        order by st.sale_at desc,st.id desc limit 1) as "soldAgent"
    from crm.leads l left join lateral (
      select r.status_label from crm.service_requests r where r.lead_id=l.id
      order by r.opened_at desc,r.id desc limit 1
    ) sr on true
    where l.is_deleted=false and ${scopeFilter} and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date
      between ${from}::date and ${to}::date
      and coalesce(nullif(l.extra_data->>'originalCampaignId',''),nullif(l.extra_data->>'campaign_id',''),nullif(l.extra_data->>'campaignId',''),
        nullif(l.extra_data->>'adCampaignId',''))=any(${externalIds}::text[])
  `;
}

const rollup = (rows: Row[], agentId = '') => {
  const list = rows.filter(row => !agentId || row.agent === agentId);
  const sold = list.filter(row => row.sold && (!agentId || row.soldAgent === agentId)).length;
  const qualified = list.filter(row => !row.sold && norm(row.status) === norm('مؤهل')).length;
  const unqualified = list.filter(row => !row.sold && norm(row.status) === norm('غير مؤهل')).length;
  return { leads: list.length, qualified, unqualified, sold, quality: quality(sold, list.length) };
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ok:false,error:'القراءة فقط'});
  const user = await requireUser(req, res);
  if (!user) return;
  const view = String(req.query.view || 'marketing');
  const permission = view === 'crm' ? 'crm.reports.view' : 'marketing.dashboard.view';
  if (!hasPermission(user, permission) && !hasPermission(user, 'platform.superadmin'))
    return res.status(403).json({ok:false,error:'لا توجد صلاحية للتقارير'});
  const sql = getSql();
  try {
    const mode = String(req.query.mode || 'options');
    if (mode === 'options') {
      const scope = view === 'crm' ? userScope(user) : null;
      const users = view === 'crm' ? await sql<Row[]>`
        select u.id::text,u.full_name as name from core.users u where u.is_active=true and (
          ${scope?.all || hasPermission(user,'platform.superadmin')}::boolean
          or u.id=${user.id}::uuid
          or (${Boolean(scope?.branchRestricted)}::boolean and exists(
            select 1 from core.user_system_branches usb join core.branches b on b.id=usb.branch_id
            where usb.user_id=u.id and usb.system_code='crm' and b.code=any(${scope?.branchCodes||[]}::text[])))
          or (${Boolean(scope?.departmentCodes?.length) && !scope?.branchRestricted}::boolean and exists(
            select 1 from core.user_system_departments usd join core.departments d on d.id=usd.department_id
            where usd.user_id=u.id and usd.system_code='crm' and d.code=any(${scope?.departmentCodes||[]}::text[])))
        ) order by u.full_name` : [];
      const campaigns = await campaignPlans(sql, null);
      return res.status(200).json({ok:true,campaigns,users});
    }
    const ids = [...new Set(String(req.query.ids || '').split(',').map(v=>v.trim()).filter(v=>uuid.test(v)))];
    if (!ids.length || ids.length > 30) return res.status(400).json({ok:false,error:'اختر من حملة واحدة إلى 30 حملة'});
    const {from,to} = validateCampaignReportRange(req.query.from, req.query.to);
    const plans = await campaignPlans(sql, ids);
    if (plans.length !== ids.length) return res.status(404).json({ok:false,error:'إحدى الحملات غير موجودة'});
    const lines = await campaignLines(sql, ids);
    const products = new Map<string, CampaignInsightProduct & {planId:string}>();
    for (const line of lines) {
      const key = `${line.planId}:${line.productId}`;
      const existing = products.get(key);
      if (existing) {
        existing.plannedBudget += line.budget;
        if (line.fundingOn && (!existing.fundingOn || line.fundingOn < existing.fundingOn)) existing.fundingOn = line.fundingOn;
      } else products.set(key,{planId:line.planId,productId:line.productId,name:line.productName || 'منتج بدون اسم',
        fundingOn:line.fundingOn || null,plannedBudget:line.budget,spend:null,interactions:null,leads:null,
        qualified:null,unqualified:null,sold:null,costPerLead:null,attribution:'unlinked'});
    }
    const linked = new Map<string, LinkedCampaign>();
    for (const line of lines) if (line.link) {
      const platform = campaignReportPlatformCode(line.link.platform || line.platformCode);
      const key = `${platform}:${String(line.link.accountId)}:${String(line.link.campaignId)}`;
      const entry = linked.get(key) || {key,campaignId:String(line.link.campaignId),platform,accountId:String(line.link.accountId),planIds:new Set<string>()};
      entry.planIds.add(line.planId); linked.set(key,entry);
    }
    const result: any = {ok:true,view,from,to,generatedAt:new Date().toISOString(),plans,
      products:[...products.values()],linkedCampaigns:[],providers:[],warnings:[],
      plannedBudget:lines.reduce((total,l)=>total+l.budget,0)};
    if (mode === 'initial') return res.status(200).json(result);
    const byCampaignId = new Map<string,number>();
    for (const entry of linked.values()) byCampaignId.set(entry.campaignId,(byCampaignId.get(entry.campaignId)||0)+1);
    const externalIds = [...new Set([...linked.values()].filter(entry=>byCampaignId.get(entry.campaignId)===1).map(row=>row.campaignId))];
    const [adData, leads] = await Promise.all([
      view === 'marketing' && linked.size ? consolidatedCampaignReport(sql,from,to,false) : Promise.resolve(null),
      attributedCrmLeads(sql,externalIds,from,to,user,view),
    ]);
    const chosenRows: CampaignReportRow[] = (adData?.rows || []).filter(row=>linked.has(row.key));
    const seen = new Set(chosenRows.map(row=>row.key));
    const missing = view==='marketing' ? [...linked.values()].filter(item=>!seen.has(item.key)) : [];
    const platformMap = new Map<string,any>();
    for (const row of chosenRows) platformMap.set(row.key,{
      key:row.key,campaignId:row.campaignId,campaignName:row.campaignName,platform:row.platform,
      accountId:row.accountId,spend:row.spend,interactions:row.interactions,leadsFromAds:row.leads,
      planIds:[...linked.get(row.key)!.planIds],
    });
    result.linkedCampaigns = [...platformMap.values()];
    result.providers = adData?.providers || [];
    result.spend = adData?.providers.some(p=>[...linked.values()].some(v=>v.platform===p.platform) && (p.status==='failed' || p.incomplete)) || missing.length || chosenRows.some(r=>r.spend == null) || !chosenRows.length ? null : chosenRows.reduce((n,r)=>n+Number(r.spend),0);
    result.interactions = adData?.providers.some(p=>[...linked.values()].some(v=>v.platform===p.platform) && (p.status==='failed' || p.incomplete)) || missing.length || chosenRows.some(r=>r.interactions == null) || !chosenRows.length ? null : chosenRows.reduce((n,r)=>n+Number(r.interactions),0);
    result.leadsFromAds = adData?.providers.some(p=>[...linked.values()].some(v=>v.platform===p.platform) && (p.status==='failed' || p.incomplete)) || missing.length || chosenRows.some(r=>r.leads == null) || !chosenRows.length ? null : chosenRows.reduce((n,r)=>n+Number(r.leads),0);
    result.hasConfirmedLeadAttribution = leads.length > 0;
    const matched = leads.filter(lead=>externalIds.includes(lead.externalCampaignId));
    // An external campaign can be shared across selected plans. A lead remains unique
    // across the report; do not assign it to one internal plan without evidence.
    const agentId = view === 'crm' && uuid.test(String(req.query.agent || '')) ? String(req.query.agent) : '';
    result.agentId = agentId;
    result.crm = matched.length ? rollup(matched, agentId) : null;
    const verifiedCampaign = new Map<string, LinkedCampaign>();
    for (const id of externalIds) {
      const match = [...linked.values()].find(entry => entry.campaignId === id);
      if (match) verifiedCampaign.set(id, match);
    }
    const platformRows = new Map<string,Row[]>();
    for (const lead of matched) {
      const provider = verifiedCampaign.get(lead.externalCampaignId)?.platform || '';
      const platform = leadPlatform(lead.source,provider);
      if (!platformRows.has(platform)) platformRows.set(platform,[]);
      platformRows.get(platform)!.push(lead);
    }
    const platforms = new Set([...linked.values()].flatMap(v=>v.platform==='meta'?['facebook','instagram']:[v.platform]).concat([...platformRows.keys()]));
    result.byPlatform = [...platforms].map(platform=>{
      const covered = platformRows.get(platform) || [];
      return {platform,...(covered.length ? rollup(covered, agentId) : {leads:null,qualified:null,unqualified:null,sold:null,quality:null})};
    });
    result.quality = result.crm?.quality ?? null;
    result.costPerLead = result.spend !== null && result.crm?.leads ? result.spend / result.crm.leads : null;
    if (missing.length) result.warnings.push(`${missing.length} حملة إعلانية مرتبطة لم ترجع بيانات في الفترة المختارة؛ إجماليات الصرف والتفاعل غير مكتملة.`);
    if (!linked.size) result.warnings.push('الحملات المختارة ليس لها ربط موثّق بحملات المنصات الإعلانية؛ لا يمكن حساب المصروف الفعلي.');
    if (!matched.length) result.warnings.push('لا يوجد ربط مؤكد برقم الحملة بين عملاء CRM والحملات المختارة؛ أرقام العملاء ونسبة الجودة غير متاحة بدلًا من عرض صفر مضلل.');
    else result.warnings.push('أعداد CRM تشمل فقط الليدات ذات رقم حملة موثّق، وقد لا تشمل كل العملاء التاريخيين. حالات العملاء هي الحالة الحالية، والبيع من السجلات غير الملغاة حتى نهاية الفترة. قد تتغير نسب المندوب في البيانات التاريخية إذا تغيّر المسؤول بعد الاستقبال.');
    if (view === 'marketing' && products.size) result.warnings.push('تفاصيل المنتجات تعرض الميزانية وتاريخ التمويل المعروفين. المصروف والتفاعل والعملاء على مستوى المنتج غير منسوبين حتى يتوفر ربط إعلان/منتج موثوق؛ لا يتم توزيع أرقام الحملة تقديريًا.');
    if ([...byCampaignId.values()].some(n=>n>1)) result.warnings.push('يوجد رقم حملة إعلانية مكرر عبر حسابات أو منصات مختلفة؛ لا تُنسب له ليدات CRM دون تحديد الحساب والمنصة.');
    if ([...linked.values()].some(v=>v.planIds.size>1)) result.warnings.push('حملة إعلانية مشتركة بين أكثر من حملة تسويق؛ تُحسب مرة واحدة في الإجمالي، ولا يُفترض تقسيمها بين الخطط.');
    return res.status(200).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'تعذر تحميل التقرير';
    console.error('Campaign insights failed',message);
    return res.status(500).json({ok:false,error:message});
  }
}

/** Pure, dependency-free contract helpers for offline reporting regression tests. */
export const campaignInsightTestHelpers = { quality, rollup, leadPlatform };
