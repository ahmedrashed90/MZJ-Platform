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
const PILOT_START = '2026-11-01';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const finite = (x: unknown) => Number.isFinite(Number(x)) ? Number(x) : 0;
const norm = (x: unknown) => String(x ?? '').trim().toLocaleLowerCase('ar').replace(/\s+/g, ' ');
const normCampaign = (x: unknown) => norm(x).replace(/[|\/\-_–—]+/g, ' ').replace(/\s+/g, ' ').trim();
const quality = (sold: number, leads: number) => leads > 0 ? Math.round(sold * 10000 / leads) / 100 : null;
/** A lead source identifies the ADS PROVIDER, never its specific campaign. */
function sourceProvider(source: unknown): string {
  const value = norm(source).replace(/[-\s]+/g, '_');
  if (['meta_lead','facebook_lead','instagram_lead','ميتا_ليد','فيسبوك_ليد','انستجرام_ليد','إنستجرام_ليد'].includes(value)) return 'meta';
  if (['tiktok_lead','تيك_توك_ليد'].includes(value)) return 'tiktok';
  if (['snapchat_lead','سناب_شات_ليد'].includes(value)) return 'snapchat';
  return '';
}
function leadPlatform(source: unknown, provider: string) {
  const value = norm(source);
  if (value.includes('facebook') || value === 'fb' || value.includes('فيسبوك')) return 'facebook';
  if (value.includes('instagram') || value === 'ig' || value.includes('انستجرام') || value.includes('إنستجرام')) return 'instagram';
  if (value.includes('tiktok') || value.includes('تيك توك')) return 'tiktok';
  if (value.includes('snap') || value.includes('سناب شات')) return 'snapchat';
  return provider;
}
/** Campaign creation is provider metadata (not the period the user selected). */
function campaignAfterCutoff(row: CampaignReportRow): boolean {
  const stamp = String(row.createdAt || '').trim();
  if (!stamp) return true; // Some providers do not return campaign creation dates.
  const date = stamp.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date >= PILOT_START : true;
}
/** Match by a verified external ID, or an EXACT campaign name from the imported
 * CRM row and a matching source provider. No fuzzy names, car model guesses,
 * cross-provider attribution, or selected-campaign-only uniqueness shortcuts. */
function resolveLeadCampaign(lead: Row, catalog: CampaignReportRow[]): {key:string;method:'id'|'name'}|null {
  const provider = sourceProvider(lead.source);
  if (!provider) return null;
  const pool = catalog.filter(row => row.platform === provider);
  const externalId = String(lead.externalCampaignId || '').trim();
  if (externalId) {
    const matching = pool.filter(row => row.campaignId === externalId);
    if (matching.length === 1) return {key:matching[0].key,method:'id'};
    if (matching.length > 1) return null; // Ambiguous account identity.
    // The imported ID is absent from the connected provider catalog. A unique
    // original campaign name may still identify the campaign reliably.
  }
  const names = [lead.sheetCampaignName,lead.carName,lead.storedCampaignName]
    .map(normCampaign).filter(Boolean);
  for (const name of names) {
    // The Meta import deliberately uses 'Facebook' as CRM campaign_name.
    // Exact equality avoids misidentifying vehicle names or generic source labels.
    if (['فيسبوك','انستجرام','إنستجرام','ميتا','تيك توك','سناب شات'].includes(name)) continue;
    const matching = pool.filter(row=>normCampaign(row.campaignName)===name);
    if (matching.length===1) return {key:matching[0].key,method:'name'};
  }
  return null;
}

export type CampaignInsightProduct = {
  productId: string; name: string; fundingOn: string | null; plannedBudget: number;
  spend: number | null; interactions: number | null; leads: number | null;
  qualified: number | null; unqualified: number | null; sold: number | null; costPerLead: number | null; postInteractions?: number | null;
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

/** Query CRM leads by ad-provider sources, not an assumed campaign ID. Campaign
 * attribution itself is evaluated separately against the provider catalog. */
async function attributedCrmLeads(sql: Sql, externalIds: string[], providers: string[], from: string, to: string, user: SessionUser, view: string) {
  if (!providers.length) return [];
  const scopeFilter = view === 'crm' ? crmLeadScopeSql(sql, userScope(user)) : sql`true`;
  const sources = providers.flatMap(provider => provider === 'meta'
    ? ['meta_lead','facebook_lead','instagram_lead'] : provider === 'tiktok'
      ? ['tiktok_lead'] : provider === 'snapchat' ? ['snapchat_lead'] : []);
  if (!sources.length) return [];
  return sql<Row[]>`
    select l.id::text as id,coalesce(l.extra_data->>'originalCampaignAgentId',l.assigned_to::text) as agent,l.source_code as source,
      l.campaign_name as "storedCampaignName",l.car_name as "carName",
      coalesce(l.extra_data->>'lastMetaPlatform','') as "metaPlatform",
      coalesce(nullif(l.extra_data->>'lastSheetCampaignName',''),nullif(l.extra_data->>'sheetCampaignName','')) as "sheetCampaignName",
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
      and (lower(coalesce(l.source_code,''))=any(${sources}::text[])
        or coalesce(nullif(l.extra_data->>'originalCampaignId',''),nullif(l.extra_data->>'campaign_id',''),nullif(l.extra_data->>'campaignId',''),
          nullif(l.extra_data->>'adCampaignId',''))=any(${externalIds}::text[]))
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
  if (view !== 'crm' && view !== 'marketing') return res.status(400).json({ok:false,error:'نوع التقرير غير صالح'});
  const permission = view === 'crm' ? 'crm.reports.view' : 'marketing.dashboard.view';
  if (!hasPermission(user, permission) && !hasPermission(user, 'platform.superadmin'))
    return res.status(403).json({ok:false,error:'لا توجد صلاحية للتقارير'});
  const sql = getSql();
  try {
    const mode = String(req.query.mode || 'options');
    // Both lists are sourced from تفاعل النشر > تقرير الحملات,
    // not from marketing.work_plans (which contains only internally planned campaigns).
    const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const defaultFrom = PILOT_START;
    const {from,to} = validateCampaignReportRange(req.query.from || defaultFrom,req.query.to || today);
    if (from < PILOT_START || to < PILOT_START) return res.status(400).json({ok:false,error:'التقارير التجريبية تبدأ من 1 نوفمبر 2026'});
    // One consistent pilot catalog for CRM and Marketing. Provider creation
    // dates take precedence where available; date-less providers are limited
    // to campaigns returned by the provider within this post-November period.
    const catalogFrom = PILOT_START;
    const catalogTo = today > to ? today : to;
    const paid = await consolidatedCampaignReport(sql,mode==='options'?catalogFrom:from,mode==='options'?catalogTo:to,false);
    const catalog = mode==='options' || (from===catalogFrom && to===catalogTo)
      ? paid : await consolidatedCampaignReport(sql,catalogFrom,catalogTo,false);
    const catalogRows = catalog.rows.filter(campaignAfterCutoff);
    const adCampaigns = catalogRows.map(row => ({
      id:row.key,planNo:row.platformName,name:row.campaignName,
      accountId:row.accountId,accountName:row.accountName,platform:row.platform,campaignId:row.campaignId,
      plannedBudget:0,productCount:0,from:row.createdAt||null,to:null,
    }));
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
      return res.status(200).json({ok:true,campaigns:adCampaigns,users,providers:paid.providers});
    }
    const requestedKeys = [...new Set(String(req.query.keys || '').split(',').map(v=>v.trim()).filter(Boolean))];
    if (!requestedKeys.length || requestedKeys.length > 30 || requestedKeys.some(key => key.length>350))
      return res.status(400).json({ok:false,error:'اختر من حملة إعلانية واحدة إلى 30 حملة'});
    const catalogByKey = new Map(catalogRows.map(row=>[row.key,row]));
    // If a provider has no metrics in the selected period, retain only its
    // identity; never copy historical spend/leads/engagement into the period.
    const index = new Map(paid.rows.filter(campaignAfterCutoff).map(row => [row.key,row]));
    for (const [key,row] of catalogByKey) if (!index.has(key)) index.set(key,{
      ...row,spend:null,leads:null,interactions:null,costPerLead:null,
      creatives:(row.creatives||[]).map(ad=>({...ad,spend:null,leads:null,interactions:null})),
    });
    const selectedRows = requestedKeys.map(key=>index.get(key));
    if (selectedRows.some(row=>!row)) return res.status(422).json({ok:false,error:'بعض الحملات المختارة لم تعد متاحة في مصدر تقرير تفاعل النشر. حدّث القائمة.'});
    const chosenRows = selectedRows.filter((row):row is CampaignReportRow=>Boolean(row));
    const selectedKeys = new Set(requestedKeys);
    const campaignIds = [...new Set(chosenRows.map(row=>row.campaignId))];
    // Optional INTERNAL planning links only; selecting an ad campaign must work
    // even when there is no work_plan or strategy campaign link.
    const [flags] = await sql<{links:boolean}[]>`select to_regclass('marketing.strategy_campaign_links') is not null as links`;
    const matchedPlanIds = new Set<string>();
    if (flags?.links && campaignIds.length) {
      const candidates = await sql<{
        planId:string;platform:string;accountId:string;campaignId:string
      }[]>`
        select distinct l.plan_id::text as "planId", sc.platform,sc.account_id as "accountId",sc.campaign_id as "campaignId"
        from marketing.strategy_campaign_links sc
        join marketing.work_plan_items l on l.id=sc.line_id and l.is_deleted=false
        where sc.campaign_id=any(${campaignIds}::text[])
      `;
      for (const row of candidates) {
        const key = `${campaignReportPlatformCode(row.platform)}:${row.accountId}:${row.campaignId}`;
        if (selectedKeys.has(key)) matchedPlanIds.add(row.planId);
      }
    }
    const plans = matchedPlanIds.size ? await campaignPlans(sql,[...matchedPlanIds]) : [];
    const lines = matchedPlanIds.size ? (await campaignLines(sql,[...matchedPlanIds]))
      .filter(line => line.link && selectedKeys.has(`${campaignReportPlatformCode(line.link.platform || line.platformCode)}:${line.link.accountId}:${line.link.campaignId}`)) : [];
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
    // The "المحتوى / الكرييتيف" feed uses published_posts. There is an
    // immutable ID bridge from selected work_plan_items -> work_publish_targets
    // -> published_posts. Use only this bridge (never campaign/creative names)
    // to show organic Facebook/Instagram/YouTube engagement per marketing product.
    const postCreatives: Array<{postId:string;lineId:string;planId:string;productId:string;
      platform:string;creativeName:string;publishedAt:string|null;interactions:number|null;
      likes:number|null;comments:number|null;shares:number|null}> = [];
    if (view === 'marketing' && lines.length) {
      const [postSchema] = await sql<{targets:boolean;posts:boolean}[]>`
        select to_regclass('marketing.work_publish_targets') is not null as targets,
          to_regclass('marketing.published_posts') is not null as posts`;
      if (postSchema?.targets && postSchema.posts) {
        const lineIds = [...new Set(lines.map(line=>line.lineId))];
        const posts = await sql<Array<{lineId:string;postId:string;platform:string;
          creativeName:string;publishedAt:string|null;syncStatus:string;
          likes:number|null;comments:number|null;shares:number|null}>>`
          select wpt.line_id::text as "lineId",pp.id::text as "postId",pp.platform,
            coalesce(nullif(cr.name,''),nullif(wi.idea_name,''),'—') as "creativeName",
            pp.published_at::text as "publishedAt",pp.sync_status as "syncStatus",
            pp.likes_count::int as likes,pp.comments_count::int as comments,pp.shares_count::int as shares
          from marketing.work_publish_targets wpt
          join marketing.published_posts pp on pp.schedule_id=wpt.schedule_id and pp.is_deleted=false
          join marketing.work_plan_items wpi on wpi.id=wpt.line_id and wpi.is_deleted=false
          left join marketing.work_items wi on wi.id=wpi.product_id
          left join marketing.creatives cr on cr.id=pp.creative_id
          where wpt.line_id=any(${lineIds}::uuid[]) and pp.platform in ('facebook','instagram','youtube')
        `;
        const byLine = new Map(lines.map(line=>[line.lineId,line]));
        const seenPosts = new Set<string>();
        for (const post of posts) {
          if (seenPosts.has(post.postId)) continue;
          seenPosts.add(post.postId);
          const line=byLine.get(post.lineId);
          if (!line) continue;
          const verified=post.syncStatus==='synced';
          postCreatives.push({postId:post.postId,lineId:post.lineId,planId:line.planId,
            productId:line.productId,platform:post.platform,creativeName:post.creativeName,
            publishedAt:post.publishedAt,interactions:verified?finite(post.likes)+finite(post.comments)+finite(post.shares):null,
            likes:verified?finite(post.likes):null,comments:verified?finite(post.comments):null,shares:verified?finite(post.shares):null});
        }
      }
    }
    const organicByProduct = new Map<string, {count:number;total:number;missing:boolean}>();
    for (const post of postCreatives) {
      const key = `${post.planId}:${post.productId}`;
      const row = organicByProduct.get(key)||{count:0,total:0,missing:false};
      row.count++;
      if (post.interactions===null) row.missing=true; else row.total+=post.interactions;
      organicByProduct.set(key,row);
    }
    for (const [key,product] of products) {
      const posts=organicByProduct.get(key);
      product.postInteractions = posts&&!posts.missing?posts.total:null;
    }
    const linked = new Map<string, LinkedCampaign>();
    for (const row of chosenRows) linked.set(row.key,{
      key:row.key,campaignId:row.campaignId,platform:row.platform,
      accountId:row.accountId,planIds:new Set<string>(),
    });
    for (const line of lines) if (line.link) {
      const key = `${campaignReportPlatformCode(line.link.platform || line.platformCode)}:${line.link.accountId}:${line.link.campaignId}`;
      linked.get(key)?.planIds.add(line.planId);
    }
    const result: any = {ok:true,view,from,to,generatedAt:new Date().toISOString(),plans,
      campaigns:chosenRows.map(row=>({id:row.key,planNo:row.platformName,name:row.campaignName,
        accountId:row.accountId,accountName:row.accountName,platform:row.platform,campaignId:row.campaignId,
        plannedBudget:0,productCount:0,from:null,to:null})),
      products:[...products.values()],postCreatives,linkedCampaigns:[],creatives:[],providers:paid.providers,warnings:[],
      plannedBudget:lines.length?lines.reduce((total,l)=>total+l.budget,0):null};
    // Keep the existing initial-plan report when a verified work-plan link exists.
    // Unlinked external campaigns still appear, never disappear from the picker.
    if (mode === 'initial') {
      if (!plans.length) result.warnings.push('الحملات الإعلانية المختارة غير مرتبطة بخطة نشر داخلية؛ التقرير الأولي التفصيلي متاح فقط بعد ربط الخطة بالحملة الإعلانية.');
      return res.status(200).json(result);
    }
    const allCampaignIds = new Map<string,number>();
    for (const row of catalogRows)
      allCampaignIds.set(row.campaignId,(allCampaignIds.get(row.campaignId)||0)+1);
    const externalIds = [...new Set(chosenRows.map(row=>row.campaignId))];
    const reportProviders = [...new Set(chosenRows.map(row=>row.platform))];
    const allLeads = await attributedCrmLeads(sql,externalIds,reportProviders,from,to,user,view);
    const selectedMatches: Row[] = [];
    const unassignedBySource: Row[] = [];
    for (const lead of allLeads) {
      const identified = resolveLeadCampaign(lead,catalogRows);
      if (identified && selectedKeys.has(identified.key)) {
        selectedMatches.push({...lead,linkedCampaignKey:identified.key,attributionMethod:identified.method});
      } else if (!identified && reportProviders.includes(sourceProvider(lead.source))) {
        // A source identifies the provider, NOT a selected campaign. Keep
        // this subtotal visible and separate from verified campaign totals.
        unassignedBySource.push(lead);
      }
    }
    const requestedAgent = view==='crm' && uuid.test(String(req.query.agent||'')) ? String(req.query.agent) : '';
    const visibleMatched = selectedMatches.filter(row=>!requestedAgent || row.agent===requestedAgent);
    const matchedById = visibleMatched.filter(row=>row.attributionMethod==='id').length;
    const matchedByName = visibleMatched.filter(row=>row.attributionMethod==='name').length;
    result.attribution = {matchedById,matchedByName,sourceOnly:unassignedBySource.filter(row=>!requestedAgent||row.agent===requestedAgent).length};
    result.sourceOnly = unassignedBySource.length ? rollup(unassignedBySource,requestedAgent) : null;
    result.sourceOnlyByPlatform = reportProviders.map(platform=>{
      const rows=unassignedBySource.filter(lead=>sourceProvider(lead.source)===platform);
      return {platform,...(rows.length?rollup(rows,requestedAgent):{leads:0,qualified:0,unqualified:0,sold:0,quality:null})};
    }).filter(x=>x.leads>0);
    result.linkedCampaigns = view==='marketing' ? chosenRows.map(row=>({
      key:row.key,campaignId:row.campaignId,campaignName:row.campaignName,platform:row.platform,
      accountId:row.accountId,spend:row.spend,interactions:row.interactions,leadsFromAds:row.leads,
      planIds:[...(linked.get(row.key)?.planIds||[])],
    })) : [];
    const relevantProviders = paid.providers.filter(p=>chosenRows.some(row=>row.platform===p.platform));
    const partial = relevantProviders.some(p=>p.status==='failed' || p.incomplete) || chosenRows.some(row=>!paid.rows.some(current=>current.key===row.key));
    result.spend = view!=='marketing' || partial || chosenRows.some(row=>row.spend==null) ? null : chosenRows.reduce((sum,row)=>sum+Number(row.spend),0);
    result.interactions = view!=='marketing' || partial || chosenRows.some(row=>row.interactions==null) ? null : chosenRows.reduce((sum,row)=>sum+Number(row.interactions),0);
    result.leadsFromAds = view!=='marketing' || partial || chosenRows.some(row=>row.leads==null) ? null : chosenRows.reduce((sum,row)=>sum+Number(row.leads),0);
    result.creatives = view!=='marketing' ? [] : chosenRows.flatMap(row=>(row.creatives || []).map(ad=>({
      adId:ad.adId,name:ad.name,platform:row.platform,campaignKey:row.key,campaignName:row.campaignName,
      spend:ad.spend,leads:ad.leads,interactions:ad.interactions,
      postInteractions:null,linkedProduct:null,
    })));
    const matched = selectedMatches;
    result.hasConfirmedLeadAttribution = matchedById > 0;
    result.hasNamedLeadAttribution = matchedByName > 0;
    // An external campaign can be shared across selected plans. A lead remains unique
    // across the report; do not assign it to one internal plan without evidence.
    const agentId = view === 'crm' && uuid.test(String(req.query.agent || '')) ? String(req.query.agent) : '';
    result.agentId = agentId;
    result.crm = matched.length ? rollup(matched, agentId) : null;
    result.crmByCampaign = chosenRows.map(row => {
      const members=matched.filter(lead=>lead.linkedCampaignKey===row.key);
      return {key:row.key,name:row.campaignName,platform:row.platform,
        ...(members.length?rollup(members,agentId):{leads:null,qualified:null,unqualified:null,sold:null,quality:null})};
    });
    const verifiedCampaign = new Map<string, LinkedCampaign>();
    for (const id of externalIds) {
      const match = [...linked.values()].find(entry => entry.campaignId === id);
      if (match) verifiedCampaign.set(id, match);
    }
    const platformRows = new Map<string,Row[]>();
    for (const lead of matched) {
      const provider = [...linked.values()].find(entry=>entry.key===lead.linkedCampaignKey)?.platform || sourceProvider(lead.source);
      const platform = provider === 'meta' && lead.metaPlatform === 'fb' ? 'facebook'
        : provider === 'meta' && lead.metaPlatform === 'ig' ? 'instagram' : leadPlatform(lead.source,provider);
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

    if (catalogRows.some(row=>!row.createdAt)) result.warnings.push('بعض المنصات لا تعيد تاريخ إنشاء الحملة؛ القائمة مقتصرة على الحملات التي أعادتها المنصة منذ نوفمبر 2026، وقد تتضمن حملة بدأت قبل ذلك.');
    if (partial) result.warnings.push('بعض الحملات المختارة قديمة أو لم تُرجع المنصات نتائج كاملة في الفترة المحددة؛ لم تُنقل أرقام فترات سابقة إلى الفترة الحالية ولم تُحسب القيم المجهولة صفرًا.');
    if (!plans.length) result.warnings.push('تم اختيار حملات إعلانية حقيقية من تفاعل النشر، لكن لا توجد خطة نشر داخلية مرتبطة بها؛ تفاصيل منتجات التسويق غير متاحة دون معرّف ربط موثّق.');
    if (!matched.length) result.warnings.push('لم نجد ليدات مرتبطة بدقة بالحملات المحددة. راجع جدول «عملاء المنصات غير المنسوبين» لمعرفة العملاء التاريخيين المسجلين بالمصدر فقط.');
    else result.warnings.push(`ربط العملاء: ${matchedById} برقم الحملة، و${matchedByName} بمطابقة اسم الحملة بدقة مع مصدر المنصة. حالات العملاء الحالية والمبيعات المعتمدة حتى نهاية الفترة.`);
    if ((result.sourceOnly?.leads||0)>0) result.warnings.push(`يوجد ${result.sourceOnly.leads} عميلًا من مصادر المنصات المختارة بدون هوية حملة يمكن التحقق منها؛ يظهرون بشكل منفصل ولا يُضافون إلى نسبة جودة حملة بعينها.`);
    if (view === 'marketing' && products.size) result.warnings.push('تفاصيل المنتجات تعرض الميزانية وتاريخ التمويل المعروفين. المصروف والتفاعل والعملاء على مستوى المنتج غير منسوبين حتى يتوفر ربط إعلان/منتج موثوق؛ لا يتم توزيع أرقام الحملة تقديريًا.');
    if (chosenRows.some(row=>(allCampaignIds.get(row.campaignId)||0)>1)) result.warnings.push('يوجد رقم حملة مكرر بين حسابات أو منصات؛ لا تُنسب له ليدات CRM دون هوية حساب موثقة.');
    if ([...linked.values()].some(v=>v.planIds.size>1)) result.warnings.push('حملة إعلانية مشتركة بين أكثر من حملة تسويق؛ تُحسب مرة واحدة في الإجمالي، ولا يُفترض تقسيمها بين الخطط.');
    return res.status(200).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'تعذر تحميل التقرير';
    console.error('Campaign insights failed',message);
    return res.status(500).json({ok:false,error:message});
  }
}

/** Pure, dependency-free contract helpers for offline reporting regression tests. */
export const campaignInsightTestHelpers = { quality, rollup, leadPlatform, sourceProvider, campaignAfterCutoff, resolveLeadCampaign };
