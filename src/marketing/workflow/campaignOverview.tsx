import type { WorkPlanLine } from '../../../shared/marketing-workflow';
import { showDate } from './api';
import { CampaignGoalsTable } from './CampaignGoals';
import type { CampaignPlatformGoals } from '../../../shared/marketing-campaign-goals';

export type CampaignPeriod = { funding_from?: string | null; funding_to?: string | null };
export type CampaignRequired = { id: string; name: string; idea: string };

/** Collapse display duplicates across scheduled post rows and repeated
 * content requirements. The underlying plan rows, post counts, budgets and
 * individual product IDs remain unchanged. */
export function campaignSummaryNameKey(value: string): string {
  return value.normalize('NFKC').replace(/[–—−]/g, '-').replace(/\s+/g, ' ').trim().toLocaleLowerCase('ar');
}

/** Keep each content requirement and distinct idea only once even when
 * the same creative is scheduled across several platforms/post formats,
 * or multiple requirements share the same displayed name. */
export function campaignContentSummary(lines: WorkPlanLine[]) {
  const products = new Map<string, CampaignRequired>();
  const ideas = new Map<string, string>();
  const budgets = new Map<string, { platform: string; budget: number; count: number }>();
  for (const line of lines) {
    const productId = String(line.product_id || line.id);
    const name = (line.idea_name || '').trim() || 'مطلوب بدون اسم';
    const idea = (line.product_idea || '').trim();
    const nameKey = campaignSummaryNameKey(name);
    if (!products.has(nameKey)) products.set(nameKey, { id: productId, name, idea });
    // Keep every distinct deliverable idea exactly once, even when several
    // products share the same visible requirement name.
    const ideaKey = campaignSummaryNameKey(idea);
    if (ideaKey && !ideas.has(ideaKey)) ideas.set(ideaKey, idea);
    const platform = (line.platform_name || 'منصة غير محددة').trim();
    const platformKey = (line.platform_code || platform).trim().toLocaleLowerCase();
    const previous = budgets.get(platformKey) || { platform, budget: 0, count: 0 };
    previous.budget += Number(line.budget_amount || 0);
    previous.count += 1;
    budgets.set(platformKey, previous);
  }
  return {
    products: [...products.values()], ideas: [...ideas.values()],
    platforms: [...budgets.values()].sort((a, b) => a.platform.localeCompare(b.platform, 'ar')),
    total: [...budgets.values()].reduce((total, row) => total + row.budget, 0),
  };
}

/** The agenda's on-screen report and its printable PDF share the same source
 * for platform counts (including zero-post platforms), unique requirements,
 * and unique creative ideas. Publication records remain untouched. */
export function agendaPublicationSummary(
  lines: WorkPlanLine[],
  configuredPlatforms: ReadonlyArray<{ name: string; code?: string }> = [],
) {
  const summary = campaignContentSummary(lines);
  const counts = new Map(summary.platforms.map(item => [campaignSummaryNameKey(item.platform), item.count]));
  const catalog = new Map<string, string>();
  for (const platform of configuredPlatforms) {
    const name = String(platform.name || '').trim();
    if (name) catalog.set(campaignSummaryNameKey(name), name);
  }
  // Historical posts still count even if their platform was later deactivated.
  for (const { platform } of summary.platforms) catalog.set(campaignSummaryNameKey(platform), platform);

  const requirements = new Map<string, string>();
  for (const line of lines) {
    const medium = line.media_kind === 'video' ? 'فيديو' : line.media_kind === 'image' ? 'صورة' : 'صورة وفيديو';
    const title = `${medium} — ${String(line.idea_name || 'مطلوب بدون اسم').trim()}`;
    const key = campaignSummaryNameKey(title);
    if (!requirements.has(key)) requirements.set(key, title);
  }

  return {
    platforms: [...catalog.values()].sort((a, b) => a.localeCompare(b, 'ar'))
      .map(name => ({ name, count: counts.get(campaignSummaryNameKey(name)) || 0 })),
    requirements: [...requirements.values()],
    ideas: summary.ideas,
  };
}

/** Group posts by platform for the read-only campaign report, retaining
 * chronological order within each platform. Preparation uses date-first order. */
export function campaignLinesByPlatform<T extends WorkPlanLine>(lines: T[]): T[] {
  return [...lines].sort((a, b) =>
    String(a.platform_name || '').localeCompare(String(b.platform_name || ''), 'ar') ||
    String(a.scheduled_on || '').localeCompare(String(b.scheduled_on || '')) ||
    String(a.post_type_name || '').localeCompare(String(b.post_type_name || ''), 'ar') ||
    String(a.id).localeCompare(String(b.id)));
}

/** Preparation stays date-first; unscheduled legacy rows come last. Keep
 * this order independent from the read-only reports' platform grouping. */
export function preparationLinesByDate<T extends WorkPlanLine>(lines: T[]): T[] {
  return [...lines].sort((a, b) =>
    (String(a.scheduled_on || '').slice(0, 10) || '9999-12-31')
      .localeCompare(String(b.scheduled_on || '').slice(0, 10) || '9999-12-31') ||
    String(a.platform_name || '').localeCompare(String(b.platform_name || ''), 'ar') ||
    String(a.post_type_name || '').localeCompare(String(b.post_type_name || ''), 'ar') ||
    String(a.id).localeCompare(String(b.id)));
}

/** The dashboard preparation chooser groups missing links first, independently
 * of the content checklist, scheduled publication, campaign linkage and PDF order. */
export function hasPreparationPostLink(line: Pick<WorkPlanLine, 'effective_post_url' | 'manual_post_url'>): boolean {
  return Boolean(String(line.effective_post_url || '').trim() || String(line.manual_post_url || '').trim());
}
export function preparationLinesByMissingLink<T extends WorkPlanLine>(lines: T[]): T[] {
  return preparationLinesByDate(lines).sort((a, b) => Number(hasPreparationPostLink(a)) - Number(hasPreparationPostLink(b)));
}

/** Preserve the review position when the edited post moves to the completed
 * group. Prefer the same date and group, then the next remaining row. */
export function preparationReturnAnchor<T extends WorkPlanLine>(lines: T[], original: { id: string; day: string; linked: boolean; nearbyIds: string[] }, isLinked: (line:T)=>boolean = hasPreparationPostLink): string {
  const day = (line: WorkPlanLine) => String(line.scheduled_on || '').slice(0, 10);
  const inGroup = lines.filter(line => isLinked(line) === original.linked);
  const current = inGroup.find(line => line.id === original.id);
  if (current && day(current) === original.day) return current.id;
  const near = new Map(inGroup.map(line => [line.id, line]));
  const sameDay = original.nearbyIds.map(id => near.get(id)).find(line => line && day(line) === original.day)
    || inGroup.find(line => day(line) === original.day);
  if (sameDay) return sameDay.id;
  const neighbor = original.nearbyIds.find(id => near.has(id));
  return neighbor || inGroup.find(line => day(line) >= original.day)?.id || inGroup.at(-1)?.id
    || lines.find(line => line.id === original.id)?.id || lines[0]?.id || '';
}

/** Display an agenda report like the campaign report: one continuous section
 * per platform, then date and post type inside that section. Reuse the stable
 * preparation order for chronological ties and to put undated rows last; this
 * never mutates the saved plan or changes the date-first preparation screen. */
export function agendaReportLinesByPlatform<T extends WorkPlanLine>(lines: T[]): T[] {
  return preparationLinesByDate(lines).sort((a, b) =>
    String(a.platform_name || '').localeCompare(String(b.platform_name || ''), 'ar'));
}

export function moneySAR(value: number): string {
  return `${value.toLocaleString('ar-SA-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ر.س`;
}

export function CampaignOverview({ lines, fundingFrom, fundingTo, durationDays, platformGoals }: {
  lines: WorkPlanLine[]; fundingFrom?: string | null; fundingTo?: string | null; platformGoals?: CampaignPlatformGoals[] | null;
  /** Shown only in the read-only campaign report; approval/edit screens stay unchanged. */
  durationDays?: number | null;
}) {
  const summary = campaignContentSummary(lines);
  const firstDay = fundingFrom || lines.map(line => String(line.scheduled_on || '').slice(0, 10)).filter(Boolean).sort()[0];
  return <section className="mkw-campaign-overview" aria-label="ملخص فترة التمويل والميزانية والمطلوبات">
    <div className="mkw-campaign-overview-stats">
      <div><small>تاريخ التمويل من</small><strong>{firstDay ? showDate(firstDay) : 'غير محدد'}</strong></div>
      <div><small>تاريخ التمويل إلى</small><strong>{fundingTo ? showDate(fundingTo) : 'غير محدد — حملة سابقة'}</strong></div>
      {durationDays !== undefined && <div><small>المدة</small><strong>{durationDays == null ? 'غير محددة' : `${durationDays} يوم`}</strong></div>}
      <div><small>إجمالي ميزانية الحملة</small><strong>{moneySAR(summary.total)}</strong></div>
    </div>
    <div className="mkw-campaign-overview-section"><h3>ميزانية كل منصة</h3>
      <div className="mkw-campaign-platform-totals">{summary.platforms.map(platform =>
        <div key={platform.platform}><span>{platform.platform} <small>({platform.count} منشور)</small></span><strong>{moneySAR(platform.budget)}</strong></div>)}</div>
    </div>
    <CampaignGoalsTable lines={lines} saved={platformGoals}/>
    <div className="mkw-campaign-unique-grid">
      <div><h3>المطلوبات ({summary.products.length})</h3><div className="mkw-campaign-unique-list">{summary.products.map(product => <div key={product.id}>{product.name}</div>)}</div></div>
      <div><h3>الأفكار المختلفة ({summary.ideas.length})</h3><div className="mkw-campaign-unique-list">{summary.ideas.length ? summary.ideas.map(idea => <div key={idea}>{idea}</div>) : <div>لم تُسجل فكرة</div>}</div></div>
    </div>
  </section>;
}
