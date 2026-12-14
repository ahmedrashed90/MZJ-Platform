import { getSql } from "../_db.js";
import { engagementResultsData } from "../_marketing-engagement.js";

/**
 * Read-only view of the SAME data the per-platform «النتائج» tab shows (engagementResultsData), shaped small enough for the manager.
 * Nothing is estimated: a platform with no synced posts is reported as missing data, never as zero performance.
 * Extra cuts (by category and weekday) come from the post's own task and publish time; a post without them is simply left out of that cut.
 */
type Row = Record<string, any>;
const WEEKDAY = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const weekdayOf = (iso: unknown) => {
  const d = new Date(String(iso || ""));
  if (Number.isNaN(d.getTime())) return "";
  return WEEKDAY[new Date(d.getTime() + 3 * 3600000).getUTCDay()];
};

export function bucketLine(rows: Row[]) {
  const n = rows.length;
  const sum = (k: string) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const views = sum("views"), engagements = sum("engagements");
  return { posts: n, views, reach: sum("reach"), engagements, saves: sum("saves"), crmLeads: sum("crmLeads"), soldLeads: sum("soldLeads"),
    avgEngagementsPerPost: n ? Number((engagements / n).toFixed(1)) : 0, engagementPerThousandViews: views ? Number(((engagements / views) * 1000).toFixed(1)) : null };
}

function groupBy(rows: Row[], key: (r: Row) => string) {
  const map = new Map<string, Row[]>();
  for (const r of rows) { const k = key(r); if (!k) continue; map.set(k, [...(map.get(k) || []), r]); }
  return Object.fromEntries([...map.entries()].map(([k, v]) => [k, bucketLine(v)]));
}

/** Snapchat has no results feed yet: its posts are counted (they were published) but it never carries performance numbers, so it can never read as "zero views". */
const NO_RESULTS_PLATFORMS = new Set(["snapchat"]);
const monthMatch = (g: Row, months: number[]) => {
  if (g.sourceType !== "agenda") return false;
  const code = String(g.code || ""), name = String(g.name || "");
  return months.some((m) => new RegExp(`(^|\\D)شهر\\s*${m}(\\D|$)`).test(name) || new RegExp(`-${String(m).padStart(2, "0")}$`).test(code));
};

export async function platformResults(input: { sourceType?: string; sourceId?: string; limitSources?: number; agendaMonths?: number[] } = {}) {
  const sql = getSql();
  const data = await engagementResultsData(sql, { sourceType: input.sourceType, sourceId: input.sourceId });
  const wanted = input.agendaMonths?.length ? data.groups.filter((g: Row) => monthMatch(g, input.agendaMonths!)) : [];
  const groups = (wanted.length ? wanted : data.groups).slice(0, Math.max(1, Math.min(6, Math.floor(Number(input.limitSources) || 3))));
  const postIds = groups.flatMap((g) => g.posts.map((p: Row) => String(p.id))).filter(Boolean);
  const cat = postIds.length
    ? await sql<{ id: string; category: string | null }[]>`select pp.id::text as id, t.name as category from marketing.published_posts pp join marketing.work_tasks t on t.id=pp.task_id where pp.id=any(${postIds}::uuid[])`
    : [];
  const catById = new Map<string, string>(cat.map((c) => [c.id, c.category || ""] as [string, string]));
  const missing: string[] = [];
  const sources = groups.map((g) => {
    const posts = g.posts as Row[];
    const platforms = (g.platforms as Row[]).map((p) => {
      if (NO_RESULTS_PLATFORMS.has(String(p.platform))) {
        const published = posts.filter((x) => x.platform === p.platform).length;
        missing.push(`${g.name}: ${p.platform} (لا نتائج متاحة بعد؛ يُحسب عدد المنشورات فقط ولا يُحكم على الأداء)`);
        return { platform: p.platform, dataStatus: "no_results_feed", postsPublished: published };
      }
      if (p.dataStatus !== "available") missing.push(`${g.name}: ${p.platform} (${p.dataStatus === "pending_integration" ? "الربط المباشر للنتائج غير مكتمل" : "لا منشورات مسجلة بعد"})`);
      else if (p.syncStatus !== "synced") missing.push(`${g.name}: ${p.platform} (المزامنة ${p.syncStatus})`);
      return { platform: p.platform, dataStatus: p.dataStatus, syncStatus: p.syncStatus, lastSyncedAt: p.lastSyncedAt, posts: p.posts, views: p.views, reach: p.reach, likes: p.likes, comments: p.comments, shares: p.shares, saves: p.saves, engagements: p.engagements, crmLeads: p.crmLeads, soldLeads: p.soldLeads };
    });
    const withResults = posts.filter((x) => !NO_RESULTS_PLATFORMS.has(String(x.platform)));
    const best = [...withResults].sort((a, b) => b.score - a.score).slice(0, 5).map((p) => ({ platform: p.platform, type: p.postTypeName, category: catById.get(String(p.id)) || "", views: p.views, engagements: p.engagements, saves: p.saves }));
    return {
      source: g.name, sourceType: g.sourceType, code: g.code, summary: g.summary, platforms,
      byPostType: groupBy(withResults, (p) => `${p.platform} · ${p.postTypeName}`),
      byCategory: groupBy(withResults, (p) => catById.get(String(p.id)) || ""),
      byWeekday: groupBy(withResults, (p) => weekdayOf(p.publishedAt)),
      bestPosts: best,
    };
  });
  return {
    ok: true, sources,
    notAvailable: ["التحليل بالمقاس لا يتوفر في بيانات النتائج الحالية", ...missing],
    note: "هذه أرقام تبويب «النتائج» نفسه. المنصة التي بلا بيانات لا تُحسب أداءً صفريًا ولا يُخمَّن لها رقم.",
  };
}
