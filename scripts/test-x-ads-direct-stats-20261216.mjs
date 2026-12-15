// Behaviour test for the X Ads direct module: stats windows, metric summing and MCP framing.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const esbuild = require(require.resolve('esbuild', { paths: [require.resolve('vite')] }));
const out = '_x-ads-stats-test.bundle.mjs';
await esbuild.build({ entryPoints: ['server/_direct-x-ads.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, packages: 'external', logLevel: 'error' });
try {
  const m = await import(`../${out}`);
  // windows: Riyadh midnight = 21:00Z the day before, <=7 days, end exclusive and never in the future
  const now = new Date('2026-12-16T12:34:00Z');
  const w = m.statsWindows('2026-12-01', '2026-12-16', now);
  assert.equal(w[0].start, '2026-11-30T21:00:00Z');
  assert(w.every(x => (Date.parse(x.end) - Date.parse(x.start)) <= 7 * 86400000 && x.start < x.end), 'windows are <=7 days and ordered');
  assert.equal(w.at(-1).end, '2026-12-16T12:00:00Z', 'last window stops at the current whole hour');
  for (let i = 1; i < w.length; i++) assert.equal(w[i].start, w[i - 1].end, 'windows are contiguous');
  assert.equal(m.statsWindows('2026-12-20', '2026-12-21', now).length, 0, 'a future period has no windows');
  // metrics: arrays summed, null ignored, several buckets/windows accumulated
  const totals = new Map();
  m.addStatsPayload(totals, { data: [{ id: 'c1', id_data: [{ segment: null, metrics: { impressions: [100, 20], clicks: [5], url_clicks: [3], engagements: [7, null], billed_charge_local_micro: [2340000] } }] }] });
  m.addStatsPayload(totals, { data: [{ id: 'c1', id_data: [{ metrics: { impressions: [1], billed_charge_local_micro: null } }] }, { id: 'c2', id_data: [{ metrics: {} }] }] });
  assert.deepEqual(totals.get('c1'), { impressions: 121, clicks: 5, linkClicks: 3, engagements: 7, spendMicro: 2340000 });
  assert.deepEqual(totals.get('c2'), { impressions: 0, clicks: 0, linkClicks: 0, engagements: 0, spendMicro: 0 });
  assert.equal(m.sumMetric('x'), 0);
  // MCP framing
  const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":4,"result":{"ok":1}}\n\n';
  assert.equal(m.parseMcpBody(sse, 'text/event-stream', 4).result.ok, 1);
  assert.equal(m.firstAccountId({ data: [{ id: '18ce55h9pw0', name: 'MZJ', timezone: 'Asia/Riyadh' }] }), '18ce55h9pw0');
  // promoted post names: visible tweet text from oEmbed html (tags, entities and breaks removed, shortened)
  assert.equal(m.oembedText('<blockquote class="twitter-tweet"><p lang="ar" dir="rtl">تبي تعرف كم بيكون قسط سيارتك؟ 🚘<br><br>احسبها &amp; تواصل <a href="https://t.co/x">mzjcars.com</a></p>&mdash; MZJ</blockquote>', 200), 'تبي تعرف كم بيكون قسط سيارتك؟ 🚘 احسبها & تواصل mzjcars.com');
  assert.equal(m.oembedText('<p>' + 'ا'.repeat(100) + '</p>', 10), 'ا'.repeat(10) + '…');
  assert.equal(m.oembedText('no paragraph'), '');
  console.log('x ads direct stats ok');
} finally { fs.rmSync(out, { force: true }); }
