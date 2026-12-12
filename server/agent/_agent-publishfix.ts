import { getSql } from "../_db.js";
import type { SessionUser } from "../_auth.js";
import { saveAgentPostUrl, resetAgentStuckPublication } from "../marketing/workflow.js";
import { agentConfig } from "./_agent-config.js";
import { writeAudit } from "./_agent-audit.js";
import { createProposal, ensureProposalSchema, normalizePayload } from "./_agent-proposals.js";

/**
 * Publishing fixes, found by the manager and approved by the owner (no typing, no hunting for links):
 *  - a Facebook/Instagram post that is published but whose link is not recorded: the link is looked up in the synced results of the page
 *    (caption + day + reel/post kind, never guessed) and offered for one-click saving through the normal «حفظ رابط المنشور» path;
 *  - a post stuck in «processing»: if the same post is found on the page its link is offered, otherwise a reset is offered (the owner's
 *    approval is the "confirmed not published" check). Stories have no permanent link, so they are never reported as missing a link.
 * Everything is ONE inbox suggestion; nothing is saved or reset without approval, and no date is ever carried or changed.
 */
type Sql = ReturnType<typeof getSql>;
export type ExtPost = { platform: string; permalink: string; caption: string; publishedDay: string };
export type FixLine = { lineId: string; platform: string; platformCode: string; postType: string; caption: string; day: string; ideaName: string };
export type LinkItem = { lineId: string; url: string; platform: string; postType: string; ideaName: string; note: string };
export type ResetItem = { targetId: string; lineId: string; platform: string; postType: string; ideaName: string; verified: boolean; note: string };
export type FixPlan = { links: LinkItem[]; resets: ResetItem[] };

const STUCK_AFTER_MINUTES = 15, WINDOW_DAYS = 7, REJECT_COOLDOWN_HOURS = 12;
export const FIX_REF = "publishfix";

/** Facebook/Instagram stories have no permanent link. */
export const isStoryType = (postType: string) => /ستوري|story|stories/i.test(postType);
const isReelType = (postType: string) => /ريل|reel|فيديو قصير|shorts/i.test(postType);

/** Lower-cases, folds Arabic letter variants and drops everything that is not a letter or digit (emoji, punctuation, line breaks). */
export function normCaption(value: string) {
  return String(value || "").normalize("NFKC").toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[^\p{L}\p{N}]+/gu, "");
}
export const normUrl = (url: string) => String(url || "").trim().replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Finds the one page post that is this line's post: same platform, caption start, published on its day (or the next), and reel/post kind. */
export function matchPagePost(line: Pick<FixLine, "platformCode" | "postType" | "caption" | "day">, posts: ExtPost[], used: Set<string>): { url: string } | { ambiguous: true } | null {
  const want = normCaption(line.caption);
  if (want.length < 12) return null;
  const days = new Set([line.day, addDays(line.day, 1)]);
  const found = posts.filter((p) => {
    if (p.platform !== line.platformCode || !p.permalink || used.has(normUrl(p.permalink)) || !days.has(p.publishedDay)) return false;
    const have = normCaption(p.caption), n = Math.min(30, want.length, have.length);
    if (n < 12 || want.slice(0, n) !== have.slice(0, n)) return false;
    const videoLike = /\/reel\/|\/reels\/|\/videos\//i.test(p.permalink);
    return isReelType(line.postType) ? videoLike : !videoLike;
  });
  if (found.length === 1) return { url: found[0].permalink };
  const sameDay = found.filter((p) => p.publishedDay === line.day);
  if (sameDay.length === 1) return { url: sameDay[0].permalink };
  return found.length ? { ambiguous: true } : null;
}

async function pagePosts(sql: Sql, from: string): Promise<ExtPost[]> {
  const rows = await sql<any[]>`select platform, permalink, coalesce(caption,'') as caption, to_char(published_at at time zone 'Asia/Riyadh','YYYY-MM-DD') as day
    from marketing.meta_external_posts where is_deleted=false and permalink is not null and published_at >= (${from}::date - 1)::timestamptz order by published_at desc limit 400`;
  return rows.map((r) => ({ platform: r.platform, permalink: r.permalink, caption: r.caption, publishedDay: r.day }));
}

async function usedUrls(sql: Sql) {
  const rows = await sql<{ url: string }[]>`select manual_post_url as url from marketing.work_plan_items where coalesce(manual_post_url,'')<>''
    union select publish_result->>'url' from marketing.publish_schedule where coalesce(publish_result->>'url','')<>''`;
  return new Set(rows.map((r) => normUrl(r.url)));
}

/** Published Facebook/Instagram posts (not stories) whose link is not recorded anywhere. */
async function publishedWithoutLink(sql: Sql, today: string): Promise<FixLine[]> {
  const rows = await sql<any[]>`select l.id::text as line_id, to_char(l.scheduled_on,'YYYY-MM-DD') as day, coalesce(l.caption,'') as caption,
      pf.code as platform_code, pf.name as platform_name, pt.name as post_type, i.idea_name
    from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id join marketing.work_items i on i.id=l.product_id
    join marketing.platform_post_types pt on pt.id=l.post_type_id join marketing.platforms pf on pf.id=pt.platform_id
    where p.kind='agenda' and p.is_deleted=false and l.is_deleted=false and pf.code in ('facebook','instagram')
      and l.scheduled_on >= (${today}::date - ${WINDOW_DAYS}) and l.scheduled_on <= ${today}::date
      and coalesce(l.manual_post_url,'')='' and l.manual_published_on is null
      and exists (select 1 from marketing.work_publish_targets tg join marketing.publish_schedule s on s.id=tg.schedule_id
        where tg.line_id=l.id and s.status='published' and coalesce(s.publish_result->>'url','')='')`;
  return rows.map((r) => ({ lineId: r.line_id, platform: r.platform_name, platformCode: r.platform_code, postType: r.post_type, caption: r.caption, day: r.day, ideaName: r.idea_name })).filter((l) => !isStoryType(l.postType));
}

/** Posts stuck in «processing» for more than STUCK_AFTER_MINUTES. */
async function stuckPublications(sql: Sql) {
  const rows = await sql<any[]>`select s.id::text as target_id, l.id::text as line_id, to_char(l.scheduled_on,'YYYY-MM-DD') as day, coalesce(l.caption,'') as caption,
      pf.code as platform_code, pf.name as platform_name, pt.name as post_type, i.idea_name
    from marketing.publish_schedule s join marketing.work_publish_targets tg on tg.schedule_id=s.id
    join marketing.work_plan_items l on l.id=tg.line_id join marketing.work_plans p on p.id=l.plan_id join marketing.work_items i on i.id=l.product_id
    join marketing.platform_post_types pt on pt.id=l.post_type_id join marketing.platforms pf on pf.id=pt.platform_id
    where s.status='processing' and s.updated_at < now() - make_interval(mins => ${STUCK_AFTER_MINUTES}::int)
      and p.is_deleted=false and l.is_deleted=false and coalesce(l.manual_post_url,'')=''`;
  return rows.map((r) => ({ targetId: r.target_id, line: { lineId: r.line_id, platform: r.platform_name, platformCode: r.platform_code, postType: r.post_type, caption: r.caption, day: r.day, ideaName: r.idea_name } as FixLine }));
}

export async function buildFixPlan(sql: Sql, today: string): Promise<FixPlan> {
  const [noLink, stuck] = [await publishedWithoutLink(sql, today), await stuckPublications(sql)];
  const plan: FixPlan = { links: [], resets: [] };
  if (!noLink.length && !stuck.length) return plan;
  const posts = await pagePosts(sql, addDays(today, -WINDOW_DAYS - 1)), used = await usedUrls(sql);
  const take = (line: FixLine) => {
    const m = matchPagePost(line, posts, used);
    if (m && "url" in m) used.add(normUrl(m.url));
    return m;
  };
  for (const line of noLink) {
    const m = take(line);
    if (m && "url" in m) plan.links.push({ lineId: line.lineId, url: m.url, platform: line.platform, postType: line.postType, ideaName: line.ideaName, note: "وُجد على الصفحة بنفس الكابشن واليوم" });
  }
  for (const { targetId, line } of stuck) {
    const meta = line.platformCode === "facebook" || line.platformCode === "instagram";
    const m = meta && !isStoryType(line.postType) ? take(line) : null;
    if (m && "url" in m) { plan.links.push({ lineId: line.lineId, url: m.url, platform: line.platform, postType: line.postType, ideaName: line.ideaName, note: "حالته معلّقة لكنه منشور فعلاً على الصفحة" }); continue; }
    if (m && "ambiguous" in m) continue; // more than one candidate: never guess, the owner handles it
    plan.resets.push({ targetId, lineId: line.lineId, platform: line.platform, postType: line.postType, ideaName: line.ideaName, verified: meta && !isStoryType(line.postType),
      note: meta && !isStoryType(line.postType) ? "راجع المدير صفحة فيسبوك وإنستجرام فلم يجده منشورًا" : "تعذر التحقق من المنصة آليًا: تأكد أنه لم يُنشر قبل الموافقة" });
  }
  return plan;
}

export async function watchPublishFixes(today: string) {
  const cfg = agentConfig();
  await ensureProposalSchema();
  const sql = getSql();
  const [busy] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where target_ref=${FIX_REF}
    and (status='pending' or (status='rejected' and decided_at > now() - make_interval(hours => ${REJECT_COOLDOWN_HOURS})))`;
  if (Number(busy.n) > 0) return { created: 0, skipped: "pending" };
  const plan = await buildFixPlan(sql, today);
  if (!plan.links.length && !plan.resets.length) return { created: 0, skipped: "nothing-to-do" };
  const parts = [plan.links.length ? `${plan.links.length} رابط منشور` : "", plan.resets.length ? `${plan.resets.length} منشور عالق` : ""].filter(Boolean);
  await createProposal({
    kind: "publish_fix", target_ref: FIX_REF, title: `إصلاح النشر: ${parts.join(" + ")}`,
    body: `${plan.links.length ? `وجد المدير ${plan.links.length} رابط منشور على الصفحة بنفس الكابشن واليوم، والموافقة تسجّله في «تجهيز النشر» (لا يُعدَّل بعد الحفظ). ` : ""}${plan.resets.length ? `${plan.resets.length} منشور عالق في «processing»: الموافقة تعيده للانتظار فيُنشر في الدورة التالية. ` : ""}لا يتغير أي تاريخ ولا ملف.`,
    fixPlan: plan,
  });
  await writeAudit({ requestedBy: null, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "publishfix_watch", mode: cfg.mode, input: { links: plan.links.length, resets: plan.resets.length }, resultSummary: `روابط ${plan.links.length}، عالق ${plan.resets.length}` });
  return { created: 1, skipped: null as string | null };
}

export async function applyPublishFix(proposalId: string, user: SessionUser) {
  await ensureProposalSchema();
  const sql = getSql();
  const [proposal] = await sql<{ status: string; kind: string; payload: unknown }[]>`select status,kind,payload from marketing.agent_proposals where id=${proposalId}::uuid`;
  if (!proposal || proposal.kind !== "publish_fix") throw new Error("الاقتراح غير موجود");
  if (!["pending", "approved"].includes(proposal.status)) throw new Error("تم البت في هذا الاقتراح");
  const plan = normalizePayload(proposal.payload)?.fixPlan as FixPlan | undefined;
  if (!plan || !Array.isArray(plan.links) || !Array.isArray(plan.resets)) throw new Error("الاقتراح لا يحمل إصلاحات");
  const done: string[] = [], failed: string[] = [];
  const label = (i: { ideaName: string; platform: string; postType: string }) => `${i.ideaName} · ${i.platform} · ${i.postType}`;
  // A reset is only valid while the post is still not on the page: re-check right before applying.
  const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  const posts = plan.resets.some((r) => r.verified) ? await pagePosts(sql, addDays(today, -WINDOW_DAYS - 1)) : [];
  for (const item of plan.links) {
    try { await saveAgentPostUrl(sql, user, { lineId: item.lineId, url: item.url }); done.push(`رابط: ${label(item)}`); }
    catch (error) { failed.push(`${label(item)}: ${error instanceof Error ? error.message : "تعذر حفظ الرابط"}`); }
  }
  for (const item of plan.resets) {
    try {
      if (item.verified) {
        const [line] = await sql<any[]>`select to_char(l.scheduled_on,'YYYY-MM-DD') as day, coalesce(l.caption,'') as caption, pf.code as platform_code, pt.name as post_type
          from marketing.work_plan_items l join marketing.platform_post_types pt on pt.id=l.post_type_id join marketing.platforms pf on pf.id=pt.platform_id where l.id=${item.lineId}::uuid`;
        const m = line ? matchPagePost({ platformCode: line.platform_code, postType: line.post_type, caption: line.caption, day: line.day }, posts, await usedUrls(sql)) : null;
        if (m) { failed.push(`${label(item)}: ظهر على الصفحة الآن فلم يُعَد تعيينه (سيُقترح رابطه)`); continue; }
      }
      await resetAgentStuckPublication(sql, user, { scheduleId: item.targetId });
      done.push(`إعادة تعيين: ${label(item)}`);
    } catch (error) { failed.push(`${label(item)}: ${error instanceof Error ? error.message : "تعذرت إعادة التعيين"}`); }
  }
  const note = `تم ${done.length}${failed.length ? ` وتعذر ${failed.length}` : ""}. لم يتغير أي تاريخ.`;
  if (!failed.length) await sql`update marketing.agent_proposals set status='done', decided_by=${user.id}::uuid, decided_at=now(), decision_note=${note} where id=${proposalId}::uuid`;
  else await sql`update marketing.agent_proposals set status='approved', decided_by=${user.id}::uuid, decided_at=now(), decision_note=${`${note} ${failed.slice(0, 3).join(" · ")}`.slice(0, 500)} where id=${proposalId}::uuid`;
  return { applied: done.length, failed, note };
}
