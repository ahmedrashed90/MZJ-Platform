'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { createLoader } = require('./marketing-workflow-test-support.cjs');
const root = path.resolve(__dirname, '..');
const load = createLoader(root);
const { creativeCountsByGroup } = load('src/marketing/pages/direct-campaign-display.ts');
const original = Object.freeze([
  Object.freeze({ adId: 'zero', groupId: 'g1', spend: 0, impressions: 0, clicks: 0 }),
  Object.freeze({ adId: 'unknown', groupId: 'g1', spend: null, impressions: null, clicks: null }),
  Object.freeze({ adId: 'positive', groupId: 'g2', spend: 0.001, impressions: 1, clicks: 0 }),
]);
assert.deepEqual([...creativeCountsByGroup(original)], [['g1', 2], ['g2', 1]]);
assert.equal(original.length, 3, 'display must not mutate or hide zero-activity identities');
const file = path.join(root, 'src/marketing/pages/DirectPublishPage.tsx');
const source = fs.readFileSync(file, 'utf8');
const diagnostics = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, isolatedModules: true }, fileName: file, reportDiagnostics: true }).diagnostics;
assert.equal(diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0, 'TSX syntax must be valid');
assert(source.includes('const visibleAds = ads;') && source.includes('creativeCountsByGroup(visibleAds)')); // Date filters never remove verified ad identities.
assert(source.includes('className="dp-campaign-detail"') && !source.includes('className="dp-drill-row"'));
assert(source.includes('onBack={closeCampaign}') && source.includes('ad.videoUrl'));
console.log('PASS direct publish display: zero and missing activity identities retained, consistent counts, non-mutating, TSX syntax');
