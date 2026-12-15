import { getSql } from "../_db.js";
import { agentConfig } from "./_agent-config.js";
import { getKnowledge } from "./_agent-knowledge.js";
import { strategyRead } from "./_agent-strategy-client.js";
import { createProposal, ensureProposalSchema } from "./_agent-proposals.js";
import { publishWindow } from "./_agent-calendar.js";
import { occasionsInWindow } from "./_agent-occasions.js";
import { notifyAgent } from "./_agent-notify.js";
import { writeAudit } from "./_agent-audit.js";

/**
 * Background idea generation. The chat never writes ideas itself (a full idea with scenes/slides takes a whole model round,
 * and nine of them cannot fit in one request). Instead the chat QUEUES a job here and answers at once; a per-minute tick then
 * writes ONE idea per Claude call and adds it to the approvals inbox like any other suggestion.
 * The size mix of every 9 ideas is fixed here in code, never left to the model: 3 vertical videos 9:16, 1 horizontal video 16:9,
 * 4 vertical images (4:5 for Facebook/Instagram, 9:16 for TikTok/Snapchat) and 1 square image 1:1.
 * Nothing here touches a date, a task, an agenda or a publishing record; it only adds inbox suggestions.
 */
export const JOB_CATEGORIES = ["بيعي", "تعريفي - بالبراند", "تعريفي - مواصفات السيارات", "تعريفي - بالويب سايت"] as const;
export type JobCategory = (typeof JOB_CATEGORIES)[number];
const STRATEGY_CATEGORIES: Record<JobCategory, string[]> = {
  "بيعي": ["بيعي - كاش", "بيعي - قسط"],
  "تعريفي - بالبراند": ["تعريفي - بالبراند"],
  "تعريفي - مواصفات السيارات": ["تعريفي - مواصفات السيارات"],
  "تعريفي - بالويب سايت": ["تعريفي - بالويب سايت"],
};
const MAX_PER_JOB = 9;
const MAX_ACTIVE_JOBS = 4;
const INBOX_LIMIT = 45; // the inbox refuses at 50 pending suggestions
const FAIL_LIMIT = 3;

export type Slot = { type: "video" | "image"; kind: "v916" | "v169" | "imgV" | "img11"; rule: string };
const SLOT_RULES: Record<Slot["kind"], { type: "video" | "image"; rule: string }> = {
  v916: { type: "video", rule: "فيديو رأسي 9:16. publishPlan بمقاس 9:16 فقط على: facebook (ريل)، instagram (ريل)، tiktok (ريل)، snapchat (Spotlight)، x (فيديو)، ويمكن إضافة youtube (Shorts) لو الفكرة تناسبه. الفيديو له مقاس واحد." },
  v169: { type: "video", rule: "فيديو أفقي 16:9. publishPlan بمقاس 16:9 فقط على: linkedin (فيديو)، google (فيديو) فقط. لا تضع فيسبوك ولا إنستجرام ولا تيك توك ولا سناب ولا x." },
  imgV: { type: "image", rule: "صور رأسية. publishPlan: facebook وinstagram (بوست صور) بمقاس 4:5، وtiktok (ستوري صور) وsnapchat (Story) بمقاس 9:16، وx (بوست صور) بمقاس 4:5. لا يوتيوب." },
  img11: { type: "image", rule: "صورة مربعة 1:1 (فكرة مؤسسية/ثقة تناسب لينكد إن). publishPlan بمقاس 1:1 على: linkedin (بوست)، google (بوست) فقط. لا يوتيوب ولا x." },
};
/** Order of a 9-idea batch (interleaved so consecutive ideas differ): 3 × 9:16 video, 1 × 16:9 video, 4 × vertical image, 1 × 1:1 image. */
const NINE: Slot["kind"][] = ["v916", "imgV", "v916", "imgV", "v916", "imgV", "v169", "imgV", "img11"];
export function slotFor(index: number): Slot {
  const kind = NINE[index % NINE.length];
  return { kind, ...SLOT_RULES[kind] };
}

let ready: Promise<void> | null = null;
export function ensureIdeaJobSchema() {
  if (!ready) {
    ready = (async () => {
      await ensureProposalSchema();
      await getSql().unsafe(`
        create table if not exists marketing.agent_idea_jobs (
          id uuid primary key default gen_random_uuid(),
          created_at timestamptz not null default now(),
          requested_by uuid,
          category text not null,
          month integer not null,
          year integer not null,
          total integer not null,
          done integer not null default 0,
          fail_streak integer not null default 0,
          status text not null default 'running' check(status in ('running','done','stopped')),
          last_error text,
          lock_until timestamptz,
          titles jsonb not null default '[]'::jsonb
        );
        create index if not exists agent_idea_jobs_status on marketing.agent_idea_jobs(status, created_at);
      `);
    })().catch((error) => { ready = null; throw error; });
  }
  return ready;
}

type Job = { id: string; category: JobCategory; month: number; year: number; total: number; done: number; fail_streak: number; status: string; last_error: string | null; titles: string[] };

/** Default year for a month number: the next time that month comes (Riyadh today). */
export function defaultYear(month: number, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit" }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === "year")?.value), m = Number(parts.find((p) => p.type === "month")?.value);
  return month < m ? y + 1 : y;
}

export async function queueIdeaJob(input: { category: string; count?: number; month: number; year?: number; requestedBy?: string | null }) {
  const category = (JOB_CATEGORIES as readonly string[]).includes(input.category) ? (input.category as JobCategory) : null;
  if (!category) throw new Error(`التصنيف لازم يكون واحدًا من: ${JOB_CATEGORIES.join("، ")}`);
  const month = Math.floor(Number(input.month));
  if (!(month >= 1 && month <= 12)) throw new Error("رقم الشهر من 1 إلى 12");
  const year = Math.floor(Number(input.year)) || defaultYear(month);
  if (year < 2026 || year > 2040) throw new Error("السنة غير صحيحة");
  const total = Math.max(1, Math.min(MAX_PER_JOB, Math.floor(Number(input.count)) || MAX_PER_JOB));
  await ensureIdeaJobSchema();
  const sql = getSql();
  const [existing] = await sql<Job[]>`select id,category,month,year,total,done,fail_streak,status,last_error,titles from marketing.agent_idea_jobs where category=${category} and month=${month} and year=${year} and status='running' limit 1`;
  if (existing) return { queued: false, alreadyRunning: true, jobId: existing.id, done: existing.done, total: existing.total, category, month, year };
  // A job that stopped after repeated failures resumes from where it stopped (same slot mix) instead of starting over.
  const [stopped] = await sql<Job[]>`select id,category,month,year,total,done,fail_streak,status,last_error,titles from marketing.agent_idea_jobs where category=${category} and month=${month} and year=${year} and status='stopped' and done<total order by created_at desc limit 1`;
  if (stopped) {
    await sql`update marketing.agent_idea_jobs set status='running', fail_streak=0, last_error=null, lock_until=null where id=${stopped.id}::uuid`;
    return { queued: true, resumed: true, jobId: stopped.id, done: stopped.done, total: stopped.total, category, month, year, note: `الطلب كان واقف عند ${stopped.done} من ${stopped.total}؛ كمّلته من حيث وقف.` };
  }
  const [{ n }] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_idea_jobs where status='running'`;
  if (Number(n) >= MAX_ACTIVE_JOBS) throw new Error(`فيه ${n} طلبات توليد شغّالة. استنى لما تخلص قبل ما تطلب غيرها`);
  const [row] = await sql<{ id: string }[]>`insert into marketing.agent_idea_jobs(requested_by,category,month,year,total) values(${input.requestedBy || null}::uuid,${category},${month},${year},${total}) returning id`;
  return { queued: true, jobId: row.id, total, category, month, year, note: "الأفكار هتنزل في صندوق الموافقات واحدة واحدة (فكرة كل دقيقة تقريبًا)." };
}

export async function ideaJobsStatus() {
  await ensureIdeaJobSchema();
  const rows = await getSql()<Job[]>`select id,category,month,year,total,done,fail_streak,status,last_error,titles from marketing.agent_idea_jobs order by created_at desc limit 8`;
  return { jobs: rows.map((r) => ({ category: r.category, month: r.month, year: r.year, done: r.done, total: r.total, status: r.status, lastError: r.last_error, titles: r.titles })) };
}

const MONTH_AR = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const monthWord = (iso: string) => `${MONTH_AR[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const DATE_ANY = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}/g;

function titlesOf(payload: unknown, category?: string): string[] {
  const walk = (v: unknown): unknown[] => Array.isArray(v) ? v : v && typeof v === "object" ? Object.values(v as object).flatMap((x) => Array.isArray(x) ? x : []) : [];
  return walk(payload).map((x: any) => (x && typeof x === "object" && (!category || !x.marketingCategory || String(x.marketingCategory).startsWith(category))) ? String(x.title || "").trim() : "").filter(Boolean);
}

async function knowledgeBlocks() {
  const keys: [string, string][] = [["brand_context", "البراند"], ["experience_guide", "دليل الخبرة المعتمد"], ["ideas_generation", "توليد الأفكار"], ["creative_brief", "البريفات الإبداعية"], ["agenda_platform_fit", "اختيار المنصات"]];
  const parts: string[] = [];
  for (const [key, label] of keys) {
    const row = await getKnowledge(key).catch(() => null);
    if (row?.body) parts.push(`## ${label} (${key})\n${row.body.slice(0, 9000)}`);
  }
  return parts.join("\n\n");
}

const SYSTEM = `أنت "مدير التسويق الذكي" لمجموعة MZJ (معارض سيارات في السعودية). مهمتك الآن: كتابة فكرة محتوى واحدة كاملة وإرسالها بأداة submit_idea فقط، باستدعاء واحد للأداة وبدون أي نص خارجها.
القواعد: نص موجّه للجمهور بلهجة سعودية طبيعية. لا أسعار ولا أقساط ولا توفر مؤكد (السعر «[يُحدد من الإدارة]»). السيارات من الاستوك الفعلي فقط ولا تخلط مواصفات الفئات. لا تواريخ ولا منفذين ولا كود. كل فكرة تذكر ما يصوّره المصور (قائمة لقطات) وكيف يعمل المونتير؛ لا تملأ الخلفيات بالبني والكريمي (ألوان الهوية للشعار وشاشة النهاية فقط)؛ المشاهد مكتوبة كاملة في حقل المشهد. ديكور غير متاح = مشهد مولّد بالذكاء الاصطناعي. الممثلون متاحون. المصور ناجي بطريقته المعتادة. تتبع الطلب = صفحة «تتبع طلبك» في منصة MZJ (رابط يُرسل للعميل) وليست موقع mzjcars.com. فكرة المناسبة تُنشر قبلها لا في يومها الأول ولا بعدها. كل فكرة مبنية لمنصات ونوع نشر ومقاس محدد بنسبة المقاس فقط (لا بكسل) في publishPlan، والفكرة نفسها لا تتكرر مع أي عنوان مذكور لك.
كل صورة في فكرة الصور لها بلوك في imageSlides وعددها = imageCount. فكرة الفيديو لها scenes وshootingAssets. لا تكتب كابشن ولا هاشتاج (captionsByPlatform وhashtagsByPlatform ممنوعان): الكابشن مرحلة منفصلة بعد اعتماد الأفكار.`;

async function writeOneIdea(job: Job, slot: Slot, ideaSchema: Record<string, unknown>, knowledge: string) {
  const cfg = agentConfig();
  const window = publishWindow(job.year, job.month);
  const occasions = occasionsInWindow({ start: window.start, end: window.end }).filter((o) => !o.blocks || o.blocks.includes(job.category));
  const inspirations = titlesOfInspirations(await strategyRead("inspirations", { status: "جديد" }).catch(() => null));
  const known: string[] = [];
  for (const cat of STRATEGY_CATEGORIES[job.category]) known.push(...titlesOf(await strategyRead("ideas", { category: cat, limit: 150 }).catch(() => null), cat.split(" - ")[0]));
  const pending = await getSql()<{ title: string }[]>`select title from marketing.agent_proposals where kind='idea_suggestion' and status='pending' order by created_at desc limit 60`;
  const taken = [...new Set([...known, ...pending.map((p) => p.title), ...job.titles])].slice(0, 160).map((t) => t.slice(0, 70));

  const user = [
    `التصنيف المطلوب: ${job.category} (marketingCategory من: ${STRATEGY_CATEGORIES[job.category].join(" أو ")}).`,
    `رقم هذه الفكرة: ${job.done + 1} من ${job.total}. النوع والمقاس: ${slot.rule}`,
    `موسم نافذة نشر هذه الأجندة: من ${monthWord(window.start)} إلى ${monthWord(window.end)}.`,
    occasions.length ? `مناسبات داخل النافذة (تُنشر قبلها فقط): ${occasions.map((o) => o.label).join("، ")}.` : "لا مناسبات خاصة داخل النافذة: اكتب فكرة عامة تناسب الفترة.",
    job.category === "بيعي" ? "بيعي: لو الفكرة قسط فهي «بيعي - قسط» ولو كاش فهي «بيعي - كاش» (من غير أرقام أقساط ولا أسعار)." : "",
    inspirations.length ? `ملهمات جديدة تقدر تبني عليها:\n${inspirations.map((t) => `- ${t}`).join("\n")}` : "",
    `عناوين موجودة أو مقترحة (ممنوع التكرار أو التشابه الشديد معها):\n${taken.map((t) => `- ${t}`).join("\n") || "- لا شيء"}`,
  ].filter(Boolean).join("\n\n");

  const tool = { name: "submit_idea", description: "أرسل الفكرة الكاملة بحقول منظمة.", input_schema: ideaSchema };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 100000);
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": cfg.anthropicKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: cfg.model, max_tokens: 9000,
        system: [{ type: "text", text: SYSTEM }, { type: "text", text: knowledge, cache_control: { type: "ephemeral" } }],
        tools: [tool],
        messages: [{ role: "user", content: user }],
      }),
      signal: controller.signal,
    });
    const payload: any = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Claude API ${response.status}: ${String(payload?.error?.message || "").slice(0, 200)}`);
    if (String(payload?.stop_reason) === "max_tokens") throw new Error("الفكرة طالت وانقطعت");
    const block = (Array.isArray(payload.content) ? payload.content : []).find((b: any) => b.type === "tool_use" && b.name === "submit_idea");
    if (!block?.input || typeof block.input !== "object") throw new Error("الرد بلا فكرة (لم يستدعِ submit_idea)");
    const u = payload.usage || {};
    const inputTokens = Math.round(Number(u.input_tokens || 0) + Number(u.cache_creation_input_tokens || 0) * 1.25 + Number(u.cache_read_input_tokens || 0) * 0.1);
    return { idea: block.input as Record<string, unknown>, inputTokens, outputTokens: Number(u.output_tokens || 0) };
  } finally { clearTimeout(timer); }
}

function titlesOfInspirations(payload: unknown): string[] {
  const rows = Array.isArray(payload) ? payload : payload && typeof payload === "object" ? Object.values(payload as object).find((v) => Array.isArray(v)) : null;
  return (Array.isArray(rows) ? rows : []).slice(0, 8).map((r: any) => String(r?.text || "").replace(DATE_ANY, "").replace(/\s+/g, " ").trim().slice(0, 300)).filter(Boolean);
}

/** Captions and hashtags are NOT part of an idea: they are written in their own phase after the ideas are approved
 *  (one caption per idea, adapted per platform in code), never once per post. Drop them if the model adds them anyway. */
export function withoutCaptions(idea: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...idea };
  delete out.captionsByPlatform;
  delete out.hashtagsByPlatform;
  return out;
}

/** One tick = at most one idea. Called every minute by cron; the DB lock keeps two ticks from working on the same job. */
export async function runIdeaJobTick(ideaSchema: Record<string, unknown>) {
  const cfg = agentConfig();
  if (!cfg.configured) return { skipped: "no-claude-key" };
  await ensureIdeaJobSchema();
  const sql = getSql();
  const [pendingRow] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where status='pending'`;
  if (Number(pendingRow.n) >= INBOX_LIMIT) return { skipped: "inbox-full" };
  const [job] = await sql<Job[]>`
    update marketing.agent_idea_jobs set lock_until=now() + interval '150 seconds'
    where id=(select id from marketing.agent_idea_jobs where status='running' and done<total and (lock_until is null or lock_until<now()) order by created_at limit 1 for update skip locked)
    returning id,category,month,year,total,done,fail_streak,status,last_error,titles`;
  if (!job) return { skipped: "no-job" };
  const slot = slotFor(job.done);
  try {
    const out = await writeOneIdea(job, slot, ideaSchema, await knowledgeBlocks());
    const idea = withoutCaptions(out.idea);
    const created = await createProposal({
      kind: "idea_suggestion", title: String(idea.title || "").slice(0, 160),
      body: `فكرة ${job.done + 1} من ${job.total} · ${job.category} · شهر ${job.month} · ${slot.type === "video" ? "فيديو" : "صور"}`, idea,
    });
    const title = String(idea.title || "").slice(0, 70);
    const done = job.done + 1;
    await sql`update marketing.agent_idea_jobs set done=${done}, fail_streak=0, last_error=null, lock_until=null, titles=titles || ${JSON.stringify([title])}::text::jsonb, status=${done >= job.total ? "done" : "running"} where id=${job.id}::uuid`;
    await writeAudit({ requestedBy: null, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "idea_job_tick", mode: cfg.mode, input: { category: job.category, n: done, of: job.total }, resultSummary: title, inputTokens: out.inputTokens, outputTokens: out.outputTokens });
    if (done >= job.total) {
      await notifyAgent({ eventType: "agent_idea_job_done", title: `اكتملت ${job.total} أفكار ${job.category} لشهر ${job.month}`, body: "الأفكار في صندوق الموافقات بانتظار قرارك.", severity: "info", dedupeScope: "agent-idea-job", dedupeId: job.id });
    }
    return { ok: true, proposalId: created.id, done, total: job.total };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    const streak = job.fail_streak + 1;
    const stop = streak >= FAIL_LIMIT;
    await sql`update marketing.agent_idea_jobs set fail_streak=${streak}, last_error=${message}, lock_until=null, status=${stop ? "stopped" : "running"} where id=${job.id}::uuid`;
    await writeAudit({ requestedBy: null, agentUserId: cfg.agentUserId || null, kind: "error", tool: "idea_job_tick", mode: cfg.mode, input: { category: job.category, n: job.done + 1 }, resultSummary: message, ok: false });
    if (stop) await notifyAgent({ eventType: "agent_idea_job_stopped", audience: "admins", title: `توقف توليد أفكار ${job.category} لشهر ${job.month}`, body: `${job.done} من ${job.total} نزلت. السبب: ${message}`, severity: "warning", dedupeScope: "agent-idea-job-stop", dedupeId: job.id });
    return { ok: false, error: message, stopped: stop };
  }
}
