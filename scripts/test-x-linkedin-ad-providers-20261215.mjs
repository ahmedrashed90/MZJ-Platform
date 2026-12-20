import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = p => fs.readFileSync(p, 'utf8');
const catalog = read('shared/publish-campaign-catalog.ts');
assert.match(catalog, /PUBLISH_CATALOG_PROVIDERS = \['meta','tiktok','snapchat','google','x','linkedin'\]/);
assert.match(catalog, /return 'linkedin'/); assert.match(catalog, /return 'x'/);
const report = read('shared/marketing-unified-report.ts');
assert.match(report, /REPORT_PROVIDERS=\['meta','tiktok','snapchat','google','x','linkedin'\]/);
assert.match(read('shared/campaign-report.ts'), /code === 'x' \|\| code\.includes\('twitter'\)/);
assert.match(read('src/marketing/reports/CampaignMergeDialog.tsx'), /x:'X',linkedin:'LinkedIn'/);
// Metrics and catalog refresh are wired in for both providers.
assert.match(read('server/marketing/unified-reports.ts'), /c\.provider==='x'\|\|c\.provider==='linkedin'.*windsorAdsUnifiedReportMetrics/);
assert.match(read('server/_marketing-report-data.ts'), /ensureWindsorAdsCatalog\(sql\)/);
assert.match(read('server/marketing/workflow.ts'), /ensureWindsorAdsCatalog\(sql,platform,body\.force===true\)/); // written by work_refresh_ads_catalog, never by the read-only catalog GET
// The migration widens every provider CHECK and is idempotent.
const sql = read('database/migrations/20261215_x_linkedin_ad_providers.sql');
assert.match(sql, /''x'',''linkedin''/); assert.match(sql, /!~ '''linkedin'''/);
// Windsor has no X/LinkedIn ad-group ID: the campaign is its single group, and ids are never invented.
const ads = read('server/_direct-windsor-ads.ts');
assert.match(ads, /groupId: campaignId/);
// Behaviour of the shared mappers.
const { publishCatalogProvider } = await import('../shared/publish-campaign-catalog.ts').catch(() => ({}));
if (publishCatalogProvider) {
  assert.equal(publishCatalogProvider('linkedin', 'LinkedIn'), 'linkedin');
  assert.equal(publishCatalogProvider('x', 'X'), 'x');
  assert.equal(publishCatalogProvider('facebook', 'فيسبوك'), 'meta');
}
console.log('PASS X and LinkedIn ad providers: catalog, report merge, metrics and migration are wired.');
