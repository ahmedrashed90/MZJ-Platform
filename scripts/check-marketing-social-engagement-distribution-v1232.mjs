import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const checks = [];
const check = (name, value) => checks.push({ name, ok: Boolean(value) });

const engagement = read('server/_marketing-engagement.ts');
const crmUtils = read('server/_crm-utils.ts');
const lifecycle = read('server/_crm-lifecycle.ts');
const page = read('src/marketing/pages/EngagementPage.tsx');

check('social post source aliases resolve to canonical distribution sources',
  crmUtils.includes('if (source === "facebook_post") return "facebook"')
  && crmUtils.includes('if (source === "instagram_post") return "instagram"'));
check('assignment rules match either stored source or canonical routing source',
  crmUtils.includes('${source}=any(r.source_codes) or ${routingSource}=any(r.source_codes)'));
check('central routing rotates eligible branches before applying each branch rule order',
  crmUtils.includes('const branchPoolKey = `routing:branches:${departmentCode}`')
  && crmUtils.includes('const branchCandidates = eligibleCandidateRows.filter')
  && crmUtils.includes('const activeRules = eligibleRules.filter')
  && crmUtils.includes('Number(rule.sort_order || 0) === Number(firstRule.sort_order || 0)')
  && crmUtils.includes('m.rule_id=any(${ruleIds}::uuid[])'));
check('selected branch comes from eligible configured CRM branch, not marketing hardcoding',
  crmUtils.includes('const selectedBranch = routingBranch || clean(selected.rule_branch_code) || clean(selected.primary_branch_code)')
  && !engagement.includes('requestedBranchCode: "hall"')
  && !engagement.includes('requestedBranchCode: "multaqa"')
  && !engagement.includes('requestedBranchCode: "qadisiyah"'));
check('social engagement CRM uses the existing central lifecycle distribution engine',
  engagement.includes('createCrmLeadFromSocialEngagement')
  && engagement.includes('classifyConversationService({')
  && engagement.includes('serviceKey: "cash"')
  && engagement.includes('assignPrimary: true'));
check('central lifecycle writes selected rep and branch to lead request and conversation',
  lifecycle.includes('assigned_to=${assignment.assignedTo}::uuid')
  && lifecycle.includes('branch_code=${branchCode}')
  && lifecycle.includes('responsible_name_snapshot=${assignment.assignedName||null}'));
check('Facebook reactions are recorded as engagement only and never create CRM customers',
  engagement.includes('item.platform === "facebook" && item.metric === "reaction"')
  && engagement.includes('stored = await recordReactionOnly(sql, post, commentInputFromWebhook(item))')
  && !engagement.slice(engagement.indexOf('async function recordReactionOnly'), engagement.indexOf('async function upsertCommentAndCrm')).includes('createCrmLeadFromSocialEngagement'));
check('Facebook reaction removal only retires the engagement event and keeps CRM history',
  engagement.includes('markSocialEngagementRemoved(sql, post, "like", item.eventId)'));
check('Facebook and Instagram comments use the same routed CRM entry point',
  engagement.includes('upsertCommentAndCrm')
  && engagement.includes('{ ...item, engagementType: "comment" }'));
check('existing unassigned social leads are rechecked through central assignment rules',
  engagement.includes('ensureExistingSocialLeadAssignment')
  && engagement.includes('if (!row || row.assigned_to || !row.conversation_id) return;'));
check('Instagram likes are not fabricated as identifiable customers when Meta only supplies aggregate counts',
  !engagement.includes('object === "instagram" && field === "likes"')
  && page.includes('إعجابات Instagram تبقى رقمًا مجمعًا'));
check('engagement UI shows assigned branch and sales rep from CRM',
  page.includes('{item.branch_code || "جارٍ التوزيع"} — {item.assigned_name || "غير موزع"}'));

const failed = checks.filter((item) => !item.ok);
for (const item of checks) console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}`);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
if (failed.length) process.exit(1);
