'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { createLoader } = require('./marketing-workflow-test-support.cjs');
const root = path.resolve(__dirname, '..');
const load = createLoader(root);
const { isZeroActivityCreative, visibleCreativeAds, creativeCountsByGroup } = load('src/marketing/pages/direct-campaign-display.ts');
const zero = { adId: 'zero', name: 'X-Trail SUV-Music_Refresh-1-20261204-230344-2_R1', groupId: 'g1', spend: 0, impressions: 0, clicks: 0, reach: 0, results: 0, leads: 0, videoViews: 0, interactions: 0, ctr: 0, costPerResult: null };
assert.equal(isZeroActivityCreative(zero), true);
assert.equal(isZeroActivityCreative({ ...zero, reach: null, results: null, leads: null }), true, 'optional metrics can be absent when delivery is known to be zero');
for (const key of ['spend', 'impressions', 'clicks', 'reach', 'results', 'leads', 'videoViews', 'interactions', 'ctr', 'costPerResult']) {
  assert.equal(isZeroActivityCreative({ ...zero, [key]: key === 'spend' ? 0.001 : 1 }), false, `nonzero ${key} must remain visible`);
}
for (const key of ['spend', 'impressions', 'clicks']) {
  for (const value of [null, undefined, NaN]) assert.equal(isZeroActivityCreative({ ...zero, [key]: value }), false, `unknown ${key} must remain visible`);
}
const unavailable = { ...zero, adId: 'unknown', spend: null, impressions: null, clicks: null, results: null, leads: null };
const positive = { ...zero, adId: 'positive', groupId: 'g2', impressions: 1, name: zero.name };
const original = Object.freeze([Object.freeze(zero), Object.freeze(unavailable), Object.freeze(positive)]);
const visible = visibleCreativeAds(original);
assert.deepEqual(visible.map(a => a.adId), ['unknown', 'positive']);
assert.deepEqual([...creativeCountsByGroup(visible)], [['g1', 1], ['g2', 1]]);
assert.equal(original.length, 3, 'display must not mutate source ads');
assert.deepEqual(visibleCreativeAds([zero]), []);
const file = path.join(root, 'src/marketing/pages/DirectPublishPage.tsx');
const source = fs.readFileSync(file, 'utf8');
const diagnostics = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, isolatedModules: true }, fileName: file, reportDiagnostics: true }).diagnostics;
assert.equal(diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0, 'TSX syntax must be valid');
assert(source.includes('visibleCreativeAds(details?.ads || [])') && source.includes('creativeCountsByGroup(visibleAds)'));
assert(source.includes('className="dp-campaign-detail"') && !source.includes('className="dp-drill-row"'));
assert(source.includes('onBack={closeCampaign}') && source.includes('ad.videoUrl'));
console.log('PASS direct publish display: zero-activity filtering, missing metrics retained, fractional spend retained, consistent counts, non-mutating, TSX syntax');
