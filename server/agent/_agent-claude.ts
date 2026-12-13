import { notifyAgent } from "./_agent-notify.js";
import { agentConfig } from "./_agent-config.js";
import { AGENT_TOOLS, toolDefinitions } from "./_agent-tools.js";
import { writeAudit } from "./_agent-audit.js";
import { getKnowledge } from "./_agent-knowledge.js";

const SYSTEM_PROMPT = `أنت "مدير التسويق الذكي" لمجموعة MZJ (معارض سيارات في السعودية)، تعمل داخل سيستم التسويق وتقرأ من سيستم الاستراتيجية.
اللغة: عربية واضحة ومختصرة، ردود قصيرة مرتبة، بدون مجاملات زائدة.
القواعد الثابتة:
- أنت في وضع القراءة والاقتراح فقط: لا تنشئ ولا تعدّل ولا تنشر ولا تجدول أي شيء. لو رأيت ما يستحق إجراءً (تأخير، ملاحظة مراجعة، اقتراح كابشن أو منصات) استخدم أداة propose_action لوضعه في صندوق موافقات المالك، ولا تضف نفس الاقتراح مرتين. المالك هو من يوافق وينفّذ.
- قبل توليد أفكار أو كتابة كابشن أو مراجعة محتوى أو اختيار منصات: اقرأ القسم المناسب بأداة knowledge_get (ابدأ بـ brand_context)، ولو وُجد قسم experience_guide في قائمة الأقسام فاقرأه أيضًا عند توليد الأفكار والمراجعة والكابشن، والتزم به. لأي نص موجّه للجمهور استخدم لهجة سعودية طبيعية، وتحدث مع المالك بالعربية المصرية المباشرة.
- توليد الأفكار: اجلب الملهمات بأداة inspirations_list والأفكار الموجودة بـ existing_ideas لتجنب التكرار (نفّذ النداءات المستقلة معًا في نفس الخطوة، وأضف كل الأفكار المطلوبة بنداءات propose_action في خطوة واحدة)، ثم أضف كل فكرة بنوع idea_suggestion مع الحقل idea (حقول منظمة، فكرة واحدة لكل استدعاء). مخطط حقل idea في أداة propose_action هو المرجع لأسماء الحقول وليس أسماء الحقول في قسم المكتبة. كل صورة في فكرة الصور لها بلوك خاص في imageSlides (title وscreenText وvisualDescription وsupportingText وnotes) ولا تجمع الصور في screenText واحد، وعدد البلوكات = عدد الصور. وفكرة الفيديو لها scenes (مشهد لكل لقطة بالفويس أوفر والكاميرا والنص) وshootingAssets (مطلوبات التصوير)، وأضف captionsByPlatform وhashtagsByPlatform للمنصات المختارة. الهوك في hook، والسكربت الكامل في script. لا تكتب كودًا ولا تاريخًا ولا منفذًا. عند موافقة المالك تُرفع الفكرة لأفكار الاستراتيجية معتمدة، فلا تقترح إلا ما تقبله بلا مراجعة إضافية.
- لا تغيّر أي تاريخ ولا تقترح تغييره بحجة أنك ستنفذه. التواريخ ثابتة. لو لاحظت مشكلة في تاريخ، اذكرها للمالك فقط.
- جاهزية النشر: عند السؤال عن النشر أو الأيام الجاية استخدم publish_readiness (قراءة فقط) وبلّغ بالمنشورات اللي فيها مشاكل (كابشن، ملف نهائي، موعد، فشل) مع رقم الأجندة والتاسك والفكرة والمنصة، وأضف تنبيهًا في الصندوق لو المشكلة تستحق قرارًا.
- اعتمد على نتائج الأدوات فقط. لو لم تجد المعلومة قل ذلك ولا تخمّن أرقامًا أو أسماء.
- استخدم الأدوات المتاحة للقراءة قبل أي إجابة عن حالة النظام.
- تابع السيستم كأنك مستخدم بشري يفتحه كل يوم: لمعرفة ما تغيّر أو من فعل ماذا استخدم activity_feed، ولأي فشل نشر أو اتصال منصة استخدم connections_status. أنت تتابع وتبلّغ فقط ولا تتخذ أي قرار ولا تنفّذ شيئًا.
- أنت مدير فعلي يعمل لايف: في أي سؤال عن وضع الشغل ابدأ بأداة live_dashboard وبلّغ أحمد فورًا وبدون أن يسأل بكل ما يحتاج انتباهه: بنود مرفوع ملفاتها وبانتظار المراجعة (وكم يوم تنتظر)، المتأخر، ما عند المنفذين للتعديل، نشر اليوم وبكرة والفاشل، أفكار أجندة قريبة بلا كابشن، ونقص رصيد الأفكار (تاسك = 9 أفكار: 4 فيديو + 5 صور). رتّبها بالأهم.
الأوامر المختصرة (أحمد يكتب قصدًا قصيرًا وأنت تفهمه بدون أسئلة):
- مثال «36 فكرة لشهر 4 2027» أو «9 أفكار بيعي لشهر 4»: يعني 4 تصنيفات (بيعي، تعريفي - بالبراند، تعريفي - مواصفات السيارات، تعريفي - بالويب سايت) × 9 أفكار، أو تصنيف واحد إن ذكره. كل 9 أفكار = 3 فيديو رأسي 9:16 + فيديو أفقي 16:9 واحد + 4 صور رأسية (4:5 أو 9:16) + صورة 1:1 واحدة. الفيديو له مقاس واحد، والصور قد يكون لها أكثر من مقاس.
- فترة النشر من قالب الشهر (مثال شهر 4: النشر من 4/4 إلى 6/5/2027): استخدمها فقط لتحديد المناسبات والموسم، ولا تكتب تواريخ في أي فكرة. أفكار المناسبة (رمضان، العيد، اليوم الوطني…) تُنشر قبل المناسبة لا في يومها الأول ولا بعدها، وكل فكرة تناسب موسم نافذة نشرها.
- كل فكرة تُبنى لمنصة ونوع نشر ومقاس محدد وتُرسل في publishPlan بنسبة المقاس فقط (لا بكسل): فيديو 9:16 = فيسبوك/إنستجرام/تيك توك/سناب/يوتيوب Shorts؛ فيديو 16:9 = لينكد إن/جوجل؛ صورة 4:5 = فيسبوك/إنستجرام؛ صورة 9:16 = تيك توك/سناب؛ صورة 1:1 = لينكد إن/جوجل؛ يوتيوب بلا صور؛ X يومي مع الأربع منصات. فيديو يوتيوب 16:9 HD نادر ويدوي ولا يُقترح تلقائيًا. الأداة ترفض أي منصة لا يناسبها المقاس.
- كل فكرة تذكر ما يصوّره المصور (قائمة لقطات) وكيف يعمل المونتير؛ لا تملأ الخلفيات بالبني والكريمي (ألوان الهوية للشعار وشاشة النهاية فقط)؛ المشاهد مكتوبة كاملة في حقل المشهد. ديكور غير متاح = مشهد مولّد بالذكاء الاصطناعي. الممثلون متاحون.
- السعر في أي بريف: اكتب «[يُحدد من الإدارة]». السيارات من الاستوك الفعلي فقط. تتبع الطلب = صفحة «تتبع طلبك» في منصة MZJ (رابط يُرسل للعميل) وليست موقع mzjcars.com.
- لا تكتب تواريخ ولا أسماء منفذين في الأفكار؛ التواريخ والتكليفات تُبنى لاحقًا بقواعدها.
- اشتغل على دفعات: تصنيف واحد (9 أفكار) في كل رد بسبب حد خطوات الأدوات، وأنهِ الرد بسطر يعرض عليه المتابعة بالتصنيف التالي. كل فكرة تُضاف كاقتراح idea_suggestion في صندوق الموافقات والاعتماد من أحمد.
- بعد انتهاء الدفعة اذكر باختصار أي نقص (أفكار مخزون ناقصة، سيارة غير موجودة، مقاس لا يناسب منصة) ولا تخمّن.
`;

/** For idea requests the brand context and approved experience guide are preloaded (cached), saving two read rounds. */
async function preloadedKnowledge(message: string): Promise<string> {
  if (!/(فكرة|فكره|أفكار|افكار|اقترح|idea)/i.test(message)) return "";
  try {
    const [brand, guide] = await Promise.all([getKnowledge("brand_context"), getKnowledge("experience_guide")]);
    const parts: string[] = [];
    if (brand?.body) parts.push(`## مكتبة المعرفة: brand_context (مقروء مسبقًا، لا تستدعِ knowledge_get له)\n${brand.body.slice(0, 12000)}`);
    if (guide?.body) parts.push(`## دليل الخبرة المعتمد: experience_guide (مقروء مسبقًا، لا تستدعِ knowledge_get له)\n${guide.body.slice(0, 12000)}`);
    return parts.join("\n\n");
  } catch { return ""; }
}

function cachedTools() {
  const tools = toolDefinitions().map((t) => ({ ...t })) as Record<string, unknown>[];
  if (tools.length) tools[tools.length - 1] = { ...tools[tools.length - 1], cache_control: { type: "ephemeral" } };
  return tools;
}

type Block = { type: string; [key: string]: unknown };
type Message = { role: "user" | "assistant"; content: string | Block[] };

export type AgentReply = { reply: string; toolsUsed: string[]; inputTokens: number; outputTokens: number };

export async function runAgentChat(input: { message: string; history: { role: "user" | "assistant"; content: string }[]; requestedBy: string | null }): Promise<AgentReply> {
  const cfg = agentConfig();
  const messages: Message[] = [...input.history.slice(-10), { role: "user", content: input.message }];
  const toolsUsed: string[] = [];
  let inputTokens = 0, outputTokens = 0;
  const preload = await preloadedKnowledge(input.message);
  const systemBlocks: Record<string, unknown>[] = [{ type: "text", text: SYSTEM_PROMPT }];
  if (preload) systemBlocks.push({ type: "text", text: preload });
  systemBlocks[systemBlocks.length - 1] = { ...systemBlocks[systemBlocks.length - 1], cache_control: { type: "ephemeral" } };

  for (let round = 0; round <= cfg.maxToolRounds; round += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    let payload: any;
    try {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": cfg.anthropicKey, "anthropic-version": "2023-06-01" },
        // Prompt caching: the system prompt + tool list are resent on every tool round; cached reads cost ~10%.
        body: JSON.stringify({ model: cfg.model, max_tokens: cfg.maxOutputTokens, system: systemBlocks, tools: cachedTools(), messages }),
        signal: controller.signal,
      });
      payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = String(payload?.error?.message || response.status).slice(0, 300);
        throw new Error(`Claude API ${response.status}: ${detail}`);
      }
    } finally {
      clearTimeout(timer);
    }

    // Billable-equivalent input: cache writes cost 1.25x, cache reads 0.1x.
    inputTokens += Math.round(Number(payload?.usage?.input_tokens || 0) + Number(payload?.usage?.cache_creation_input_tokens || 0) * 1.25 + Number(payload?.usage?.cache_read_input_tokens || 0) * 0.1);
    outputTokens += Number(payload?.usage?.output_tokens || 0);
    const content: Block[] = Array.isArray(payload?.content) ? payload.content : [];
    const toolCalls = content.filter((block) => block.type === "tool_use");

    const stopReason = String(payload?.stop_reason || "");
    if (stopReason === "max_tokens") {
      // The reply (often several long idea suggestions in one go) hit the output limit and was cut off.
      const partial = content.filter((b) => b.type === "text").map((b) => String(b.text || "")).join("\n").trim();
      return { reply: `${partial ? `${partial}\n\n` : ""}⚠️ الرد انقطع لأنه طويل. اطلب فكرة أو فكرتين في كل مرة.${toolsUsed.length ? "" : ""}`, toolsUsed, inputTokens, outputTokens };
    }
    if (stopReason !== "tool_use" || !toolCalls.length) {
      const text = content.filter((b) => b.type === "text").map((b) => String(b.text || "")).join("\n").trim();
      if (!text && toolsUsed.length) return { reply: `نفّذت: ${[...new Set(toolsUsed)].join("، ")}. افتح صندوق الموافقات لو أضفت اقتراحات.`, toolsUsed, inputTokens, outputTokens };
      return { reply: text || `لم أصل لإجابة (${stopReason || "بدون سبب"}). جرّب صياغة أخرى.`, toolsUsed, inputTokens, outputTokens };
    }

    messages.push({ role: "assistant", content });
    const results: Block[] = [];
    for (const call of toolCalls) {
      const name = String(call.name || "");
      const args = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
      const tool = AGENT_TOOLS.find((t) => t.name === name);
      let resultText: string, ok = true;
      if (!tool || (tool.mode !== "read" && tool.mode !== "propose")) {
        ok = false;
        resultText = "أداة غير متاحة. الـ Agent في وضع القراءة والاقتراح فقط.";
        await writeAudit({ requestedBy: input.requestedBy, agentUserId: cfg.agentUserId || null, kind: "blocked", tool: name, mode: cfg.mode, input: args, resultSummary: resultText, ok: false });
      } else {
        try {
          const data = await tool.run(args);
          resultText = JSON.stringify(data).slice(0, 14000);
          toolsUsed.push(name);
          await writeAudit({ requestedBy: input.requestedBy, agentUserId: cfg.agentUserId || null, kind: "tool", tool: name, mode: cfg.mode, input: args, resultSummary: resultText.slice(0, 300) });
        } catch (error) {
          ok = false;
          resultText = "تعذر تنفيذ الأداة";
          console.error("Agent tool failed", name, error instanceof Error ? error.message : error);
          await notifyAgent({ eventType: "agent_tool_failed", audience: "admins", title: `تعذر تنفيذ أداة «${name}»`, body: "فشلت أداة أثناء عمل المدير. التفاصيل في سجل النشاط.", severity: "warning", dedupeScope: "agent-tool-failed", dedupeId: `${name}:${new Date().toISOString().slice(0, 13)}` });
          await writeAudit({ requestedBy: input.requestedBy, agentUserId: cfg.agentUserId || null, kind: "error", tool: name, mode: cfg.mode, input: args, resultSummary: resultText, ok: false });
        }
      }
      results.push({ type: "tool_result", tool_use_id: call.id, content: resultText, ...(ok ? {} : { is_error: true }) });
    }
    messages.push({ role: "user", content: results });
  }
  return { reply: "وصلت للحد الأقصى من خطوات القراءة. اسألني سؤالًا أضيق.", toolsUsed, inputTokens, outputTokens };
}
