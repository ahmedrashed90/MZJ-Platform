'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createLoader}=require('./marketing-workflow-test-support.cjs');
const root=path.resolve(__dirname,'..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const load=createLoader(root,{});
const {campaignQualityGrade,publisherCriteria,publisherRatingResult,isPublisherScore,gradeForScore}=load('shared/marketing-publisher-rating.ts');
// Campaign quality bands and scores.
for(const [v,label,score] of [[0,'سيئ',0],[4.9,'سيئ',0],[5,'ضعيف',1],[9.9,'ضعيف',1],[10,'متوسط',2],[19.9,'متوسط',2],[20,'جيد',3],[55,'جيد',3]]){const g=campaignQualityGrade(v);assert.equal(g.label,label);assert.equal(g.score,score);}
assert.equal(campaignQualityGrade(null),null);
// Criteria: campaign = 5, agenda = first 3 (no link / campaign quality).
assert.deepEqual(publisherCriteria('campaign').map(c=>c.key),['on_time','no_delay','edits','link_quality','campaign_quality']);
assert.deepEqual(publisherCriteria('agenda').map(c=>c.key),['on_time','no_delay','edits']);
assert.equal(isPublisherScore(0),true);assert.equal(isPublisherScore(3),true);assert.equal(isPublisherScore(4),false);assert.equal(isPublisherScore(1.5),false);assert.equal(isPublisherScore('2'),false);
// Result: null until every criterion is chosen; equal weights.
assert.equal(publisherRatingResult('campaign',{on_time:3,no_delay:3,edits:3,link_quality:3}).percentage,null);
assert.equal(publisherRatingResult('campaign',{on_time:3,no_delay:3,edits:3,link_quality:3,campaign_quality:3}).percentage,100);
assert.equal(publisherRatingResult('campaign',{on_time:0,no_delay:0,edits:0,link_quality:0,campaign_quality:0}).percentage,0);
assert.equal(publisherRatingResult('agenda',{on_time:3,no_delay:3,edits:0}).percentage,66.67);
assert.equal(publisherRatingResult('agenda',{on_time:0,no_delay:null,edits:2}).complete,false);
assert.equal(gradeForScore(2.4).label,'متوسط');
// Reports block shows grade + score with the new note.
const rc=read('src/marketing/reports/ReportContent.tsx');
assert(/campaignQualityGrade\(quality\)/.test(rc)&&/الدرجة: \$\{grade\.score\}/.test(rc)&&/التقييم: \$\{grade\.label\}/.test(rc),'report grade + score');
assert(/سيئ: 0% إلى 4%.*ضعيف: 5% إلى 9%.*متوسط: 10% إلى 19%.*جيد: 20% فأكثر/.test(rc)&&!/30% فأكثر/.test(rc),'report note updated');
// Photography on-time/late counts only after approval.
const wf=read('server/marketing/workflow.ts');
for(const name of ['capture_on_time_count','capture_late_count']){
  const m=new RegExp(`count\\(i\\.id\\) filter\\(where i\\.delivery_mode='drive_link'[^]*?as ${name}`).exec(wf);
  assert(m&&/i\.status='approved' and i\.approved_at is not null/.test(m[0]),name+' requires approval');
}
assert(/case when i\.delivery_mode='drive_link' and i\.status='approved' and i\.approved_at is not null and i\.capture_submitted_at is not null then/.test(wf),'item delivery_status requires approval');
// Server: reviewer-only, approved plans only, allowed keys, upsert.
assert(/savePlanPublisherRating[^]*canReviewPlan\(sql, user\)/.test(wf)&&/\['publishing', 'published'\]\.includes\(plan\.review_status\)/.test(wf));
assert(/work_save_plan_publisher_rating'\) result = await savePlanPublisherRating/.test(wf));
assert(/publisherRating/.test(wf)&&/plan_publisher_ratings/.test(wf));
assert(/create table if not exists marketing\.plan_publisher_ratings/.test(read('database/migrations/20261220_plan_publisher_ratings.sql')));
// UI: rendered in plan detail for approved plans, 0–3 choices.
const pd=read('src/marketing/workflow/PlanDetail.tsx');
assert(/\['publishing', 'published'\]\.includes\(plan!\.review_status\) && <PublisherRating/.test(pd));
const pr=read('src/marketing/workflow/PublisherRating.tsx');
assert(/save_plan_publisher_rating/.test(pr)&&/GRADES\.map/.test(pr));
// Automatic post links: exact line→schedule→published post mapping, never overwrite a manual link/date, cron wiring.
const auto=read('server/marketing/auto-post-links.ts');
assert(/work_publish_targets target[^]*publish_schedule s on s\.id=target\.schedule_id and s\.status='published'/.test(auto)&&/published_posts pp on pp\.schedule_id=s\.id/.test(auto),'exact schedule mapping');
assert(/coalesce\(l\.manual_post_url,''\)='' and l\.manual_published_on is null/.test(auto)&&/review_status in \('publishing','published'\)/.test(auto),'never overwrites, approved plans only');
assert(/at time zone 'Asia\/Riyadh'\)::date as published_on/.test(auto)&&/\^https\?:\/\//.test(auto)&&/work_save_plan_post_url/.test(auto),'saudi day, http(s) only, audited like manual save');
assert(!/\.caption|hashtags/.test(auto),'no caption guessing');
assert(/autoSavePublishedPostLinks\(getSql\(\)\)/.test(read('server/internal/meta-engagement-sync.ts')),'cron runs it');
console.log('publisher rating / campaign quality grade / photography on approval checks pass');
