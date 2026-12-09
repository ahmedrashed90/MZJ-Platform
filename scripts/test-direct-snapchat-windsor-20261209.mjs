import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

// The server module is TypeScript: transpile it and the shared range validator, stub only the network adapter.
const js = (file) => ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const toUrl = (code) => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const shared = toUrl(js('shared/campaign-report.ts'));
const stub = toUrl('export async function windsorSnapchatAdsData(){return {status:"ready",note:"",reports:[],errors:[]}}\nexport async function snapchatStandaloneCampaignAds(){return {ads:[],adGroups:[],warnings:[],incomplete:false}}');
const source = js('server/_direct-snapchat-windsor.ts')
  .replace('"../shared/campaign-report.js"', JSON.stringify(shared))
  .replace('"./_marketing-windsor-snapchat.js"', JSON.stringify(stub));
const m = await import(toUrl(source));

// Periods are inclusive Riyadh days; Windsor allows at most a year.
const now = new Date('2026-12-09T10:00:00Z');
assert.deepEqual(m.resolveSnapchatWindsorPeriod({ datePreset: 'last_7d' }, now), { preset: 'last_7d', since: '2026-12-03', until: '2026-12-09' });
assert.deepEqual(m.resolveSnapchatWindsorPeriod({ datePreset: 'this_month' }, now), { preset: 'this_month', since: '2026-12-01', until: '2026-12-09' });
assert.deepEqual(m.resolveSnapchatWindsorPeriod({ datePreset: 'last_month' }, now), { preset: 'last_month', since: '2026-11-01', until: '2026-11-30' });
assert.deepEqual(m.resolveSnapchatWindsorPeriod({ since: '2026-11-01', until: '2026-11-30' }, now), { preset: 'custom', since: '2026-11-01', until: '2026-11-30' });
assert.throws(() => m.resolveSnapchatWindsorPeriod({ since: '2025-01-01', until: '2026-12-09' }, now));
assert.throws(() => m.resolveSnapchatWindsorPeriod({ datePreset: 'lifetime' }, now));

// Overview: nothing Windsor does not return is invented (null, not 0); biggest spend first.
const payload = { status: 'ready', note: '', errors: [], reports: [
  { account: { id: 'acc-1', name: 'Self Service', currency: 'SAR' }, incomplete: false, warnings: ['w1'], campaigns: [
    { id: 'c-1', name: 'B', metrics: { spend: 10, leads: 2, clicks: 5, interactions: null } },
    { id: 'c-2', name: 'A', metrics: { spend: 99.5, leads: null, clicks: 7, interactions: 3 } } ] },
  { account: { id: 'acc-2', name: 'Other', currency: 'USD' }, incomplete: false, warnings: ['w1'], campaigns: [] } ] };
const overview = m.mapSnapchatWindsorOverview(payload, { preset: 'last_30d', since: '2026-11-10', until: '2026-12-09' });
assert.equal(overview.source, 'windsor');
assert.equal(overview.selectedAccountId, 'acc-1');
assert.equal(overview.currency, 'SAR');
assert.deepEqual(overview.campaigns.map((c) => c.id), ['c-2', 'c-1']);
assert.equal(overview.campaigns[0].leads, null);
assert.equal(overview.campaigns[1].interactions, null);
assert.equal(overview.campaigns[0].impressions, null);
assert.equal(overview.campaigns[0].status, '');
assert.deepEqual(overview.warnings, ['w1']);
assert.equal(m.mapSnapchatWindsorOverview(payload, { preset: 'x', since: '', until: '' }, 'acc-2').currency, 'USD');
assert.equal(m.mapSnapchatWindsorOverview({ status: 'unavailable', note: 'اضبط المفتاح', reports: [], errors: [] }, { preset: 'x', since: '', until: '' }).campaigns.length, 0);

// Drill-down: same model as TikTok/Meta, never fabricated results or cost-per-result.
const details = m.mapSnapchatWindsorDetails({
  ads: [{ adId: 'a1', name: 'Ad', groupId: 'g1', groupName: 'Squad', status: '', creativeId: '', kind: 'unknown', thumbnailUrl: '', mediaUrls: [], videoUrl: '',
    spend: 12.5, clicks: 4, leads: null, interactions: null, impressions: 100, videoViews: null }],
  adGroups: [{ groupId: 'g1', groupName: 'Squad', status: '', adCount: 1 }], sourceCurrency: 'SAR', warnings: ['x'], incomplete: false,
}, { accountId: 'acc-1', campaignId: 'c-1', period: { preset: 'last_30d', since: '2026-11-10', until: '2026-12-09' } });
assert.equal(details.platform, 'snapchat');
assert.equal(details.currency, 'SAR');
assert.equal(details.ads[0].results, null);
assert.equal(details.ads[0].costPerResult, null);
assert.equal(details.ads[0].leads, null);
assert.equal(details.groups[0].adCount, 1);
assert.deepEqual(details.warnings, ['x']);

// Wiring: read-only, existing Windsor adapter untouched, direct Snapchat path unchanged.
const server = fs.readFileSync('server/_direct-snapchat-windsor.ts', 'utf8');
assert.ok(!/method:\s*["'](POST|PUT|PATCH|DELETE)/i.test(server));
assert.ok(!server.includes('snapAccess') && !server.includes('_direct-snapchat.js'));
const handler = fs.readFileSync('server/marketing/direct-publish.ts', 'utf8');
assert.ok(handler.includes('clean(body.source) === "windsor"') && handler.includes('snapchatAdsOverview(sql, clean(body.adAccountId))'));
const page = fs.readFileSync('src/marketing/pages/DirectPublishPage.tsx', 'utf8');
assert.ok(page.includes('مباشر من Snapchat') && page.includes('عبر Windsor.ai') && page.includes('source="windsor"'));
console.log('direct snapchat windsor checks OK');
