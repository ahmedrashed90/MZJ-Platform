import { getSql } from "../_db.js";
import { agentConfig } from "./_agent-config.js";
import { callClaude } from "./_agent-experience.js";
import { createProposal, ensureProposalSchema } from "./_agent-proposals.js";
import { liveSnapshot } from "./_agent-live.js";
import { platformResults } from "./_agent-results.js";
import { writeAudit } from "./_agent-audit.js";

/**
 * Weekly self-learning loop. Once a week (Saturday 16:00 Riyadh, owner decision 2026-12-14) the manager looks at what the owner corrected, how posts performed and what the idea stock looks like,
 * and ADDS suggestions to the approvals inbox. Propose-only: nothing is applied until the owner approves, and an approved note only adds one line to the experience guide.
 * Rejected suggestions are read back next week so they are not repeated. Text only: no dates, no names.
 * Cost: one Claude call a week (about 6-10k input tokens + under 1k output, roughly $0.02-0.04 at the configured price).
 */
const DATE_ANY = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}/g;
const strip = (t: string) => t.replace(DATE_ANY, "").replace(/\s{2,}/g, " ").trim();
const riyadhParts = (now: Date) => {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(now);
  const get = (t: string) => f.find((p) => p.type === t)?.value || "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, weekday: get("weekday") };
};
const riyadhHour = (now: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Riyadh", hour: "2-digit", hour12: false }).format(now)) % 24;
/** One key per Riyadh week (the run day is Saturday), so the job runs once even though the tick is hourly. */
export const weekKey = (day: string) => {
  const [y] = day.split("-").map(Number);
  const week = Math.floor((Date.parse(`${day}T00:00:00Z`) - Date.UTC(y, 0, 1)) / 86400000 / 7) + 1;
  return `weekly:${y}w${String(week).padStart(2, "0")}`; // no ISO date inside: the date lock never trips
};

export function parseSuggestions(raw: string): { title: string; text: string }[] {
  const start = raw.indexOf("["), end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const arr = JSON.parse(raw.slice(start, end + 1));
    if (!Array.isArray(arr)) return [];
    return arr.map((x) => ({ title: strip(String(x?.title || "")).slice(0, 120), text: strip(String(x?.text || "")).slice(0, 400) }))
      .filter((x) => x.title.length >= 5 && x.text.length >= 20).slice(0, 3);
  } catch { return []; }
}

const SYSTEM = `أنت محلل لمدير تسويق ذكي في MZJ (معارض سيارات في السعودية). أمامك ملخص آخر أسبوع: تعديلات ومراجعات طلبها المالك، نتائج المنشورات، رصيد الأفكار، وما سبق اقتراحه (المقبول والمرفوض).
المطلوب: اقترح حتى 3 ملاحظات خبرة قصيرة وعملية تُضاف لدليل الخبرة وتحسّن الأفكار القادمة (أي نوع أفكار أو منصة أو نوع نشر أو تصنيف يستحق تركيزًا أكبر أو أقل، أي نمط تعديل يتكرر ويمكن تفاديه من البداية).
القواعد: لا تستنتج إلا مما في الملخص ولا تخمّن أرقامًا. لو بيانات منصة ناقصة فلا تبنِ عليها. سناب شات بلا نتائج حاليًا: احسب عدد منشوراته وتوزيعها ضمن التحليل لكن لا تحكم على أدائه ولا تعتبره صفرًا. لا تكرر ما سبق اقتراحه أو رفضه أو ما في الدليل. لا تذكر تواريخ ولا أسماء أشخاص. لا تقترح تغيير تواريخ ولا نشر ولا جدولة. المقاسات بالنسبة فقط.
لو لا يوجد ما يستحق فأعد [].
الرد: مصفوفة JSON فقط: [{"title":"عنوان قصير","text":"الملاحظة في جملتين كحد أقصى"}]`;

async function weeklyDigest() {
  const sql = getSql();
  const [reviews, revisions, rejected, accepted] = await Promise.all([
    sql<{ category: string; note: string }[]>`select coalesce(c.name,'بدون تصنيف') as category, left(n.note,160) as note from marketing.work_item_review_notes n left join marketing.work_review_categories c on c.id=n.category_id where n.deleted_at is null and n.created_at > now() - interval '7 days' order by n.created_at desc limit 40`.catch(() => []),
    sql<{ category: string; n: string }[]>`select t.name as category, count(*)::text as n from marketing.work_history h join marketing.work_items i on i.id=h.item_id join marketing.work_tasks t on t.id=i.task_id where h.action='revision' and h.created_at > now() - interval '7 days' group by t.name order by count(*) desc limit 10`.catch(() => []),
    sql<{ title: string; body: string }[]>`select title,body from marketing.agent_proposals where kind='experience_suggestion' and status='rejected' and created_at > now() - interval '90 days' order by created_at desc limit 15`,
    sql<{ title: string }[]>`select title from marketing.agent_proposals where kind='experience_suggestion' and status in ('approved','done') and created_at > now() - interval '90 days' order by created_at desc limit 15`,
  ]);
  const results = await platformResults({ limitSources: 2, agendaMonths: [11, 12] }).catch(() => null);
  const snap = await liveSnapshot().catch(() => null);
  const parts: string[] = [];
  parts.push(`## ملاحظات المراجعة هذا الأسبوع (${reviews.length})\n${reviews.map((r) => `- [${r.category}] ${r.note}`).join("\n") || "لا شيء"}`);
  parts.push(`## طلبات التعديل حسب التصنيف\n${revisions.map((r) => `- ${r.category}: ${r.n}`).join("\n") || "لا شيء"}`);
  if (results) parts.push(`## نتائج المنشورات (أجندتا شهر 11 و12، من تبويب النتائج)\n${JSON.stringify(results.sources.map((s) => ({ source: s.source, platforms: s.platforms.map((p) => ({ platform: p.platform, data: p.dataStatus, posts: p.posts, views: p.views, engagements: p.engagements, leads: p.crmLeads })), byPostType: s.byPostType, byCategory: s.byCategory, byWeekday: s.byWeekday }))).slice(0, 6000)}\nغير متاح: ${results.notAvailable.join("؛ ")}`);
  if (snap?.ideaStock?.rows) parts.push(`## رصيد الأفكار\n${snap.ideaStock.rows.map((r) => `- ${r.label}: ${r.video} فيديو، ${r.image} صور (${r.enough ? "كافٍ" : "ناقص"})`).join("\n")}`);
  parts.push(`## اقتراحات خبرة سبق قبولها\n${accepted.map((r) => `- ${r.title}`).join("\n") || "لا شيء"}`);
  parts.push(`## اقتراحات خبرة سبق رفضها (لا تكررها)\n${rejected.map((r) => `- ${r.title}: ${r.body.slice(0, 120)}`).join("\n") || "لا شيء"}`);
  return { text: strip(parts.join("\n\n")), reviews: reviews.length, revisions: revisions.length, stockRows: snap?.ideaStock?.rows || [] };
}

export async function runWeeklyLearning(now = new Date()) {
  const { day, weekday } = riyadhParts(now);
  if (weekday !== "Sat") return { skipped: "not-run-day", created: 0 };
  if (riyadhHour(now) < 16) return { skipped: "before-run-hour", created: 0 }; // hourly tick: first tick at/after 16:00 Riyadh runs it, the weekly key stops a second run
  const cfg = agentConfig();
  if (!cfg.configured) return { skipped: "no-claude-key", created: 0 };
  await ensureProposalSchema();
  const sql = getSql();
  const ref = weekKey(day);
  const [{ n }] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where target_ref like ${ref + "%"}`;
  if (Number(n) > 0) return { skipped: "already-ran", created: 0 };
  const [{ pending }] = await sql<{ pending: string }[]>`select count(*)::text as pending from marketing.agent_proposals where status='pending'`;
  if (Number(pending) >= 40) return { skipped: "inbox-full", created: 0 };
  const digest = await weeklyDigest();
  let created = 0;
  // 1) Rule-based, no Claude: idea stock that cannot cover the next four assignments.
  const short = digest.stockRows.filter((r) => !r.enough);
  if (short.length) {
    await createProposal({ kind: "stock_alert", target_ref: `${ref}:stock`, title: "رصيد الأفكار المعتمدة لا يكفي التكليفات القادمة",
      body: `${short.map((r) => `${r.label}: ينقص ${r.videoGap} فيديو و${r.imageGap} صور`).join("، ")}. اطلب مني توليد أفكار قبل بدء الأجندة التالية.` });
    created += 1;
  }
  // 2) One Claude call: experience suggestions from the week's corrections and results.
  let suggestions: { title: string; text: string }[] = [];
  let usage = { inputTokens: 0, outputTokens: 0 };
  try {
    const result = await callClaude(SYSTEM, digest.text.slice(0, 24000), 1500);
    suggestions = parseSuggestions(result.text);
    usage = { inputTokens: result.inputTokens, outputTokens: result.outputTokens };
  } catch (error) { console.warn("Weekly learning call failed", error instanceof Error ? error.message : error); }
  for (const [i, s] of suggestions.entries()) {
    await createProposal({ kind: "experience_suggestion", __rulesBuilt: true, experienceNote: s.text, target_ref: `${ref}:${i + 1}`, title: s.title, body: s.text });
    created += 1;
  }
  await writeAudit({ requestedBy: null, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "weekly_learning", mode: "readonly", input: { reviews: digest.reviews }, resultSummary: `${suggestions.length} experience suggestions, ${short.length} stock rows short`, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
  return { skipped: null, created, suggestions: suggestions.length, stockShort: short.length };
}
