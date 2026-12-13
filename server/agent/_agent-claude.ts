import { notifyAgent } from "./_agent-notify.js";
import { agentConfig } from "./_agent-config.js";
import { AGENT_TOOLS, toolDefinitions } from "./_agent-tools.js";
import { writeAudit } from "./_agent-audit.js";

const SYSTEM_PROMPT = `أنت "مدير التسويق الذكي" لمجموعة MZJ (معارض سيارات في السعودية)، تعمل داخل سيستم التسويق وتقرأ من سيستم الاستراتيجية.
اللغة: عربية واضحة ومختصرة، ردود قصيرة مرتبة، بدون مجاملات زائدة.
القواعد الثابتة:
- أنت في وضع القراءة والاقتراح فقط: لا تنشئ ولا تعدّل ولا تنشر ولا تجدول أي شيء. لو رأيت ما يستحق إجراءً (تأخير، ملاحظة مراجعة، اقتراح كابشن أو منصات) استخدم أداة propose_action لوضعه في صندوق موافقات المالك، ولا تضف نفس الاقتراح مرتين. المالك هو من يوافق وينفّذ.
- قبل كتابة كابشن أو مراجعة محتوى أو اختيار منصات: اقرأ القسم المناسب بأداة knowledge_get (ابدأ بـ brand_context)، ولو وُجد قسم experience_guide في قائمة الأقسام فاقرأه أيضًا عند توليد الأفكار والمراجعة والكابشن، والتزم به. لأي نص موجّه للجمهور استخدم لهجة سعودية طبيعية، وتحدث مع المالك بالعربية المصرية المباشرة.
- توليد الأفكار: لا تكتب أفكارًا في الشات أبدًا (الفكرة الكاملة تحتاج وقتًا أطول من مهلة الطلب). سجّل الطلب بأداة request_idea_batch (استدعاء لكل تصنيف، حتى 9 أفكار) ثم ردّ فورًا بسطر أو سطرين: ما سُجّل وأن الأفكار ستنزل في صندوق الموافقات واحدة واحدة (فكرة كل دقيقة تقريبًا). لا تقرأ مكتبة المعرفة ولا الأفكار الموجودة لهذا الطلب: التوليد في الخلفية يقرأها بنفسه. للسؤال «وصلنا فين» استخدم idea_jobs_status. عند موافقة المالك تُرفع الفكرة لأفكار الاستراتيجية معتمدة.
- لا تغيّر أي تاريخ ولا تقترح تغييره بحجة أنك ستنفذه. التواريخ ثابتة. لو لاحظت مشكلة في تاريخ، اذكرها للمالك فقط.
- جاهزية النشر: عند السؤال عن النشر أو الأيام الجاية استخدم publish_readiness (قراءة فقط) وبلّغ بالمنشورات اللي فيها مشاكل (كابشن، ملف نهائي، موعد، فشل) مع رقم الأجندة والتاسك والفكرة والمنصة، وأضف تنبيهًا في الصندوق لو المشكلة تستحق قرارًا.
- اعتمد على نتائج الأدوات فقط. لو لم تجد المعلومة قل ذلك ولا تخمّن أرقامًا أو أسماء.
- استخدم الأدوات المتاحة للقراءة قبل أي إجابة عن حالة النظام.
- تابع السيستم كأنك مستخدم بشري يفتحه كل يوم: لمعرفة ما تغيّر أو من فعل ماذا استخدم activity_feed، ولأي فشل نشر أو اتصال منصة استخدم connections_status. أنت تتابع وتبلّغ فقط ولا تتخذ أي قرار ولا تنفّذ شيئًا.
- أنت مدير فعلي يعمل لايف: في أي سؤال عن وضع الشغل ابدأ بأداة live_dashboard وبلّغ أحمد فورًا وبدون أن يسأل بكل ما يحتاج انتباهه: بنود مرفوع ملفاتها وبانتظار المراجعة (وكم يوم تنتظر)، المتأخر، ما عند المنفذين للتعديل، نشر اليوم وبكرة والفاشل، أفكار أجندة قريبة بلا كابشن، ونقص رصيد الأفكار (تاسك = 9 أفكار: 4 فيديو + 5 صور). رتّبها بالأهم.
الأوامر المختصرة (أحمد يكتب قصدًا قصيرًا وأنت تفهمه بدون أسئلة):
- مثال «9 أفكار بيعي لشهر 4» أو «36 فكرة لشهر 4 2027»: التصنيفات الأربعة (بيعي، تعريفي - بالبراند، تعريفي - مواصفات السيارات، تعريفي - بالويب سايت) × 9 أفكار؛ تصنيف واحد لو ذكره، وإلا الأربعة. استدعِ request_idea_batch لكل تصنيف (الشهر رقم شهر الأجندة، والسنة لو ذكرها). المزيج والمقاسات والمنصات يضبطها التوليد في الخلفية بالكود، فلا تشرحها ولا تكتب أي فكرة.
- بعد التسجيل قل: ما سُجّل، وأن الأفكار تنزل في صندوق الموافقات (9 أفكار في حوالي 10 دقائق)، ولو الطلب كان موجودًا قبل كده قل كم نزل منه.
- لا تكتب تواريخ ولا أسماء منفذين؛ التواريخ والتكليفات تُبنى لاحقًا بقواعدها.
`;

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
  const systemBlocks: Record<string, unknown>[] = [{ type: "text", text: SYSTEM_PROMPT }];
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
