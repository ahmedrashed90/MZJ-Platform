/** Pure logic of the strategy idea bank, mirrored from the strategy system (site/planner.js) so both screens agree. */
export type IdeaRow = {
  code: string; title: string; kind?: string; marketingCategory?: string; source?: string; reviewStatus?: string;
  imageCount?: number; message?: string; audienceAndGoal?: string; hook?: string; platforms?: string[]; executor?: string;
  marketingTaskId?: string; marketingTaskNo?: string; marketingExecutorName?: string; dueDate?: string; previousTasksCount?: number;
  retiredFromIdeaBank?: boolean; requiresVerification?: boolean; sourceStatus?: string; creativeApprovedAt?: string | null;
};
export type ReviewStatus = "بانتظار المراجعة" | "معتمد" | "مرفوض";
export const REVIEW_STATUSES: ReviewStatus[] = ["بانتظار المراجعة", "معتمد", "مرفوض"];
export const CAMPAIGN_CATEGORIES = ["تعريفي - بالبراند", "تعريفي - بالويب سايت", "تعريفي - مواصفات السيارات", "بيعي - قسط", "بيعي - كاش"];

export function reviewStatusOf(idea: IdeaRow): ReviewStatus {
  const raw = idea.reviewStatus === "مطلوب تعديل" ? "بانتظار المراجعة" : idea.reviewStatus;
  if (raw && (REVIEW_STATUSES as string[]).includes(raw)) return raw as ReviewStatus;
  return idea.creativeApprovedAt ? "معتمد" : "بانتظار المراجعة";
}
export const isApproved = (idea: IdeaRow) => reviewStatusOf(idea) === "معتمد";
export const wasUsed = (idea: IdeaRow) => Boolean(idea.marketingTaskId) || Number(idea.previousTasksCount || 0) > 0;
export const isLinked = (idea: IdeaRow) => Boolean(idea.marketingTaskId);
export const mediaType = (idea: IdeaRow) => (idea.kind === "video" ? "video" : "image");
export const executorOf = (idea: IdeaRow) => idea.marketingExecutorName || idea.executor || "غير محدد";
export const isEligibleForAssignment = (idea: IdeaRow) =>
  !idea.retiredFromIdeaBank && !idea.requiresVerification && idea.sourceStatus !== "موقوف" && CAMPAIGN_CATEGORIES.includes(String(idea.marketingCategory || ""));

export type SourceTab = "all" | "used" | "claude" | "manual";
export type IdeaFilters = { sourceTab: SourceTab; kind: "all" | "video" | "image"; review: "all" | ReviewStatus; category: string; search: string };
export const DEFAULT_FILTERS: IdeaFilters = { sourceTab: "all", kind: "all", review: "all", category: "all", search: "" };

/** Same rules as ideasPage(): rejected ideas live in the archive, the source tab decides used / claude / manual. */
export function visibleIdeas(all: IdeaRow[]) { return all.filter((idea) => !idea.retiredFromIdeaBank && reviewStatusOf(idea) !== "مرفوض"); }
export function sourceTabIdeas(raw: IdeaRow[], tab: SourceTab) {
  if (tab === "used") return raw.filter(wasUsed);
  if (tab === "claude") return raw.filter((idea) => idea.source === "claude" && !wasUsed(idea));
  if (tab === "manual") return raw.filter((idea) => idea.source !== "claude" && !wasUsed(idea));
  return raw.filter((idea) => !wasUsed(idea));
}
export function sourceCounts(raw: IdeaRow[]) {
  const used = raw.filter(wasUsed).length;
  return {
    all: raw.length - used, used,
    claude: raw.filter((i) => i.source === "claude" && !wasUsed(i)).length,
    manual: raw.filter((i) => i.source !== "claude" && !wasUsed(i)).length,
  };
}
export function applyFilters(raw: IdeaRow[], filters: IdeaFilters) {
  const base = sourceTabIdeas(raw, filters.sourceTab);
  const term = filters.search.trim().toLocaleLowerCase();
  return base.filter((idea) => (filters.kind === "all" || mediaType(idea) === filters.kind)
    && (filters.category === "all" || (filters.category === "بيعي" ? String(idea.marketingCategory || "").startsWith("بيعي") : idea.marketingCategory === filters.category))
    && (filters.review === "all" || reviewStatusOf(idea) === filters.review)
    && (!term || `${idea.code} ${idea.title} ${executorOf(idea)}`.toLocaleLowerCase().includes(term)));
}
export function reviewCounts(base: IdeaRow[]) {
  return { all: base.length, pending: base.filter((i) => reviewStatusOf(i) === "بانتظار المراجعة").length, approved: base.filter(isApproved).length };
}
