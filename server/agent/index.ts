import { getSql } from "../_db.js";
import { notifyAgent } from "./_agent-notify.js";
import { suggestCars } from "./_agent-cars.js";
import { applyPlatformFit } from "./_agent-platformfit-run.js";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireUser } from "../_auth.js";
import { hasPermission } from "../_access-control.js";
import { agentConfig, modelPrice } from "./_agent-config.js";
import { chatCallsToday, recentAudit, tokenTotals, writeAudit } from "./_agent-audit.js";
import { runAgentChat } from "./_agent-claude.js";
import { approveExperience, experiencePlan, runExperienceBatch, synthesizeExperience } from "./_agent-experience.js";
import { getKnowledgeFull, listKnowledgeAdmin, resetKnowledge, saveKnowledge } from "./_agent-knowledge.js";
import { strategyRead } from "./_agent-strategy-client.js";
import { attentionLines, liveSnapshot } from "./_agent-live.js";
import { applyPublishFix } from "./_agent-publishfix.js";
import { missingLinks, publishBrief } from "./_agent-publish-brief.js";
import { riyadhToday } from "./_agent-live.js";
import { approveProposal, decideProposal, listProposals, pendingCount } from "./_agent-proposals.js";
import { taskPlanPreview } from "./_agent-taskplan-preview.js";
import { submitTaskDraft } from "./_agent-taskdraft-watch.js";
import { createNextTask } from "./_agent-taskcreate.js";
import { runAgendaChain } from "./_agent-agenda-chain.js";
import { applyCaptions } from "./_agent-captions.js";

function agentPermissionFor(request: VercelRequest) {
  if (request.method === "GET") return "marketing.agent.view";
  const b = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
  const a = String(b.action || "");
  if (a === "decide" || a === "platformfit_apply" || a === "captions_apply" || a === "fix_apply" || a === "suggest_cars" || a === "submit_taskdraft" || a === "taskdraft_step" || a === "agenda_chain") return "marketing.agent.decide";
  if (a.startsWith("experience_") || a === "knowledge_save" || a === "knowledge_reset") return "marketing.agent.train";
  return "marketing.agent.chat";
}

/** /api/agent — gated by marketing.agent.* (the owner passes everything). The exact permission per action is also enforced by the API gateway. */
export default async function handler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  const user = await requireUser(request, response);
  if (!user) return;
  const need = agentPermissionFor(request);
  if (!hasPermission(user, need)) return response.status(403).json({ ok: false, error: "ليس لديك صلاحية لهذه العملية" });
  const cfg = agentConfig();

  try {
    if (request.method === "GET") {
      const calls = await chatCallsToday().catch(() => 0);
      const pending = await pendingCount().catch(() => 0);
      const totals = await tokenTotals().catch(() => null);
      const price = modelPrice(cfg.model);
      const usd = (i: number, o: number) => Number(((i * price.input + o * price.output) / 1_000_000).toFixed(3));
      if (request.query.inbox === "1") {
        const status = String(request.query.status || "pending");
        const proposals = await listProposals(status).catch(() => []);
        return response.status(200).json({ ok: true, pending, proposals });
      }
      if (request.query.live === "1") {
        try { const snap = await liveSnapshot(); return response.status(200).json({ ...snap, attention: attentionLines(snap) }); }
        catch (error) { return response.status(200).json({ ok: false, error: error instanceof Error ? error.message : "تعذر قراءة اللوحة الحية" }); }
      }
      if (request.query.missing_links === "1") {
        try { const rows = await missingLinks(riyadhToday(), 7); return response.status(200).json({ ok: true, count: rows.length, rows }); }
        catch (error) { return response.status(200).json({ ok: false, error: error instanceof Error ? error.message : "تعذر قراءة الروابط الناقصة" }); }
      }
      if (request.query.brief === "1") {
        try {
          const raw = String(request.query.date || "").trim();
          const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : riyadhToday();
          return response.status(200).json({ ok: true, date, ...(await publishBrief({ from: date, to: date })) });
        } catch (error) { return response.status(200).json({ ok: false, error: error instanceof Error ? error.message : "تعذر قراءة بيان النشر" }); }
      }
      if (request.query.task_plan === "1") {
        try {
          return response.status(200).json(await taskPlanPreview({
            year: Number(request.query.year), month: Number(request.query.month), najiStart: String(request.query.naji || "").trim() || undefined,
          }));
        } catch (error) { return response.status(200).json({ ok: false, error: error instanceof Error ? error.message : "تعذر بناء جدول التكليفات" }); }
      }
      if (request.query.stock === "1") {
        try { return response.status(200).json(await strategyRead("idea_stock", {})); }
        catch (error) { return response.status(200).json({ ok: false, error: error instanceof Error ? error.message : "تعذر قراءة رصيد الأفكار" }); }
      }
      if (request.query.experience === "1") return response.status(200).json({ ok: true, ...(await experiencePlan()) });
      if (request.query.knowledge === "1") {
        const key = String(request.query.key || "").slice(0, 60);
        if (key) return response.status(200).json({ ok: true, section: await getKnowledgeFull(key) });
        return response.status(200).json({ ok: true, sections: await listKnowledgeAdmin() });
      }
      const audit = request.query.audit === "1" ? await recentAudit(20).catch(() => []) : undefined;
      return response.status(200).json({
        ok: true,
        mode: cfg.mode,
        configured: cfg.configured,
        strategyConfigured: cfg.strategyConfigured,
        agentUserConfigured: cfg.agentUserConfigured,
        model: cfg.model,
        pending,
        spendTodayUsd: totals ? usd(totals.dayIn, totals.dayOut) : null,
        spendMonthUsd: totals ? usd(totals.monthIn, totals.monthOut) : null,
        callsToday: calls,
        dailyCallLimit: cfg.dailyCallLimit,
        audit,
      });
    }

    if (request.method !== "POST") return response.status(405).json({ ok: false, error: "Method not allowed" });
    const rawBody = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
    if (rawBody.action === "decide") {
      try {
        const decision = String(rawBody.decision || "");
        const result = decision === "approve"
          ? await approveProposal(String(rawBody.id || ""), user.id)
          : await decideProposal(String(rawBody.id || ""), decision, user.id, String(rawBody.note || ""));
        {
          const ref = await getSql()<{ target_ref: string | null; title: string }[]>`select target_ref,title from marketing.agent_proposals where id=${String(rawBody.id || "")}::uuid`.then((r) => r[0]).catch(() => undefined);
          if (ref?.target_ref?.startsWith("taskdraft:")) {
            const label = decision === "approve" ? "تم اعتماد مسودة التكليفات" : decision === "changes" ? "طُلب تعديل على مسودة التكليفات" : decision === "reject" ? "رُفضت مسودة التكليفات" : "";
            if (label) await notifyAgent({ eventType: "agent_taskdraft_decided", title: `${label} (${ref.target_ref.slice(10)})`, body: decision === "approve" ? "يبدأ المدير بإنشاء التاسكات والأجندة والحملة من المسودة المعتمدة." : decision === "changes" ? String(rawBody.note || "").slice(0, 300) : "لن يُنشأ شيء من هذه المسودة.", severity: "info", entityType: "agent_taskdraft", entityId: String(rawBody.id || ""), dedupeScope: "agent-taskdraft-decided", dedupeId: `${rawBody.id}:${decision}` });
          }
        }
        if (result.status === "done" && (result as { code?: string | null }).code) await notifyAgent({ eventType: "agent_idea_pushed", audience: "admins", title: `رُفعت فكرة للاستراتيجية (${(result as { code?: string | null }).code})`, body: String((result as { note?: string | null }).note || ""), severity: "info", entityType: "agent_proposal", entityId: String(rawBody.id || ""), dedupeScope: "agent-idea-pushed", dedupeId: String(rawBody.id || "") });
        await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "tool", tool: `decision:${rawBody.decision}`, mode: cfg.mode, input: { id: rawBody.id }, resultSummary: [result.status, (result as { note?: string | null }).note || ""].join(" ").trim() });
        return response.status(200).json({ ok: true, ...result, pending: await pendingCount().catch(() => 0) });
      } catch (error) {
        return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "تعذر تسجيل القرار" });
      }
    }
    if (typeof rawBody.action === "string" && rawBody.action.startsWith("experience_")) {
      try {
        if (rawBody.action === "experience_batch") {
          if (!cfg.configured) return response.status(503).json({ ok: false, error: "مفتاح Claude API غير مضبوط" });
          return response.status(200).json({ ok: true, ...(await runExperienceBatch(Number(rawBody.offset) || 0, user.id)) });
        }
        if (rawBody.action === "experience_synthesize") {
          if (!cfg.configured) return response.status(503).json({ ok: false, error: "مفتاح Claude API غير مضبوط" });
          return response.status(200).json({ ok: true, ...(await synthesizeExperience(user.id)) });
        }
        if (rawBody.action === "experience_approve") { await approveExperience(user.id); return response.status(200).json({ ok: true }); }
        return response.status(400).json({ ok: false, error: "إجراء غير معروف" });
      } catch (error) {
        console.error("Experience guide failed", error instanceof Error ? error.message : error);
        return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "تعذر تنفيذ التحليل" });
      }
    }
    if (rawBody.action === "taskdraft_step") {
      // Creates the next task of an approved draft. Needs both the manager-decision and the assignments-create permissions.
      if (!hasPermission(user, "marketing.assignments.create")) return response.status(403).json({ ok: false, error: "إنشاء التكليفات يحتاج صلاحية «إنشاء التكليفات»" });
      try {
        const result = await createNextTask(String(rawBody.id || ""));
        const stepId = String(rawBody.id || "");
        if (!result.ok) {
          const problems = "problems" in result ? result.problems : [];
          await notifyAgent({ eventType: "agent_taskcreate_stopped", audience: "admins", title: "توقف إنشاء التاسكات", body: `تم إنشاء ${result.done ?? 0} من ${result.total ?? 4}. المشكلة: ${problems.slice(0, 4).join(" | ")}`, severity: "danger", entityType: "agent_taskdraft", entityId: stepId, dedupeScope: "agent-taskcreate-stop", dedupeId: `${stepId}:${problems.join("|").slice(0, 120)}:${result.done ?? 0}` });
        } else if (!result.finished) {
          await notifyAgent({ eventType: "agent_taskcreate_step", audience: "admins", title: `تم إنشاء تاسك ${result.done} من ${result.total}`, body: "المدير يكمل بقية التاسكات.", severity: "info", entityType: "agent_taskdraft", entityId: stepId, dedupeScope: "agent-taskcreate-step", dedupeId: `${stepId}:${result.done}` });
        }
        await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "taskdraft_step", mode: cfg.mode, input: { id: rawBody.id }, resultSummary: "problems" in result ? result.problems.join(" | ").slice(0, 400) : result.note });
        return response.status(200).json(result);
      } catch (error) {
        return response.status(400).json({ ok: false, problems: [error instanceof Error ? error.message : "تعذر إنشاء التاسك"] });
      }
    }
    if (rawBody.action === "agenda_chain") {
      // After the owner approved the month draft and the tasks exist: apply platforms and send the agenda for review. Never edits a date.
      try {
        const result = await runAgendaChain(String(rawBody.id || ""), user);
        if (!result.ok) await notifyAgent({ eventType: "agent_agenda_chain_stopped", audience: "admins", title: "توقفت خطوات الأجندة", body: result.problems.join(" | ").slice(0, 400), severity: "warning", entityType: "agent_taskdraft", entityId: String(rawBody.id || ""), dedupeScope: "agent-agenda-chain", dedupeId: String(rawBody.id || "") + ":" + result.problems.join("|").slice(0, 60) }).catch(() => undefined);
        await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "agenda_chain", mode: cfg.mode, input: { id: rawBody.id }, resultSummary: result.ok ? result.steps.join("؛ ") : result.problems.join("؛ ") });
        return response.status(200).json(result);
      } catch (error) {
        return response.status(400).json({ ok: false, steps: [], problems: [error instanceof Error ? error.message : "تعذر إكمال خطوات الأجندة"] });
      }
    }
    if (rawBody.action === "submit_taskdraft") {
      try {
        const year = Number(rawBody.year), month = Number(rawBody.month);
        if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || year < 2026 || year > 2040) return response.status(400).json({ ok: false, error: "السنة أو الشهر غير صالح" });
        const result = await submitTaskDraft(year, month, true);
        await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "submit_taskdraft", mode: cfg.mode, input: { year, month }, resultSummary: result.created ? "sent" : String(result.reason) });
        return response.status(200).json({ ok: true, ...result, pending: await pendingCount().catch(() => 0) });
      } catch (error) {
        return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "تعذر إرسال المسودة" });
      }
    }
    if (rawBody.action === "platformfit_apply") {
      try {
        const result = await applyPlatformFit(String(rawBody.id || ""), user);
        await notifyAgent({ eventType: "agent_platformfit_applied", audience: "admins", title: "تم تطبيق المنصات على مسودة الأجندة", body: String(result.note || "راجع مسودة الأجندة وأرسلها للمراجعة."), severity: "info", entityType: "agent_proposal", entityId: String(rawBody.id || ""), dedupeScope: "agent-platformfit-applied", dedupeId: String(rawBody.id || "") });
        await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "platformfit_apply", mode: cfg.mode, input: { id: rawBody.id }, resultSummary: result.note });
        return response.status(200).json({ ok: true, ...result, pending: await pendingCount().catch(() => 0) });
      } catch (error) {
        return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "تعذر تطبيق المنصات" });
      }
    }
    if (rawBody.action === "captions_apply") {
      try {
        const result = await applyCaptions(String(rawBody.id || ""), user);
        await notifyAgent({ eventType: "agent_captions_applied", audience: "admins", title: "تم حفظ كابشنات المدير في تجهيز النشر", body: String(result.note || "راجع تجهيز النشر."), severity: "info", entityType: "agent_proposal", entityId: String(rawBody.id || ""), dedupeScope: "agent-captions-applied", dedupeId: String(rawBody.id || "") });
        await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "captions_apply", mode: cfg.mode, input: { id: rawBody.id }, resultSummary: result.note });
        return response.status(200).json({ ok: true, ...result, pending: await pendingCount().catch(() => 0) });
      } catch (error) {
        return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "تعذر حفظ الكابشنات" });
      }
    }
    if (rawBody.action === "fix_apply") {
      try {
        const result = await applyPublishFix(String(rawBody.id || ""), user);
        await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "fix_apply", mode: cfg.mode, input: { id: rawBody.id }, resultSummary: result.note });
        return response.status(200).json({ ok: true, ...result, pending: await pendingCount().catch(() => 0) });
      } catch (error) {
        return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "تعذر تنفيذ إصلاح النشر" });
      }
    }
    if (rawBody.action === "suggest_cars") {
      try {
        const ideas = (Array.isArray(rawBody.ideas) ? rawBody.ideas : []).slice(0, 12).map((i: any) => ({ code: String(i?.code || ""), title: String(i?.title || ""), category: String(i?.category || ""), kind: String(i?.kind || ""), brief: String(i?.brief || "") }));
        const stock = (Array.isArray(rawBody.stock) ? rawBody.stock : []).slice(0, 600).map((line: unknown) => String(line || ""));
        return response.status(200).json({ ok: true, suggestions: await suggestCars(ideas, stock) });
      } catch (error) {
        return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "تعذر اقتراح السيارات" });
      }
    }
    if (rawBody.action === "knowledge_save" || rawBody.action === "knowledge_reset") {
      try {
        const key = String(rawBody.key || "").slice(0, 60);
        if (rawBody.action === "knowledge_save") await saveKnowledge(key, String(rawBody.body || ""), user.id);
        else await resetKnowledge(key, user.id);
        await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "tool", tool: String(rawBody.action), mode: cfg.mode, input: { key }, resultSummary: "ok" });
        return response.status(200).json({ ok: true });
      } catch (error) {
        return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "تعذر الحفظ" });
      }
    }
    if (!cfg.configured) return response.status(503).json({ ok: false, error: "مفتاح Claude API (ANTHROPIC_API_KEY) غير مضبوط في Vercel" });

    const body = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
    const message = String(body.message ?? "").trim().slice(0, 4000);
    if (!message) return response.status(400).json({ ok: false, error: "اكتب رسالة أولًا" });
    const history = (Array.isArray(body.history) ? body.history : []).slice(-10)
      .map((m: any) => ({ role: m?.role === "assistant" ? "assistant" as const : "user" as const, content: String(m?.content ?? "").slice(0, 4000) }))
      .filter((m) => m.content);

    if ((await chatCallsToday()) >= cfg.dailyCallLimit) {
      return response.status(429).json({ ok: false, error: `وصلت للحد اليومي (${cfg.dailyCallLimit} رسالة). يتجدد غدًا أو ارفع MZJ_AGENT_DAILY_CALL_LIMIT.` });
    }

    const result = await runAgentChat({ message, history, requestedBy: user.id });
    await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "chat", mode: cfg.mode, input: { message: message.slice(0, 500) }, resultSummary: result.reply.slice(0, 300), inputTokens: result.inputTokens, outputTokens: result.outputTokens });
    return response.status(200).json({ ok: true, mode: cfg.mode, reply: result.reply, toolsUsed: result.toolsUsed });
  } catch (error) {
    console.error("Agent route failed", error instanceof Error ? error.message : error);
    await writeAudit({ requestedBy: user.id, agentUserId: cfg.agentUserId || null, kind: "error", mode: cfg.mode, resultSummary: error instanceof Error ? error.message.slice(0, 300) : "error", ok: false });
    return response.status(500).json({ ok: false, error: "تعذر تنفيذ طلب الـ Agent" });
  }
}
