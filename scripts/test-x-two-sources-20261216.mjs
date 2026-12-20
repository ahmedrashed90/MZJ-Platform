// X: X Ads direct is primary, Windsor is the backup. One source per campaign, never summed or duplicated.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const esbuild = require(require.resolve('esbuild', { paths: [require.resolve('vite')] }));
const out = '_x-sources-test.bundle.mjs';
await esbuild.build({ entryPoints: ['server/_x-sources.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, packages: 'external', logLevel: 'error' });
try {
  const m = await import(`../${out}`);
  const direct = { selectedAccountId: 'A1', warnings: ['d'], campaigns: [{ accountId: 'A1', id: 'c1', name: 'one', spend: 2, impressions: 10 }] };
  const windsor = { campaigns: [
    { accountId: 'A1', id: 'c1', name: 'one', spend: 99, impressions: 999 },   // same campaign: must NOT be added or summed
    { accountId: 'A1', id: 'c2', name: 'two', spend: 5, impressions: 50 },    // only in Windsor: fills the gap
    { accountId: 'OTHER', id: 'c3', name: 'other account', spend: 1, impressions: 1 } ] };
  const merged = m.mergeXOverview(direct, windsor);
  assert.equal(merged.campaigns.length, 2);
  assert.equal(merged.campaigns.find(c => c.id === 'c1').spend, 2, 'direct number kept, Windsor not added');
  assert.equal(merged.campaigns.find(c => c.id === 'c1').source, 'x_ads');
  assert.equal(merged.campaigns.find(c => c.id === 'c2').source, 'windsor');
  assert(merged.warnings.length === 2, 'gap fill is announced');
  assert.equal(m.mergeXOverview(direct, null).campaigns.length, 1, 'no backup: direct only');
  // details: direct ads win; Windsor only when direct has none, and never mixed
  const dd = { ads: [{ adId: 'p1' }], warnings: [] };
  assert.equal(m.mergeXDetails(dd, { ads: [{ adId: 'w1' }] }), dd);
  const empty = { ads: [], warnings: [] };
  const filled = m.mergeXDetails(empty, { ads: [{ adId: 'w1' }], warnings: [] });
  assert.deepEqual(filled.ads, [{ adId: 'w1' }]);
  assert.equal(m.mergeXDetails(empty, { ads: [] }), empty);
} finally { fs.rmSync(out, { force: true }); }
const read = (f) => fs.readFileSync(f, 'utf8');
assert(/ensureXAdsCatalog\(sql\)\) \{[\s\S]*?continue/.test(read('server/_direct-windsor-ads.ts')), 'Windsor catalog is used only when the direct catalog failed');
assert(/group_id<>campaign_id/.test(read('server/_direct-windsor-ads.ts')), 'Windsor never adds campaign-as-group rows beside real X groups');
assert(/c\.group_id=c\.campaign_id/.test(read('server/_publish-campaign-catalog.ts')) && /c\.group_id=c\.campaign_id/.test(read('server/_marketing-report-data.ts')), 'readers hide Windsor shadow rows when real groups exist');
assert(/catch\(directError\)/.test(read('server/marketing/unified-reports.ts')), 'report falls back to Windsor for one campaign');
assert(/mergeXOverview\(direct, backup\)/.test(read('server/marketing/direct-publish.ts')), 'overview merges the two sources');
console.log('x two sources checks passed');
