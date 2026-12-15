// X catalog identities must be written by a write request, never by the read-only catalog GET; X campaigns tab shows all campaigns in SAR.
const fs = require('fs'); const assert = require('assert');
const read = (f) => fs.readFileSync(f, 'utf8');
const wf = read('server/marketing/workflow.ts');
const get = wf.slice(wf.indexOf("resource === 'work_publish_campaign_catalog'"), wf.indexOf("resource === 'work_strategy_drafts'"));
assert(get.length > 100, 'catalog GET block found');
assert(!/ensureWindsorAdsCatalog|ensureXAdsCatalog|syncTrackingCatalog/.test(get), 'catalog GET must not write');
assert(/action === 'work_refresh_ads_catalog'/.test(wf) && /ensureWindsorAdsCatalog\(sql,platform\)/.test(wf), 'write action refreshes the catalog');
assert(/platform!=='x' && platform!=='linkedin'/.test(wf), 'write action limited to x/linkedin');
const ui = read('src/marketing/workflow/StrategyDrafts.tsx');
assert(/work_refresh_ads_catalog/.test(ui) && /singlePlatform==='x'\|\|singlePlatform==='linkedin'/.test(ui), 'wizard refreshes X/LinkedIn before reading');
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
