const fs = require('fs'), assert = require('assert');
const read = p => fs.readFileSync(p, 'utf8');
const ads = read('server/_direct-windsor-ads.ts'), flow = read('server/marketing/workflow.ts'), ui = read('src/marketing/workflow/StrategyDrafts.tsx');

// The refresh reports a real outcome per platform instead of swallowing the reason.
assert(/export type WindsorCatalogOutcome/.test(ads), 'outcome type');
assert(/ensureWindsorAdsCatalog\(sql: Sql, only\?: unknown, force = false\): Promise<WindsorCatalogOutcome\[\]>/.test(ads), 'returns outcomes and can be forced');
assert(/status: 'failed'/.test(ads) && /status: 'skipped'/.test(ads) && /لم يرجع Windsor أي حملة في الفترة/.test(ads), 'failed / skipped / empty are named');
assert(/!force && state\.age !== null/.test(ads), 'manual refresh skips the two-hour freshness wait');
assert(/syncWindsorAdsCatalog\(sql, platform, force\)/.test(ads), 'force reaches the Windsor read');

// The catalog lists what Direct Publish shows, with no reporting-date floor.
assert(!/REPORT_CAMPAIGN_START/.test(ads), 'no fixed start date on the catalog read');
assert(/\['last_7d', 'last_30d', 'maximum'\]\.map\(datePreset => windsorDirectPeriod\(\{ datePreset \}\)\)/.test(ads), 'Direct Publish window, the widest one, and the last 7 days for newly launched campaigns');
// The server action refreshes both platforms when none is named and returns the outcomes.
assert(/if \(platform && platform!=='x' && platform!=='linkedin'\)/.test(flow), 'platform is optional');
assert(/ensureWindsorAdsCatalog\(sql,platform,body\.force===true\)/.test(flow) && /result=\{ok:true,outcomes\}/.test(flow), 'action returns outcomes');

// The dialog refreshes X / LinkedIn for multi-platform campaigns too and shows the reason.
assert(/platformCodes\.some\(code=>code==='x'\|\|code==='linkedin'\)\s*\?refreshAdsCatalog\(singlePlatform,false\)/.test(ui), 'multi-platform campaigns refresh X / LinkedIn');
assert(/async function refreshAdsCatalog\(platform:string,force:boolean\)/.test(ui) && /o\.status==='failed'\|\|o\.status==='skipped'/.test(ui), 'reason is surfaced');
assert(/refreshAdsCatalog\('',true\)/.test(ui), 'the re-read button also refreshes X / LinkedIn');
assert(/setDiscoveryNote\(note\)/.test(ui), 'note is shown');

// Photographer requirements follow the other executors: accept / decline the revision (with a reason), then resubmit.
const detail = read('src/marketing/workflow/TaskDetail.tsx');
assert(/const canRespondRevision = own && item\.status === 'revision' && hasUnansweredRevision;/.test(detail), 'photographer can respond to a revision');
assert(/workPost\(accept \? 'accept_revision' : 'decline_revision'/.test(detail) && /reason: declineReason\.trim\(\)/.test(detail), 'accept / decline with a reason');
assert(/const canResubmit = own && item\.status === 'editing' && Boolean\(savedUrl\);/.test(detail), 'a corrected link only after accepting');
assert(/المنفذ قبل التعديل/.test(detail.slice(detail.indexOf('function CaptureItemEditor'), detail.indexOf('function ItemEditor'))), 'the response shows on each note');
assert(/const resubmission=item\.status==='editing'&&Boolean\(item\.capture_url\)/.test(flow), 'server resubmits only from editing');
console.log('linkedin catalog refresh: ok');
