import { platformResults } from "./_agent-results.js";
import { getSql } from "../_db.js";
import { strategyRead } from "./_agent-strategy-client.js";
import { createProposal, PROPOSAL_KINDS } from "./_agent-proposals.js";
import { attentionLines, liveSnapshot } from "./_agent-live.js";
import { najiDates, planDates } from "./_agent-calendar.js";
import { buildTaskPlan, type StrategyIdea } from "./_agent-taskplan.js";
import { getKnowledge, listKnowledge } from "./_agent-knowledge.js";
import { publishBrief } from "./_agent-publish-brief.js";
import { submitTaskDraft } from "./_agent-taskdraft-watch.js";
import { OBSERVE_TOOLS } from "./_agent-observe-tools.js";
import { najiNextStart } from "./_agent-taskplan-preview.js";
import { ideaJobsStatus, JOB_CATEGORIES, queueIdeaJob } from "./_agent-idea-jobs.js";

/**
 * Phase 1 tool registry: READ tools (SELECT / read-only strategy gateway) plus one "propose" tool that only adds
 * a suggestion to the approvals inbox. No tool changes marketing data; the dispatcher refuses any other mode.
 */
export type AgentTool = {
  name: string;
  description: string;
  mode: "read" | "propose";
  input_schema: Record<string, unknown>;
  run: (input: Record<string, unknown>) => Promise<unknown>;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function dateOrNull(value: unknown) { const s = String(value ?? "").trim(); return DATE_RE.test(s) ? s : null; }
function limitOf(value: unknown, fallback = 30, max = 100) { const n = Number(value); return Number.isFinite(n) ? Math.max(1, Math.min(max, Math.floor(n))) : fallback; }
function day(value: unknown) { if (!value) return null; const d = value instanceof Date ? value : new Date(String(value)); return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : String(value).slice(0, 10); }

const TASK_STATUS = ["in_progress", "submitted", "revision", "editing", "approved", "rejected", "inquiry"];

export const AGENT_TOOLS: AgentTool[] = [
  {
    name: "propose_task_plan",
    mode: "read",
    description: "يبني جدول اقتراح لـ4 تكليفات × 9 أفكار (بيعي، براند، مواصفات، ويب سايت) لشهر الأجندة: الأفكار المعتمدة غير المستخدمة (4 فيديو + 5 صور لكل تكليف)، المنفذ لكل فكرة بقاعدة أحمد (محمود 2 فيديو+1 صورة، بلال 2 فيديو+1 صورة، عبدالله 3 صور، وناجي على الكل)، وتواريخ التسليم من الحاسبة. اقتراح للعرض فقط: لا ينشئ شيئًا ولا تُمرَّر تواريخه لأي أداة كتابة. تصوير ناجي يبدأ تلقائيًا بعد آخر تاريخ تصوير/تسليم له، فلا تسأل أحمد عنه. اعرضه على أحمد كجدول لكل تكليف ونبّهه لأي نقص.",
    input_schema: {
      type: "object",
      properties: { year: { type: "integer", minimum: 2026, maximum: 2040 }, month: { type: "integer", minimum: 1, maximum: 12 }, najiStart: { type: "string", description: "YYYY-MM-DD أول يوم تصوير لناجي (اختياري)" } },
      required: ["year", "month"],
      additionalProperties: false,
    },
    async run(input) {
      const res = (await strategyRead("ideas_list", {})) as { ok?: boolean; error?: string; ideas?: StrategyIdea[] };
      if (!res.ok || !res.ideas) return { ok: false, error: res.error || "تعذر قراءة الأفكار" };
      // Naji's photography starts the day after his last real shooting/delivery date (same rule as the «تجهيز التكليفات» preview), unless the owner gives a start.
      let najiStart = dateOrNull(input.najiStart) || undefined;
      if (!najiStart) { try { najiStart = (await najiNextStart())?.start; } catch { najiStart = undefined; } }
      return buildTaskPlan(res.ideas, Number(input.year), Number(input.month), najiStart);
    },
  },
  {
    name: "plan_dates",
    mode: "read",
    description: "حاسبة تواريخ MZJ بالكود حسب القالب الشهري المعتمد (مرجع شهر 2 2027 + 28 يوم لكل شهر): تواريخ التسليم (أحد/ثلاثاء/خميس، 3 أفكار لكل يوم) للبلوكات الأربعة، نافذة النشر (من يوم 4، 33 يوم)، تواريخ التمويل، وانتهاء الحملة. اختياري: najiStart + najiCount لتواريخ تصوير ناجي يومًا بيوم بتخطي الجمعة. للمناقشة والتحقق فقط: لا تمرّر هذه التواريخ في أي أداة كتابة، وأحمد هو من يعتمدها.",
    input_schema: {
      type: "object",
      properties: {
        year: { type: "integer", minimum: 2026, maximum: 2040 },
        month: { type: "integer", minimum: 1, maximum: 12, description: "رقم شهر الأجندة (شهر العمل)" },
        najiStart: { type: "string", description: "YYYY-MM-DD" },
        najiCount: { type: "integer", minimum: 1, maximum: 60 },
      },
      required: ["year", "month"],
      additionalProperties: false,
    },
    async run(input) {
      const result: Record<string, unknown> = { ...planDates(Number(input.year), Number(input.month)) };
      const start = dateOrNull(input.najiStart);
      if (start) result.naji = najiDates(start, Number(input.najiCount) || 9);
      return result;
    },
  },
  {
    name: "live_dashboard",
    mode: "read",
    description: "اللوحة الحية الكاملة الآن (بتوقيت الرياض): بنود مرفوعة ملفاتها وبانتظار المراجعة وكم يوم تنتظر، المتأخر، عند المنفذين للتعديل، المستحق خلال 3 أيام، حمل كل منفذ، نشر اليوم وبكرة والفاشل، أفكار الأجندة القريبة بلا كابشن، رصيد الأفكار مقابل تاسك كامل، والاقتراحات المعلقة. ابدأ بها في أي سؤال عن (إيه الجديد / وضع الشغل) وبلّغ أحمد بكل ما يحتاج انتباهه دون أن يسأل.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    async run() { const snap = await liveSnapshot(); return { attention: attentionLines(snap), ...snap }; },
  },
  {
    name: "marketing_overview",
    mode: "read",
    description: "ملخص سريع لحالة سيستم التسويق: عدد التاسكات حسب الحالة، المتأخر، مواد تنتظر مراجعة، وجدول النشر القادم.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    async run() {
      const sql = getSql();
      const [items, overdue, publishing] = await Promise.all([
        sql<{ status: string; n: string }[]>`
          select i.status, count(*)::text as n from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
          where t.is_deleted=false group by i.status order by i.status`,
        sql<{ n: string }[]>`
          select count(*)::text as n from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
          where t.is_deleted=false and i.status in ('in_progress','revision','editing') and i.due_on < current_date`,
        sql<{ status: string; n: string }[]>`
          select status, count(*)::text as n from marketing.publish_schedule where publish_date >= current_date group by status order by status`,
      ]);
      return {
        today: new Date().toISOString().slice(0, 10),
        itemsByStatus: Object.fromEntries(items.map((r) => [r.status, Number(r.n)])),
        overdueItems: Number(overdue[0]?.n || 0),
        upcomingPublishingByStatus: Object.fromEntries(publishing.map((r) => [r.status, Number(r.n)])),
      };
    },
  },
  {
    name: "list_work_items",
    mode: "read",
    description: "قائمة بنود التاسكات (الأفكار المسندة للمنفذين) مع المنفذ والحالة وموعد التسليم. فلاتر اختيارية: الحالة، متأخر فقط، مدى تواريخ التسليم.",
    input_schema: {
      type: "object",
      properties: {
        status: { type: "string", enum: TASK_STATUS },
        overdue_only: { type: "boolean" },
        due_from: { type: "string", description: "YYYY-MM-DD" },
        due_to: { type: "string", description: "YYYY-MM-DD" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    async run(input) {
      const sql = getSql();
      const status = TASK_STATUS.includes(String(input.status)) ? String(input.status) : null;
      const from = dateOrNull(input.due_from), to = dateOrNull(input.due_to), overdue = input.overdue_only === true;
      const rows = await sql<any[]>`
        select t.task_no, t.name as task_name, i.id::text as item_id, i.idea_name, i.media_kind, i.status, i.due_on, u.full_name as assignee, i.review_note
        from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id join core.users u on u.id=i.assigned_to
        where t.is_deleted=false
          and (${status}::text is null or i.status=${status})
          and (${overdue}::boolean = false or (i.status in ('in_progress','revision','editing') and i.due_on < current_date))
          and (${from}::date is null or i.due_on >= ${from}::date)
          and (${to}::date is null or i.due_on <= ${to}::date)
        order by i.due_on asc nulls last, t.task_no limit ${limitOf(input.limit)}`;
      return rows.map((r) => ({ ...r, due_on: day(r.due_on) }));
    },
  },
  {
    name: "list_plans",
    mode: "read",
    description: "الأجندات والحملات (plans) مع عدد الأفكار فيها ونطاق تواريخ النشر.",
    input_schema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["agenda", "campaign"] }, limit: { type: "integer", minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
    async run(input) {
      const sql = getSql();
      const kind = input.kind === "agenda" || input.kind === "campaign" ? String(input.kind) : null;
      const rows = await sql<any[]>`
        select p.id::text as plan_id, p.plan_no, p.kind, p.name, p.activated_at is not null as activated,
               count(l.id) filter (where l.is_deleted=false)::int as ideas,
               min(l.scheduled_on) filter (where l.is_deleted=false) as first_date,
               max(l.scheduled_on) filter (where l.is_deleted=false) as last_date
        from marketing.work_plans p left join marketing.work_plan_items l on l.plan_id=p.id
        where p.is_deleted=false and (${kind}::text is null or p.kind=${kind})
        group by p.id order by p.created_at desc limit ${limitOf(input.limit, 20, 50)}`;
      return rows.map((r) => ({ ...r, first_date: day(r.first_date), last_date: day(r.last_date) }));
    },
  },
  {
    name: "get_plan_schedule",
    mode: "read",
    description: "تفاصيل أجندة أو حملة: كل فكرة وتاريخ نشرها ونوع المنشور والكابشن والهاشتاجات وحالة الفكرة.",
    input_schema: { type: "object", properties: { plan_no: { type: "string" } }, required: ["plan_no"], additionalProperties: false },
    async run(input) {
      const sql = getSql();
      const planNo = String(input.plan_no || "").trim().slice(0, 40);
      const rows = await sql<any[]>`
        select p.plan_no, p.kind, p.name as plan_name, l.scheduled_on, i.idea_name, i.status as item_status, pt.name as post_type, pl.name as platform,
               l.caption, l.hashtags
        from marketing.work_plans p join marketing.work_plan_items l on l.plan_id=p.id and l.is_deleted=false
        join marketing.work_items i on i.id=l.product_id
        left join marketing.platform_post_types pt on pt.id=l.post_type_id left join marketing.platforms pl on pl.id=pt.platform_id
        where p.plan_no=${planNo} and p.is_deleted=false order by l.scheduled_on asc, i.idea_name limit 200`;
      return rows.map((r) => ({ ...r, scheduled_on: day(r.scheduled_on), caption: String(r.caption || "").slice(0, 600) }));
    },
  },
  {
    name: "publishing_queue",
    mode: "read",
    description: "جدول النشر: المنشورات المجدولة بحالتها (waiting/published/failed…) والمنصة والتاريخ. فلاتر اختيارية.",
    input_schema: {
      type: "object",
      properties: { from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" }, status: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
    async run(input) {
      const sql = getSql();
      const from = dateOrNull(input.from), to = dateOrNull(input.to), status = String(input.status || "").trim().slice(0, 30) || null;
      const rows = await sql<any[]>`
        select s.publish_date, s.status, s.source_type, pl.name as platform, pt.name as post_type, s.caption, s.published_at
        from marketing.publish_schedule s left join marketing.platforms pl on pl.id=s.platform_id left join marketing.platform_post_types pt on pt.id=s.post_type_id
        where (${from}::date is null or s.publish_date >= ${from}::date) and (${to}::date is null or s.publish_date <= ${to}::date)
          and (${status}::text is null or s.status=${status})
          and (${from}::date is not null or s.publish_date >= current_date - 7)
        order by s.publish_date asc, pl.name limit ${limitOf(input.limit)}`;
      return rows.map((r) => ({ ...r, publish_date: day(r.publish_date), caption: String(r.caption || "").slice(0, 300) }));
    },
  },
  {
    name: "publish_readiness",
    mode: "read",
    description: "جاهزية النشر (قراءة فقط): لكل منشور في الأيام الجاية يفحص الكابشن والهاشتاج والملف النهائي والتجهيز والموعد وساعات النشر والفشل، ويرجع قائمة مشاكل لكل منشور. لا يغيّر شيئًا. الافتراضي من اليوم لـ3 أيام قدّام.",
    input_schema: {
      type: "object",
      properties: { from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" }, only_problems: { type: "boolean" }, limit: { type: "integer", minimum: 1, maximum: 200 } },
      additionalProperties: false,
    },
    async run(input) {
      const brief = await publishBrief({ from: input.from, to: input.to, limit: limitOf(input.limit, 120, 200) });
      const rows = input.only_problems ? brief.rows.filter((o) => !o.ok) : brief.rows;
      return { checked: brief.checked, published: brief.published, problems: brief.problems, rows };
    },
  },
  {
    name: "strategy_overview",
    mode: "read",
    description: "قراءة من سيستم الاستراتيجية: ملخص الخطة والأجندات وحالة الجدولة (قراءة فقط).",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    async run() { return strategyRead("overview"); },
  },
  {
    name: "strategy_agenda",
    mode: "read",
    description: "قراءة من سيستم الاستراتيجية: أفكار وتواريخ أجندة نشر محددة (قراءة فقط).",
    input_schema: { type: "object", properties: { agenda_id: { type: "string" } }, required: ["agenda_id"], additionalProperties: false },
    async run(input) { return strategyRead("agenda", { agendaId: String(input.agenda_id || "").slice(0, 120) }); },
  },
];

AGENT_TOOLS.push(...OBSERVE_TOOLS);

AGENT_TOOLS.push(
  {
    name: "knowledge_get",
    mode: "read",
    description: "اقرأ قسمًا من مكتبة معرفة MZJ قبل العمل: brand_context (البراند والقواعد الدائمة)، ideas_generation (توليد أفكار من الملهمات)، captions (الكابشن والهاشتاج)، agenda_platform_fit (اختيار المنصات)، content_review (مراجعة المحتوى)، creative_brief (البريفات الإبداعية). مرّر key فقط، أو بدون key لقائمة الأقسام.",
    input_schema: { type: "object", properties: { key: { type: "string" } }, additionalProperties: false },
    async run(input) {
      const key = String(input.key || "").trim();
      if (!key) return { sections: await listKnowledge() };
      const row = await getKnowledge(key.slice(0, 60));
      return row ? { key: row.key, title: row.title, body: row.body } : { error: "قسم غير موجود", sections: await listKnowledge() };
    },
  },
  {
    name: "inspirations_list",
    mode: "read",
    description: "الملهمات من سيستم الاستراتيجية (قراءة فقط). الحالة الافتراضية «جديد»؛ أو «تم التوليد» أو «مؤرشف».",
    input_schema: { type: "object", properties: { status: { type: "string", enum: ["جديد", "تم التوليد", "مؤرشف"] } }, additionalProperties: false },
    async run(input) { return strategyRead("inspirations", input.status ? { status: String(input.status) } : {}); },
  },
  {
    name: "idea_stock",
    mode: "read",
    description: "رصيد الأفكار المعتمدة التي لم تُستخدم في كل تصنيف (بيعي قسط/كاش، براند، مواصفات، ويب سايت) مع عدد الفيديو والصور، مقابل المطلوب لكل تكليف: 9 أفكار (4 فيديو و5 صور). قراءة فقط.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    async run() { return strategyRead("idea_stock", {}); },
  },
  {
    name: "existing_ideas",
    mode: "read",
    description: "الأفكار الموجودة في الاستراتيجية (كود، عنوان، نوع، تصنيف، حالة مراجعة) لتجنب التكرار ولمعرفة آخر كود MZJ. فلاتر اختيارية: category، query (جزء من العنوان)، limit.",
    input_schema: { type: "object", properties: { category: { type: "string" }, query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 150 } }, additionalProperties: false },
    async run(input) {
      const params: Record<string, unknown> = {};
      if (input.category) params.category = String(input.category).slice(0, 60);
      if (input.query) params.query = String(input.query).slice(0, 60);
      if (input.limit) params.limit = Math.max(1, Math.min(150, Math.floor(Number(input.limit) || 100)));
      return strategyRead("ideas", params);
    },
  },
);

AGENT_TOOLS.push({
  name: "propose_action",
  mode: "propose",
  description: "أضف اقتراحًا إلى صندوق موافقات المالك (لا ينفَّذ شيء). استخدمه لملاحظة مراجعة، اقتراح كابشن، تنبيه تأخير، اقتراح منصات، أو تنبيه استوك. ممنوع وضع أي تاريخ كحقل. اكتب المشكلة والاقتراح بنص عربي مختصر.",
  input_schema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: PROPOSAL_KINDS.filter((k) => k !== "experience_suggestion") },
      title: { type: "string", description: "عنوان قصير" },
      body: { type: "string", description: "التفاصيل والاقتراح" },
      target_ref: { type: "string", description: "كود التاسك أو الأجندة مثل TSK-000224-01 (اختياري)" },
      idea: {
        type: "object",
        description: "مطلوب فقط لنوع idea_suggestion: الفكرة كاملة بحقول منظمة. عند موافقة المالك تُرفع لأفكار الاستراتيجية معتمدة وجاهزة للتكليف. ممنوع أي تاريخ أو منفذ أو كود (الكود يُعطى تلقائيًا).",
        properties: {
          type: { type: "string", enum: ["image", "video"] },
          marketingCategory: { type: "string", enum: ["تعريفي - بالبراند", "تعريفي - بالويب سايت", "تعريفي - مواصفات السيارات", "بيعي - قسط", "بيعي - كاش"] },
          title: { type: "string", description: "عنوان محدد ≤ 60 حرفًا بلا مبالغة" },
          imageCount: { type: "integer", minimum: 1, maximum: 24, description: "للصور فقط، ولازم يساوي عدد imageSlides" },
          imageSlides: {
            type: "array", minItems: 1, maxItems: 24,
            description: "لفكرة الصور فقط: بلوك لكل صورة بترتيبها. كل صورة لها التصميم والنص والتصور البصري الخاص بها، ولا تُجمع كل الصور في screenText الرئيسي.",
            items: { type: "object", additionalProperties: false, required: ["screenText", "visualDescription"], properties: {
              title: { type: "string", description: "اسم الصورة مثل: الغلاف / المعلومة / الخاتمة" },
              screenText: { type: "string", description: "النص النهائي على هذه الصورة" },
              visualDescription: { type: "string", description: "التصور البصري لهذه الصورة" },
              supportingText: { type: "string", description: "النص المساند" },
              notes: { type: "string", description: "ملاحظات هذه الصورة" },
            } },
          },
          scenes: {
            type: "array", minItems: 1, maxItems: 30,
            description: "لفكرة الفيديو فقط: مشهد لكل لقطة بترتيبها، مع الصوت والكاميرا والنص لكل مشهد.",
            items: { type: "object", additionalProperties: false, required: ["visual", "voiceOver", "screenText", "camera", "sound", "transition"], properties: {
              title: { type: "string" }, goal: { type: "string" }, location: { type: "string" },
              visual: { type: "string", description: "المشهد: ماذا يظهر" }, voiceOver: { type: "string", description: "الفويس أوفر بلهجة سعودية، أو «بدون»" },
              screenText: { type: "string", description: "نص الشاشة، أو «بدون»" }, camera: { type: "string", description: "حركة/زاوية الكاميرا" }, sound: { type: "string", description: "الصوت/الموسيقى" }, transition: { type: "string", description: "الانتقال للمشهد التالي" },
              startSecond: { type: "number" }, endSecond: { type: "number" },
            } },
          },
          captionsByPlatform: { type: "object", description: "كابشن لكل منصة (facebook/instagram/tiktok/snapchat) بلهجة سعودية", additionalProperties: { type: "string" } },
          hashtagsByPlatform: { type: "object", description: "هاشتاجات لكل منصة", additionalProperties: { type: "string" } },
          hook: { type: "string", description: "هوك 50–150 حرفًا بلهجة سعودية" },
          audienceAndGoal: { type: "string", description: "الجمهور والهدف 100–300 حرف" },
          message: { type: "string", description: "الرسالة الأساسية" },
          creativeTreatment: { type: "string", description: "المعالجة البصرية والتصميم" },
          visualDescription: { type: "string" },
          screenText: { type: "string", description: "النص على الشاشة/المساند" },
          script: { type: "string", description: "للفيديو: السكربت والفويس أوفر بلهجة سعودية" },
          productionNotes: { type: "string", description: "تنبيهات التنفيذ" },
          shootingAssets: { type: "string", description: "مطلوبات التصوير: المواقع والسيارات والأشخاص والأدوات (للفيديو خصوصًا)" },
          qualityNotes: { type: "string" },
          executionMethod: { type: "string", description: "مثل: تصوير حقيقي + تصميم بالهوية" },
          category: { type: "string" },
          platforms: { type: "array", items: { type: "string", enum: ["facebook", "instagram", "tiktok", "snapchat"] } },
          publishPlan: {
            type: "array", minItems: 1, maxItems: 8,
            description: "إلزامي: لكل منصة تُبنى لها الفكرة نوع النشر والمقاس بالنسبة فقط. فيديو 9:16 = facebook/instagram/tiktok/snapchat/youtube (Shorts) وx، فيديو 16:9 = linkedin/google، صورة 4:5 = facebook/instagram/x، صورة 9:16 = tiktok/snapchat، صورة 1:1 = linkedin/google، ويوتيوب بلا صور. الفيديو له مقاس واحد لكل المنصات؛ الصور قد يكون لها أكثر من مقاس.",
            items: { type: "object", additionalProperties: false, required: ["platform", "postType", "ratio"], properties: {
              platform: { type: "string", enum: ["facebook", "instagram", "tiktok", "snapchat", "x", "linkedin", "youtube", "google"] },
              postType: { type: "string", description: "ريل، Shorts، Spotlight، فيديو، بوست صور، ستوري، بوست" },
              ratio: { type: "string", enum: ["9:16", "16:9", "4:5", "1:1"] },
            } },
          },
        },
        required: ["type", "marketingCategory", "title"],
        additionalProperties: false,
      },
    },
    required: ["title", "body"],
    additionalProperties: false,
  },
  async run(input) { return createProposal(input); },
});

AGENT_TOOLS.push({
  name: "platform_results",
  mode: "read",
  description: "نتائج المنشورات من نفس بيانات تبويب «النتائج» لكل منصة (منشورات، مشاهدات، وصول، تفاعل، حفظ، ليدات CRM ومبيعات) ومقارنة حسب المنصة ونوع النشر والتصنيف ويوم الأسبوع، وأفضل المنشورات، وقائمة بما هو غير متاح. قراءة فقط. لو منصة بلا بيانات يقول لك ذلك صراحة: لا تخمّن أرقامًا ولا تعتبرها أداءً ضعيفًا.",
  input_schema: { type: "object", properties: { source_type: { type: "string", enum: ["agenda", "campaign"] }, source_id: { type: "string", description: "معرّف الأجندة أو الحملة (اختياري؛ بدونه آخر المصادر)" }, limit_sources: { type: "integer", minimum: 1, maximum: 6 } }, additionalProperties: false },
  async run(input) {
    return platformResults({ sourceType: input.source_type ? String(input.source_type) : undefined, sourceId: input.source_id ? String(input.source_id) : undefined, limitSources: Number(input.limit_sources) || 3 });
  },
});

export function toolDefinitions() {
  return AGENT_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
}

AGENT_TOOLS.push({
  name: "submit_task_draft",
  mode: "propose",
  description: "أرسل مسودة تكليفات شهر (4 × 9 أفكار) لمراجعة المالك: يبني الجدول بالقواعد ويضيف اقتراحًا في صندوق الموافقات ويبعت إشعارًا. لا ينشئ تاسكًا ولا أجندة ولا حملة، ولا يغيّر أي تاريخ. استخدمه لما يطلب المالك «اعمل أجندة وحملة شهر كذا»، بعد ما تراجع الجدول بـ propose_task_plan. لو الأفكار ناقصة يرجّع السبب ولا يرسل شيئًا.",
  input_schema: {
    type: "object",
    properties: { year: { type: "integer", minimum: 2026, maximum: 2040 }, month: { type: "integer", minimum: 1, maximum: 12, description: "رقم شهر الأجندة (شهر العمل)" } },
    required: ["year", "month"],
    additionalProperties: false,
  },
  async run(input) {
    return submitTaskDraft(Number(input.year), Number(input.month), true);
  },
});

AGENT_TOOLS.push({
  name: "request_idea_batch",
  mode: "propose",
  description: "سجّل طلب توليد أفكار لتصنيف واحد (حتى 9 أفكار). لا يكتب أفكارًا في الشات: الأفكار تُكتب في الخلفية بواحدة كل دقيقة تقريبًا وتنزل في صندوق موافقات أحمد، ومزيج كل 9 (3 فيديو 9:16 + فيديو 16:9 + 4 صور رأسية + صورة 1:1) يُضبط بالكود. للطلب «36 فكرة» استدعِه 4 مرات (تصنيف لكل استدعاء). السنة اختيارية.",
  input_schema: {
    type: "object",
    properties: {
      category: { type: "string", enum: [...JOB_CATEGORIES] },
      month: { type: "integer", minimum: 1, maximum: 12, description: "رقم شهر الأجندة" },
      year: { type: "integer", minimum: 2026, maximum: 2040 },
      count: { type: "integer", minimum: 1, maximum: 9, description: "العدد (الافتراضي 9)" },
    },
    required: ["category", "month"],
    additionalProperties: false,
  },
  async run(input) {
    return queueIdeaJob({ category: String(input.category || ""), month: Number(input.month), year: input.year ? Number(input.year) : undefined, count: input.count ? Number(input.count) : undefined });
  },
});

AGENT_TOOLS.push({
  name: "idea_jobs_status",
  mode: "read",
  description: "حالة طلبات توليد الأفكار في الخلفية (كم فكرة نزلت من كام، وعناوينها، وآخر خطأ لو توقف الطلب). استخدمه لما يسأل أحمد «وصلنا فين».",
  input_schema: { type: "object", properties: {}, additionalProperties: false },
  async run() { return ideaJobsStatus(); },
});
