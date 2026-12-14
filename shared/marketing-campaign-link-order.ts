import type { WorkPlanLine } from './marketing-workflow.js';

export function hasCompleteCampaignLink(line: Pick<WorkPlanLine,'strategy_campaign_link'>): boolean {
  const link = line.strategy_campaign_link;
  return Boolean(link?.platform && link.accountId && link.campaignId && link.adGroupId && link.adId);
}
export function campaignPreparationPlatform(line: Pick<WorkPlanLine,'platform_code'|'platform_name'>): string {
  return String(line.platform_code || line.platform_name || '').trim().toLowerCase();
}
const date = (line: WorkPlanLine) => String(line.scheduled_on || line.strategy_funding_on || '').slice(0,10) || '9999-12-31';
/** Missing identities first, including partial legacy links. Group by platform
 * within each section; pending platforms lead, then chronological posts. */
export function campaignPreparationLines<T extends WorkPlanLine>(lines: readonly T[], linked: (line:T)=>boolean = hasCompleteCampaignLink): T[] {
  const firstPending = new Map<string,string>();
  for (const line of lines) if (!linked(line)) {
    const key = campaignPreparationPlatform(line), day = date(line);
    if (!firstPending.has(key) || day < firstPending.get(key)!) firstPending.set(key,day);
  }
  const platformOrder = (a:T,b:T) => {
    const ak=campaignPreparationPlatform(a),bk=campaignPreparationPlatform(b);
    return Number(!firstPending.has(ak))-Number(!firstPending.has(bk)) ||
      (firstPending.get(ak)||'9999-12-31').localeCompare(firstPending.get(bk)||'9999-12-31') ||
      ak.localeCompare(bk,'ar');
  };
  return [...lines].sort((a,b)=>Number(linked(a))-Number(linked(b)) || platformOrder(a,b) || date(a).localeCompare(date(b)) || a.id.localeCompare(b.id));
}
