// X catalog identities must be written by a write request, never by the read-only catalog GET; X campaigns tab shows all campaigns in SAR.
const fs = require('fs'); const assert = require('assert');
const read = (f) => fs.readFileSync(f, 'utf8');
const wf = read('server/marketing/workflow.ts');
const get = wf.slice(wf.indexOf("resource === 'work_publish_campaign_catalog'"), wf.indexOf("resource === 'work_strategy_drafts'"));
assert(get.length > 100, 'catalog GET block found');
assert(!/ensureWindsorAdsCatalog|ensureXAdsCatalog|syncTrackingCatalog/.test(get), 'catalog GET must not write');
assert(/action === 'work_refresh_ads_catalog'/.test(wf) && /ensureWindsorAdsCatalog\(sql,platform,body\.force===true\)/.test(wf), 'write action refreshes the catalog');
assert(/platform!=='x' && platform!=='linkedin'/.test(wf), 'write action limited to x/linkedin');
const ui = read('src/marketing/workflow/StrategyDrafts.tsx');
assert(/work_refresh_ads_catalog/.test(ui) && /platformCodes\.some\(code=>code==='x'\|\|code==='linkedin'\)/.test(ui), 'wizard refreshes X/LinkedIn before reading');
const x = read('server/_direct-x-ads.ts');
const overview = x.slice(x.indexOf('export async function xAdsOverview'), x.indexOf('async function campaignHierarchy'));
assert(!/row\.impressions > 0 \|\| \(row\.spend \?\? 0\) > 0 \|\| row\.status === "ACTIVE"/.test(overview), 'overview must list every campaign');
assert(/spendSar: adMoneySar\(spend, currency\)/.test(overview) && /hasDelivery/.test(overview), 'overview exposes SAR spend and delivery flag');
const page = read('src/marketing/pages/DirectPublishPage.tsx');
assert(/get\("debug"\) === "1"/.test(page), 'probe hidden unless debug');
assert(/تصدير CSV/.test(page.slice(page.indexOf('function WindsorAdsPanel'))) && /مسح الفلاتر/.test(page.slice(page.indexOf('function WindsorAdsPanel'))), 'ads panel has CSV and filters');
console.log('x ads catalog write + campaigns tab checks passed');
// "x" is a one-letter platform code: the campaign link save must accept it (it was rejected as «بيانات غير صحيحة»).
{
  const sd = fs.readFileSync('server/marketing/strategy-drafts.ts', 'utf8');
  const m = /!\/\^(\[a-z0-9_-\]\{\d+,\d+\})\$\/\.test\(platform\)/.exec(sd);
  assert(m, 'platform pattern found');
  assert(new RegExp('^' + m[1] + '$').test('x'), 'link save accepts platform code x');
  assert(new RegExp('^' + m[1] + '$').test('linkedin') && new RegExp('^' + m[1] + '$').test('snapchat'), 'other platforms still accepted');
  assert(!new RegExp('^' + m[1] + '$').test('bad platform!'), 'invalid platform still rejected');
  console.log('platform code x accepted by campaign link save');
}
// X / LinkedIn campaigns must always be selectable in the report merge list: the later explicit key used to override the x/linkedin flag.
{
  const pc = fs.readFileSync('server/_publish-campaign-catalog.ts', 'utf8');
  assert(/reportActivitySinceNovember:row\.provider==='x'\|\|row\.provider==='linkedin'\|\|activity\.has\(/.test(pc), 'x/linkedin always eligible for reports');
  assert(!/\.\.\.\(row\.provider==='x'\|\|row\.provider==='linkedin'\?\{reportActivitySinceNovember:true\}:\{\}\)/.test(pc), 'no overridden spread left');
  console.log('x/linkedin report eligibility checks passed');
}
{
  const d = fs.readFileSync('src/marketing/reports/CampaignMergeDialog.tsx', 'utf8');
  const sh = fs.readFileSync('shared/marketing-unified-report.ts', 'utf8');
  assert(/selectablePlans=primaryReportPlans\(/.test(d), 'primary list uses December-onward filter');
  assert(/REPORT_PRIMARY_PLAN_START='2026-12-01'/.test(sh) && /p\.from>=REPORT_PRIMARY_PLAN_START/.test(sh), 'primary plans start at December 2026');
  console.log('primary campaign list starts at month 12');
}
{
  const d = fs.readFileSync('src/marketing/reports/CampaignMergeDialog.tsx', 'utf8');
  assert(/const visible=available\.filter\(c=>members\.includes\(c\.key\)\|\|\(!legacyTaken\.has\(c\.key\)&&!isCampaignExcluded\(exclusions,/.test(d) && /const shown=visible\.filter/.test(d), 'already merged or excluded campaigns are not offered again');
  console.log('merged campaigns hidden from the choices');
}
{
  const r = fs.readFileSync('src/marketing/workflow/PlanReport.tsx', 'utf8');
  const section = r.slice(r.indexOf('تفاصيل النشر حسب المنصة'));
  assert(!/<th scope="col">الكابشن<\/th>/.test(section) && !/<th scope="col">الهاشتاج<\/th>/.test(section), 'report publish table has no caption/hashtag columns');
  assert(/تاريخ النشر الفعلي/.test(section) && /colSpan=\{9\}/.test(section) && !/colSpan=\{10\}/.test(section), 'report publish table shows the actual publish date');
  assert(!/رابط المنشور/.test(section.slice(0, section.indexOf('</table>'))), 'post link column removed');
  console.log('plan report publish table checks passed');
}
{
  const sd = fs.readFileSync('server/marketing/strategy-drafts.ts', 'utf8');
  assert(/classifyWorkPublicationTiming\(fundingOn \|\| row\.scheduled_on,Boolean\(link\)&&!pendingCreative,linkedOn,today\)/.test(sd), 'only a complete creative link counts as published');
  const pd = fs.readFileSync('src/marketing/workflow/PlanDetail.tsx', 'utf8');
  assert(/line\.kind === 'campaign' \? 'تأخر في النشر'/.test(pd), 'campaign unlinked past due shows تأخر في النشر');
  console.log('creative-link timing rule checks passed');
}
