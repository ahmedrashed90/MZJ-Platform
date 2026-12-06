/** Read-only, evidence-based campaign/CRM reporting. Never attribute a provider
 * campaign's totals to each marketing product without an ad-level link. */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getSql } from './_db.js';
import { marketingStrategyCampaignAdGroupLinksReady, marketingStrategyCampaignCreativeLinksReady } from './_marketing-workflow-schema.js';
import { requireUser, type SessionUser } from './_auth.js';
import { userScope, crmLeadScopeSql } from './_crm-utils.js';
import { hasPermission } from '../shared/system-access.js';
import { campaignReportPlatformCode, validateCampaignReportRange, type CampaignReportRow } from '../shared/campaign-report.js';
import { consolidatedCampaignReport } from './_marketing-campaign-report.js';
import { campaignIdKey, campaignSourceProvider, extractCampaignEvidence, resolveEvidenceCampaign, uniqueCustomerRows, uniqueCampaignCustomerRows, partitionCampaignEvidenceForReport, type CampaignEvidence, type Attribution } from './_campaign-attribution-evidence.js';
import type { CampaignAdDetailsPayload } from '../shared/campaign-ad-details.js';

type Sql = ReturnType<typeof getSql>;
type Row = Record<string, any>;

/** Read-only CRM evidence query contract. SQL aliases match these fields exactly.
 * Campaign identity is separate from mutable CRM customer fields.
 * Make the customer and campaign keys mandatory so deduplication cannot erase
 * them through an overly broad Record<> type. */
type CampaignLeadDatabaseRow = {
  id: string;
  agent: string | null;
  status: string | null;
  eventPayload: Record<string, unknown> | null;
  eventKey: string;
  source: string | null;
  sold: boolean;
  soldAgent: string | null;
};
type CampaignLeadRow = CampaignLeadDatabaseRow & {
  evidence: CampaignEvidence;
  metaPlatform: string;
};
type LinkedCampaignLeadRow = CampaignLeadRow & {
  linkedCampaignKey: string;
  attributionMethod: Attribution['method'];
};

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
/** Each provider's origin is read from the import EVENT, not the mutable lead. */
const sourceProvider = campaignSourceProvider;
function leadPlatform(source: unknown, provider: string) {
  const value=norm(source);
  if (value.includes('facebook') || value === 'fb' || value.includes('فيسبوك')) return 'facebook';
  if (value.includes('instagram') || value === 'ig' || value.includes('انستجرام') || value.includes('إنستجرام')) return 'instagram';
  if (value.includes('tiktok') || value.includes('تيك توك')) return 'tiktok';
  if (value.includes('snap') || value.includes('سناب شات')) return 'snapchat';
  return provider;
}
/** The platform subtype is a display-only label: never use it for campaign
 * matching or mutate the original provider evidence. Unknown Meta subtype
 * remains Meta; it is never guessed as Facebook or Instagram. */
function verifiedDisplayPlatform(row: CampaignLeadRow, provider: string): string {
  if (provider !== 'meta') return provider;
  const subtype = norm(row.evidence.metaPlatform || row.metaPlatform);
  if (subtype === 'fb' || subtype === 'facebook' || subtype === 'فيسبوك') return 'facebook';
  if (subtype === 'ig' || subtype === 'instagram' || subtype === 'إنستجرام' || subtype === 'انستجرام') return 'instagram';
  const fromImport = leadPlatform(row.source, 'meta');
  return fromImport === 'facebook' || fromImport === 'instagram' ? fromImport : 'meta';
}
function campaignDisplayPlatform(provider: string, rows: CampaignLeadRow[]): string {
  if (provider !== 'meta' || !rows.length) return provider;
  const labels = new Set(rows.map(row => verifiedDisplayPlatform(row, provider)));
  if (labels.size === 1) return [...labels][0];
  return labels.size === 2 && labels.has('facebook') && labels.has('instagram') ? 'meta_mixed' : 'meta';
}
function campaignAfterCutoff(row: CampaignReportRow): boolean {
  const stamp=String(row.createdAt || '').trim();
  if (!stamp) return true; // Creation timestamp missing from certain providers.
  const date=stamp.slice(0,10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date>=PILOT_START : true;
}

// Return campaign identities seen in successful inbound imports since November.
// These ARE NOT fabricated paid-ad metrics, and cannot replace an ADS API row.
// They allow Oct campaigns with verified Nov customers to remain selectable.
async function importedCampaignCatalog(sql: Sql): Promise<Array<{provider:string;accountId:string;campaignId:string;campaignName:string}>> {
  const raw = await sql<Row[]>`
    select distinct
      coalesce(nullif(i.payload->>'sourceCode',''),nullif(i.payload->>'source_code',''),'') as source,
      coalesce(nullif(i.payload->>'campaignId',''),nullif(i.payload->>'campaign_id',''),
        nullif(i.payload->'raw'->>'campaignId',''),nullif(i.payload->'raw'->>'campaign_id',''),
        nullif(i.payload->'rawSheetRow'->>'campaignId',''),nullif(i.payload->'rawSheetRow'->>'campaign_id','')) as "campaignId",
      coalesce(nullif(i.payload->>'originalCampaignName',''),nullif(i.payload->'raw'->>'campaignName',''),
        nullif(i.payload->'raw'->>'campaign_name',''),nullif(i.payload->>'sheetCampaignName',''),
        nullif(i.payload->>'sheet_campaign_name','')) as "campaignName",
      coalesce(nullif(i.payload->>'adAccountId',''),nullif(i.payload->'raw'->>'adAccountId',''),
        nullif(i.payload->>'accountId',''),nullif(i.payload->'raw'->>'account_id',''),'') as "accountId"
    from crm.lead_events e join integrations.inbound_events i
      on i.event_key=e.details->>'eventId' and i.source=e.details->>'routeSource'
    where e.event_type='lead_import_received' and e.created_at >= ${PILOT_START}::date
  `;
  const map=new Map<string,{provider:string;accountId:string;campaignId:string;campaignName:string}>();
  const [manualTable]=await sql<{available:boolean}[]>`
    select to_regclass('marketing.campaign_lead_evidence') is not null as available`;
  if (manualTable?.available) {
    const verified=await sql<Row[]>`
      select distinct provider, account_id as "accountId",campaign_id as "campaignId",
        campaign_name as "campaignName"
      from marketing.campaign_lead_evidence`;
    for (const r of verified) raw.push({...r,source:r.provider==='meta'?'meta_lead':`${r.provider}_lead`});
  }
  for (const row of raw) {
    const provider=sourceProvider(row.source), campaignId=campaignIdKey(row.campaignId);
    if (!provider || !campaignId) continue;
    const accountId=String(row.accountId||'').trim();
    const key=`${provider}:${accountId.replace(/^act_/i,'')}:${campaignId}`;
    if (!map.has(key)) map.set(key,{provider,accountId,campaignId,campaignName:String(row.campaignName||campaignId).trim()});
  }
  return [...map.values()];
}

function mergeCampaignCatalog(providerRows: CampaignReportRow[], imported: Awaited<ReturnType<typeof importedCampaignCatalog>>) {
  const history=new Set(imported.map(x=>`${x.provider}:${x.campaignId}`));
  const rows=providerRows.filter(row=>campaignAfterCutoff(row)||history.has(`${row.platform}:${campaignIdKey(row.campaignId)}`));
  // The advertising provider is authoritative for account names, costs and metrics.
  for (const item of imported) {
    const matches=rows.filter(row=>row.platform===item.provider && campaignIdKey(row.campaignId)===item.campaignId);
    if (matches.length === 1 && (!item.accountId || matches[0].accountId.replace(/^act_/i,'')===item.accountId.replace(/^act_/i,''))) continue;
    if (matches.length > 0 && !item.accountId) continue; // Ambiguous account - do not assign.
    const accountId=item.accountId || 'crm-import-unverified-account';
    const key=`${item.provider}:${accountId}:${item.campaignId}`;
    if (rows.some(row=>row.key===key)) continue;
    rows.push({key,platform:item.provider,platformName:item.provider==='meta'?'Meta':item.provider==='snapchat'?'Snapchat':'TikTok',
      accountId,accountName:item.accountId || '—',
      currency:'SAR',sourceCurrency:'SAR',exchangeRate:1,campaignId:item.campaignId,campaignName:item.campaignName,
      status:'crm_import_only',createdAt:'',spend:null,clicks:null,leads:null,costPerLead:null,
      interactions:null,impressions:null,videoViews:null,interactionsDefinition:'بيانات CRM فقط',managerName:'',creatives:[]});
  }
  return rows;
}

/** Read-only journey: imported event → immutable campaign ID → original CRM lead.
 * Unlike the previous implementation, there is NO filter on crm.leads.registered_at,
 * and NEVER a campaign-name lookup from crm.leads.car_name/campaign_name.
 */
async function attributedCrmLeads(sql: Sql, providers: string[], user: SessionUser, view: string): Promise<CampaignLeadRow[]> {
  if (!providers.length) return [];
  const scopeFilter = view==='crm' ? crmLeadScopeSql(sql,userScope(user)) : sql`true`;
  const codes=providers.flatMap(provider=>provider==='meta' ? ['meta_lead','facebook_lead','instagram_lead']
    : provider==='snapchat' ? ['snapchat_lead'] : provider==='tiktok' ? ['tiktok_lead'] : []);
  if (!codes.length) return [];
  const rows=await sql<CampaignLeadDatabaseRow[]>`
    select l.id::text as id,l.assigned_to::text as agent,
      coalesce(sr.status_label,l.status_label) as status,
      i.payload as "eventPayload", i.event_key as "eventKey",
      coalesce(nullif(i.payload->>'sourceCode',''),nullif(i.payload->>'source_code',''),nullif(e.details->>'sourceCode','')) as source,
      exists(select 1 from crm.sales_transactions st where st.lead_id=l.id and st.is_cancelled=false) as sold,
      (select st.assigned_to::text from crm.sales_transactions st where st.lead_id=l.id and st.is_cancelled=false
         order by st.sale_at desc,st.id desc limit 1) as "soldAgent"
    from crm.lead_events e
    join integrations.inbound_events i on i.event_key=e.details->>'eventId' and i.source=e.details->>'routeSource'
    join crm.leads l on l.id=e.lead_id
    left join lateral (
      select r.status_label from crm.service_requests r where r.lead_id=l.id
      order by r.opened_at desc,r.id desc limit 1
    ) sr on true
    where e.event_type='lead_import_received' and l.is_deleted=false and ${scopeFilter}
      and coalesce(nullif(i.payload->>'sourceCode',''),nullif(i.payload->>'source_code',''),
        nullif(e.details->>'sourceCode',''))=any(${codes}::text[])
  `;
  const [manualTable]=await sql<{available:boolean}[]>`
    select to_regclass('marketing.campaign_lead_evidence') is not null as available`;
  if (manualTable?.available) {
    // Only explicitly reviewed links, never a guessed phone/date/car association.
    const checked=await sql<CampaignLeadDatabaseRow[]>`
      select l.id::text as id,l.assigned_to::text as agent,
        coalesce(sr.status_label,l.status_label) as status,
        jsonb_build_object(
          'sourceCode',case m.provider when 'meta' then 'meta_lead'
            when 'snapchat' then 'snapchat_lead' else 'tiktok_lead' end,
          'campaignId',m.campaign_id,'originalCampaignName',m.campaign_name,
          'adAccountId',m.account_id,'adId',m.ad_id,
          'externalLeadId',m.external_lead_id,'occurredAt',m.original_occurred_at
        ) as "eventPayload",
        m.id::text as "eventKey",
        case m.provider when 'meta' then 'meta_lead' when 'snapchat' then 'snapchat_lead'
          else 'tiktok_lead' end as source,
        exists(select 1 from crm.sales_transactions st where st.lead_id=l.id
          and st.is_cancelled=false) as sold,
        (select st.assigned_to::text from crm.sales_transactions st where st.lead_id=l.id
          and st.is_cancelled=false order by st.sale_at desc,st.id desc limit 1) as "soldAgent"
      from marketing.campaign_lead_evidence m join crm.leads l on l.id=m.lead_id
      left join lateral (
        select r.status_label from crm.service_requests r where r.lead_id=l.id
        order by r.opened_at desc,r.id desc limit 1
      ) sr on true
      where l.is_deleted=false and ${scopeFilter} and m.provider=any(${providers}::text[])
    `;
    rows.push(...checked);
  }
  return rows.map(row=>({
    ...row,
    evidence:extractCampaignEvidence({...row.eventPayload,sourceCode:row.source},String(row.id||''),String(row.eventKey||'')),
    metaPlatform:String(row.eventPayload?.metaPlatform||row.eventPayload?.meta_platform||'')
  }));
}

const rollup = (rows: CampaignLeadRow[], agentId = '') => {
  const list = uniqueCustomerRows(rows.filter(row=>!agentId || row.agent===agentId));
  const sold=list.filter(row=>row.sold && (!agentId || row.soldAgent===agentId)).length;
  const qualified=list.filter(row=>!row.sold && norm(row.status)===norm('مؤهل')).length;
  const unqualified=list.filter(row=>!row.sold && norm(row.status)===norm('غير مؤهل')).length;
  const newCustomers=list.filter(row=>!row.sold && norm(row.status)===norm('عميل جديد')).length;
  const postponed=list.filter(row=>!row.sold && norm(row.status)===norm('مؤجل')).length;
  const completed=list.filter(row=>!row.sold && norm(row.status)===norm('تم الانتهاء')).length;
  return {leads:list.length,qualified,unqualified,newCustomers,postponed,completed,sold,quality:quality(sold,list.length)};
};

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
    // Dates are internal for provider metrics only. Users select campaigns,
    // never an arbitrary customer-registration window.
    const trailingStart=new Date(`${today}T00:00:00.000Z`);
    trailingStart.setUTCDate(trailingStart.getUTCDate()-364);
    const periodStart=trailingStart.toISOString().slice(0,10);
    // Provider APIs permit limited report windows. Keep every documented CRM
    // campaign selectable without pretending a rolling ads window is lifetime spend.
    const providerFrom=periodStart > '2026-10-01' ? periodStart : '2026-10-01';
    const {from,to} = validateCampaignReportRange(providerFrom,today);
    // On-demand drill-down ONLY in the standalone Marketing Campaign Reports page.
    // Return BEFORE consolidated report/CRM/planning reads. Other views are unchanged.
    if (mode === 'ad_groups') {
      if (view !== 'marketing') return res.status(403).json({ok:false,error:'هذه التفاصيل متاحة لتقارير التسويق فقط'});
      const platform=String(req.query.platform||'').trim().toLowerCase();
      const accountId=String(req.query.accountId||'').trim();
      const campaignId=String(req.query.campaignId||'').trim();
      if (!['tiktok','meta','snapchat'].includes(platform) || !accountId || !campaignId ||
        accountId.length>180 || campaignId.length>180 || /[\u0000-\u001f]/.test(accountId+campaignId))
        return res.status(400).json({ok:false,error:'معرّف الحملة أو المنصة غير صالح'});
      const period=validateCampaignReportRange(req.query.from||from,req.query.to||today);
      const {loadCampaignAdGroups}=await import('./_campaign-ad-choices.js');
      const details=await loadCampaignAdGroups(sql,platform,accountId,campaignId,period.from,period.to);
      res.setHeader('Cache-Control','private, no-store');
      const schemaReady=await marketingStrategyCampaignAdGroupLinksReady(sql);
      const creativeSchemaReady=await marketingStrategyCampaignCreativeLinksReady(sql);
      return res.status(200).json({ok:true,platform,accountId,campaignId,from:period.from,to:period.to,
        groups:details.groups,incomplete:details.incomplete,warnings:details.warnings,schemaReady,creativeSchemaReady});
    }
    if (mode === 'ad_details') {
      if (view !== 'marketing') return res.status(403).json({ok:false,error:'هذه التفاصيل متاحة لتقارير التسويق فقط'});
      const platform=String(req.query.platform||'').trim().toLowerCase();
      const accountId=String(req.query.accountId||'').trim();
      const campaignId=String(req.query.campaignId||'').trim();
      if (!['tiktok','meta','snapchat'].includes(platform) || !accountId || !campaignId ||
        accountId.length>180 || campaignId.length>180 || /[\u0000-\u001f]/.test(accountId+campaignId))
        return res.status(400).json({ok:false,error:'معرّف الحملة أو المنصة غير صالح'});
      const period=validateCampaignReportRange(req.query.from||from,req.query.to||to);
      const {loadCampaignAdChoices}=await import('./_campaign-ad-choices.js');
      const details=await loadCampaignAdChoices(sql,platform,accountId,campaignId,period.from,period.to);
      const payload:CampaignAdDetailsPayload={ok:true,platform:platform as CampaignAdDetailsPayload['platform'],
        accountId,campaignId,from:period.from,to:period.to,currency:'SAR',
        sourceCurrency:details.sourceCurrency,ads:details.ads,adGroups:details.adGroups,
        incomplete:details.incomplete,warnings:details.warnings};
      res.setHeader('Cache-Control','private, no-store');
      return res.status(200).json(payload);
    }
    const paid = await consolidatedCampaignReport(sql,from,to,false);
    const imported = await importedCampaignCatalog(sql);
    const catalogRows = mergeCampaignCatalog(paid.rows,imported);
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
    const index = new Map(paid.rows.map(row => [row.key,row]));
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
    const allCampaignIds=new Map<string,number>();
    for (const row of catalogRows) {
      const id=`${row.platform}:${campaignIdKey(row.campaignId)}`;
      allCampaignIds.set(id,(allCampaignIds.get(id)||0)+1);
    }
    const reportProviders=[...new Set(chosenRows.map(row=>row.platform))];
    const evidenceRows=await attributedCrmLeads(sql,reportProviders,user,view);
    const {selectedMatches,sourceOnlyByProvider}=partitionCampaignEvidenceForReport(evidenceRows,catalogRows,selectedKeys);
    const sourceOnlyCustomers=uniqueCustomerRows(sourceOnlyByProvider);
    // Different sheets/retries may record the same real lead; no new CRM lead is
    // created and a campaign's customers are counted once by crm.leads.id.
    const matched=uniqueCampaignCustomerRows(selectedMatches);
    const requestedAgent = view==='crm' && uuid.test(String(req.query.agent||'')) ? String(req.query.agent) : '';
    const visibleMatched = matched.filter(row=>!requestedAgent || row.agent===requestedAgent);
    const matchedById = visibleMatched.filter(row=>row.attributionMethod==='id').length;
    const matchedByName = visibleMatched.filter(row=>row.attributionMethod==='name').length;
    const sourceOnlyMetrics=sourceOnlyCustomers.length ? rollup(sourceOnlyCustomers,requestedAgent) : null;
    result.attribution = {matchedById,matchedByName,sourceOnly:sourceOnlyMetrics?.leads||0};
    result.sourceOnly = sourceOnlyMetrics;
    result.sourceOnlyByPlatform = reportProviders.map(platform=>{
      const rows=sourceOnlyByProvider.filter(lead=>lead.evidence.provider===platform);
      return {platform,...(rows.length?rollup(rows,requestedAgent):{leads:0,qualified:0,unqualified:0,newCustomers:0,postponed:0,completed:0,sold:0,quality:null})};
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
    result.hasConfirmedLeadAttribution = matchedById > 0;
    result.hasNamedLeadAttribution = matchedByName > 0;
    // An external campaign can be shared across selected plans. A lead remains unique
    // across the report; do not assign it to one internal plan without evidence.
    const agentId = view === 'crm' && uuid.test(String(req.query.agent || '')) ? String(req.query.agent) : '';
    result.agentId = agentId;
    result.crm = matched.length ? rollup(matched, agentId) : {leads:0,qualified:0,unqualified:0,newCustomers:0,postponed:0,completed:0,sold:0,quality:null};
    result.crmByCampaign = chosenRows.map(row => {
      const members=matched.filter(lead=>lead.linkedCampaignKey===row.key);
      return {key:row.key,name:row.campaignName,platform:row.platform,
        displayPlatform:campaignDisplayPlatform(row.platform,members),
        ...(members.length?rollup(members,agentId):{leads:0,qualified:0,unqualified:0,newCustomers:0,postponed:0,completed:0,sold:0,quality:null})};
    });
    const platformRows = new Map<string,LinkedCampaignLeadRow[]>();
    for (const lead of matched) {
      const provider = [...linked.values()].find(entry=>entry.key===lead.linkedCampaignKey)?.platform || sourceProvider(lead.source);
      const platform = verifiedDisplayPlatform(lead,provider);
      if (!platformRows.has(platform)) platformRows.set(platform,[]);
      platformRows.get(platform)!.push(lead);
    }
    // Display only platforms with attributed customers, not empty Facebook/Instagram placeholders.
    const platforms = new Set(platformRows.keys());
    result.byPlatform = [...platforms].map(platform=>{
      const covered = platformRows.get(platform) || [];
      return {platform,...(covered.length ? rollup(covered, agentId) : {leads:null,qualified:null,unqualified:null,newCustomers:null,postponed:null,completed:null,sold:null,quality:null})};
    });
    result.quality = result.crm?.quality ?? null;
    result.costPerLead = result.spend !== null && result.crm?.leads ? result.spend / result.crm.leads : null;

    if (providerFrom > '2026-10-01') result.warnings.push(`بيانات الإنفاق والتفاعل من منصات الإعلان تغطي الفترة ${providerFrom} إلى ${today} فقط؛ أما أعداد عملاء CRM فلا تُقيّد بتواريخ التسجيل.`);
    if (catalogRows.some(row=>!row.createdAt)) result.warnings.push('بعض الحملات من سجلات CRM أو منصات لا تقدم تاريخ الإنشاء. وجود عميل بعد نوفمبر لا يثبت أن الحملة أُنشئت في نوفمبر.');
    if (partial) result.warnings.push('أرقام الإنفاق متاحة فقط من منصة الإعلان حين تعيد بيانات كاملة؛ حملات CRM التاريخية قد لا تحتوي مصروفًا، والقيم غير المتاحة ليست صفرًا.');
    if (!plans.length) result.warnings.push('تم اختيار حملات إعلانية حقيقية من تفاعل النشر، لكن لا توجد خطة نشر داخلية مرتبطة بها؛ تفاصيل منتجات التسويق غير متاحة دون معرّف ربط موثّق.');
    if (!matched.length) result.warnings.push('لم نجد ليدات مرتبطة بدقة بالحملات المحددة. راجع جدول «عملاء المنصات غير المنسوبين» لمعرفة العملاء التاريخيين المسجلين بالمصدر فقط.');
    else result.warnings.push(`ربط العملاء من أحداث الاستيراد الأصلية: ${matchedById} ارتباطًا برقم الحملة، و${matchedByName} باسم Meta الدقيق. الحالات الحالية والمبيعات من المصدر المعتمد بدون فلتر تاريخ العميل.`);
    if ((result.sourceOnly?.leads||0)>0) result.warnings.push(`يوجد ${result.sourceOnly.leads} عميلًا من مصادر المنصات المختارة بدون هوية حملة يمكن التحقق منها؛ يظهرون بشكل منفصل ولا يُضافون إلى نسبة جودة حملة بعينها.`);
    if (view === 'marketing' && products.size) result.warnings.push('تفاصيل المنتجات تعرض الميزانية وتاريخ التمويل المعروفين. المصروف والتفاعل والعملاء على مستوى المنتج غير منسوبين حتى يتوفر ربط إعلان/منتج موثوق؛ لا يتم توزيع أرقام الحملة تقديريًا.');
    if (chosenRows.some(row=>(allCampaignIds.get(`${row.platform}:${campaignIdKey(row.campaignId)}`)||0)>1)) result.warnings.push('يوجد رقم حملة مكرر بين حسابات أو منصات؛ لا تُنسب له ليدات CRM دون هوية حساب موثقة.');
    if ([...linked.values()].some(v=>v.planIds.size>1)) result.warnings.push('حملة إعلانية مشتركة بين أكثر من حملة تسويق؛ تُحسب مرة واحدة في الإجمالي، ولا يُفترض تقسيمها بين الخطط.');
    return res.status(200).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'تعذر تحميل التقرير';
    console.error('Campaign insights failed',message);
    return res.status(500).json({ok:false,error:message});
  }
}

/** Pure, dependency-free contract helpers for offline reporting regression tests. */
export const campaignInsightTestHelpers = { quality, rollup, leadPlatform, verifiedDisplayPlatform, campaignDisplayPlatform, sourceProvider, campaignAfterCutoff, mergeCampaignCatalog, resolveEvidenceCampaign, uniqueCustomerRows, uniqueCampaignCustomerRows, partitionCampaignEvidenceForReport };
