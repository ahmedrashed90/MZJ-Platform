/** Photographer requirement follows the normal review flow; ratings use the requested date; «استكمال» counts only due posts. */
const fs = require('fs'), assert = require('assert');
const r = f => fs.readFileSync(f, 'utf8');
const wf = r('server/marketing/workflow.ts'), sh = r('shared/marketing-workflow.ts'), ev = r('server/marketing/evaluations.ts');
const td = r('src/marketing/workflow/TaskDetail.tsx'), rp = r('src/marketing/pages/MarketingRatingsPage.tsx');
const pp = r('src/marketing/pages/ProductsPage.tsx'), db = r('src/marketing/pages/MarketingDashboardPage.tsx');
// readiness: link = 50, approval = 100
assert(/drive_link'\) return item\.status === 'approved' \|\| item\.status === 'rejected' \? 100 : item\.capture_url \? 50 : 0/.test(sh), 'capture link is 50% until approved');
assert(/const total = items\.length;/.test(sh), 'capture requirements are counted like the others');
// review + resubmission
assert(/if \(locked\.delivery_mode === 'drive_link'\) \{[\s\S]*?captureLink: true/.test(wf), 'review works on capture items');
assert(!/التصوير يُسلّم برابط ولا يخضع لمراجعة الملفات النهائية/.test(wf), 'capture items are no longer excluded from review');
assert(/resubmission=item\.status==='editing'&&Boolean\(item\.capture_url\)/.test(wf) && /capture_submitted_at=coalesce\(capture_submitted_at,now\(\)\)/.test(wf), 'new link after an accepted revision keeps the first delivery time');
// products page only
assert(/capture_product:isCaptureProduct\(row\)/.test(wf), 'capture product flagged');
assert(/!product\.capture_product/.test(r('src/marketing/workflow/CreatePage.tsx')) && /!product\.capture_product/.test(r('src/marketing/workflow/PlanDetail.tsx')), 'not offered when creating an agenda/campaign');
assert(/capture_product\s*\?/.test(pp), 'products page shows the Drive link');
assert((r('server/campaign-ad-links.ts').match(/delivery_mode='files'/g) || []).length === 2, 'ad links never use capture items');
// UI
assert(!/التصوير في الموعد<\/span> : <Status/.test(td) && /<Status value=\{item\.status\}\/>/.test(td), 'standard status instead of capture timing');
assert(/mkw-capture-link-inline/.test(td) && /decide\('approve'\)/.test(td) && /decide\('revise'\)/.test(td), 'link visible + review controls');
// ratings
assert(/delivery_mode !== 'drive_link'\) \{/.test(ev), 'rating allowed for approved capture items');
assert(/r\.requested_on >= \$\{from\}::date/.test(ev) && /r\.requested_on <= \$\{to\}::date/.test(ev), 'ratings period uses the requested date');
assert(/periodDay\(row\)\.slice\(0,7\)/.test(rp), 'ratings page groups by requested date');
// استكمال
assert(/const isPendingDue = /.test(db) && /group\.filter\(isPendingDue\)\.length/.test(db) && /\.filter\(isPendingDue\)/.test(db), 'استكمال count and list use due posts only');
assert(!/catalogHasAds \|\| String/.test(db), 'old catalogHasAds shortcut removed from the count');
const sd = r('server/marketing/strategy-drafts.ts');
const sp = sd.slice(sd.indexOf('export async function strategyProducts('), sd.indexOf('export async function strategyProducts(') + 1500);
assert(!/delivery_mode='files'/.test(sp), 'Products page (strategy tab) lists photographer requirements');
const pl = sd.slice(sd.indexOf('export async function strategyPlanProducts('));
assert(/delivery_mode='files'/.test(pl), 'agenda/campaign composer still lists editor requirements only');
assert(/i\.formats,i\.delivery_mode,i\.capture_url,/.test(wf), 'delivery calendar reads capture items readiness');
const shared = r('shared/marketing-workflow.ts');
assert(/isDuplicateTikTokVideoStory/.test(shared) && /tik\|/.test(shared), 'TikTok video story rule exists');
assert(/known\.platformCode\)\) throw/.test(sd) && /type\.platformCode\)\)/.test(sd), 'draft save + state apply the TikTok rule');
assert(/type\.platform_code\)\)/.test(r('src/marketing/workflow/planComposer.ts')), 'composer hides TikTok video story');
const cal = r('src/marketing/pages/ReceiptCalendarPage.tsx');
assert(/is-all-done/.test(cal) && /is-open-work/.test(cal) && /\['approved', 'rejected'\]\.includes\(row\.status\)/.test(cal), 'calendar days are green when finished, red when open');
assert(/\.mkw-calendar-day\.is-all-done/.test(r('src/marketing/workflow/workflow.css')) && /\.mkw-calendar-day\.is-open-work/.test(r('src/marketing/workflow/workflow.css')), 'calendar colors exist');
assert(/is-finished' : 'is-unfinished'/.test(cal) && /\.mkw-task-card\.is-finished/.test(r('src/marketing/workflow/workflow.css')), 'requirement cards carry a light green/red edge');
assert(/is-full':'is-low'/.test(rp) && /\.mkw-ratings-ranking \.mkw-rating-detail-row article\{display:grid/.test(r('src/marketing/workflow/workflow.css')), 'ranking requirement cards are tidy');
const prp = r('src/marketing/workflow/PlanReport.tsx');
assert(/<LifecycleTimeline entries=\{query\.data\?\.timeline \|\| \[\]\} title="سجل المراجعات والملاحظات"/.test(prp) && !/سجل المراجعات والملاحظات السابقة/.test(prp), 'report shows the full lifecycle log');
console.log('capture review / ratings date / استكمال checks passed');
