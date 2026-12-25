import type { VercelRequest, VercelResponse } from "@vercel/node";
import { audit, clean, parseBody, requireCrmUser, userScope } from "../_crm-utils.js";
import { hasPermission } from "../_access-control.js";
import { isSystemAdministrator } from "../_notifications.js";
import { getSql } from "../_db.js";
import { loadLive, loadSales, periodFrom } from "./_sales-agent-data.js";
import { loadManagersScored, loadRepsScored } from "./_sales-agent-scorecard.js";
import { closureVerdicts, loadClosuresReport, notifyClosureFindings, refineWithAi, reviewPendingClosures } from "./_sales-agent-closures.js";
import { readKpiEvaluationData } from "./kpi.js";
import { describeSchedule, loadWorkCalendars } from "./_sales-agent-hours.js";
import { readSalesAgentSettings, saveSalesAgentSettings } from "./_sales-agent-settings.js";
import { loadWeekly } from "./_sales-agent-weekly.js";
import { loadDaily } from "./_sales-agent-daily.js";
import { collectIdeas, loadIdeas, synthesizePatterns, PatternsError } from "./_sales-agent-ideas.js";
import { BackfillError, checkBackfill, loadBackfill, startBackfill, stopBackfill } from "./_sales-agent-backfill.js";
import { parseFeedback, saveFeedback } from "./_sales-agent-feedback.js";
import { AskError, askSalesAgent, loadQuestions } from "./_sales-agent-ask.js";
import { CallsError, importCalls, loadCalls } from "./_sales-agent-calls.js";
import { pbxVisibleFrom } from "../../shared/pbx-cdr.js";
import { loadCrmReportDataset } from "./reports.js";
import { buildTrainingPlans, canSeeTraining, loadTraining, trainingCandidates, TrainingError } from "./_sales-agent-training.js";
import { CallSummaryError, loadAnalyses, loadPatterns, loadTranscript, synthesizeCallSummary } from "./_pbx-analysis.js";

const TAB_PERMISSIONS: Record<string, string> = {
  live: "crm.sales_agent.view",
  closures: "crm.sales_agent.closures",
  reps: "crm.sales_agent.reps",
  weekly: "crm.sales_agent.reps",
  managers: "crm.sales_agent.managers",
  sales: "crm.sales_agent.sales",
};

const ideasPayload = async () => ({ ...(await loadIdeas()), backfill: await loadBackfill() });

async function liveWithVerdicts(user: any) {
  const live = await loadLive(userScope(user));
  if (!hasPermission(user, "crm.sales_agent.closures")) return { ...live, quickClosures: [] };
  const verdicts = await closureVerdicts(live.quickClosures.map((row) => row.eventId));
  return { ...live, quickClosures: live.quickClosures.map((row) => ({ ...row, review: verdicts.get(row.eventId) || null })) };
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  const user = await requireCrmUser(request, response);
  if (!user) return;
  if (!hasPermission(user, "crm.sales_agent.view")) return response.status(403).json({ ok: false, error: "لا توجد صلاحية لفتح مدير المبيعات الذكي" });
  const admin = isSystemAdministrator(user);

  if (request.method === "GET") {
    const tab = clean(request.query.tab) || "live";
    if (tab === "training_access") return response.status(200).json({ ok: true, allowed: await canSeeTraining(user.id, admin) });
    if (tab === "training") {
      if (!(await canSeeTraining(user.id, admin))) return response.status(403).json({ ok: false, error: "خطة التدريب لليوزرات المحددين من الإعدادات بس" });
      return response.status(200).json({ ok: true, ...(await loadTraining(user, admin)) });
    }
    if (tab === "settings") {
      if (!admin) return response.status(403).json({ ok: false, error: "إعدادات مدير المبيعات الذكي لمدير النظام فقط" });
      const settings = await readSalesAgentSettings();
      const today = periodFrom({}).to;
      const { agents } = await readKpiEvaluationData(getSql(), user, today, today, "", "");
      const calendars = await loadWorkCalendars();
      const staff = agents.map((agent: any) => ({ id: String(agent.id), name: agent.full_name, branch: agent.branch_name || agent.branch_code || "—", schedule: describeSchedule(calendars, String(agent.id), today) }));
      return response.status(200).json({ ok: true, settings, staff, trainingCandidates: await trainingCandidates() });
    }
    if (tab === "ask") {
      if (!admin) return response.status(403).json({ ok: false, error: "سؤال المدير الذكي لمدير النظام فقط" });
      return response.status(200).json({ ok: true, ...(await loadQuestions(user.id)) });
    }
    if (tab === "ideas") {
      if (!admin) return response.status(403).json({ ok: false, error: "تفكير العملاء لمدير النظام فقط" });
      return response.status(200).json({ ok: true, ...(await ideasPayload()) });
    }
    if (tab === "call_transcript") {
      if (!admin) return response.status(403).json({ ok: false, error: "مكالمات السنترال لمدير النظام فقط" });
      return response.status(200).json({ ok: true, transcript: await loadTranscript(clean(request.query.id)) });
    }
    if (tab === "calls") {
      if (!admin) return response.status(403).json({ ok: false, error: "مكالمات السنترال لمدير النظام فقط" });
      const { from, to } = periodFrom(request.query);
      const data = await loadCalls(from, to);
      const since = pbxVisibleFrom().slice(0, 10);
      const analyses = await loadAnalyses(data.calls.map((call) => call.id));
      return response.status(200).json({
        ok: true, ...data, from, to,
        calls: data.calls.map((call) => ({ ...call, analysis: analyses.get(call.id) || null })),
        patterns: await loadPatterns(from, to),
        // نفس «إجمالي العملاء» لمصدر «اتصال الرقم الموحد» في تقارير CRM، من نفس الدالة علشان ما يختلفوش.
        // ومن بداية التشغيل بس، زي المكالمات.
        unifiedCustomers: to < since ? 0 : (await loadCrmReportDataset(user, { from: from > since ? from : since, to, source: "unified_number" })).reportRows.length,
      });
    }
    if (tab === "daily") {
      if (!admin) return response.status(403).json({ ok: false, error: "التقارير اليومية لمدير النظام فقط" });
      return response.status(200).json({ ok: true, ...(await loadDaily(user, request.query.day)) });
    }
    const permission = TAB_PERMISSIONS[tab];
    if (!permission) return response.status(400).json({ ok: false, error: "تبويب غير صحيح" });
    if (!hasPermission(user, permission)) return response.status(403).json({ ok: false, error: "لا توجد صلاحية لهذا التبويب" });
    const { from, to } = periodFrom(request.query);
    const data = tab === "reps" ? await loadRepsScored(user, admin, from, to)
      : tab === "managers" ? await loadManagersScored(user, admin, from, to)
      : tab === "sales" ? await loadSales(user, from, to)
      : tab === "closures" ? await loadClosuresReport(user, from, to)
      : tab === "weekly" ? await loadWeekly(user, Math.min(26, Math.max(0, Math.trunc(Number(request.query.week ?? 1)) || 0)))
      : await liveWithVerdicts(user);
    return response.status(200).json({ ok: true, ...data });
  }

  // المراجعة وقرارات المدير والأسئلة: تكتب في جداول الوكيل فقط، ولمدير النظام فقط.
  if (request.method === "POST") {
    if (!admin) return response.status(403).json({ ok: false, error: "هذا الإجراء لمدير النظام فقط" });
    const body = parseBody(request);
    if (body.action === "training") {
      try {
        const run = await buildTrainingPlans(3);
        return response.status(200).json({ ok: true, ...run });
      } catch (error) {
        if (error instanceof TrainingError) return response.status(error.status).json({ ok: false, error: error.message });
        throw error;
      }
    }
    if (body.action === "feedback") {
      const input = parseFeedback(body);
      if (!input) return response.status(400).json({ ok: false, error: "القرار غير صحيح" });
      if (!(await saveFeedback(user.id, input))) return response.status(404).json({ ok: false, error: "الإقفال مش موجود في التقرير" });
      return response.status(200).json({ ok: true });
    }
    if (body.action === "calls_import") {
      try {
        const dryRun = body.dryRun !== false;
        const result = await importCalls(user.id, body.rows, dryRun);
        if (!dryRun) await audit(user, "sales_agent_calls_imported", "pbx_calls", null, { saved: result.saved, duplicates: result.duplicates, beforeStart: result.beforeStart });
        return response.status(200).json({ ok: true, ...result });
      } catch (error) {
        if (error instanceof CallsError) return response.status(error.status).json({ ok: false, error: error.message });
        throw error;
      }
    }
    if (body.action === "call_summary") {
      const { from, to } = periodFrom(body);
      try {
        await synthesizeCallSummary(user.id, from, to);
      } catch (error) {
        if (error instanceof CallSummaryError) return response.status(error.status).json({ ok: false, error: error.message });
        throw error;
      }
      return response.status(200).json({ ok: true, patterns: await loadPatterns(from, to) });
    }
    if (body.action === "ask") {
      try {
        return response.status(200).json({ ok: true, ...(await askSalesAgent(user, body.question)) });
      } catch (error) {
        if (error instanceof AskError) return response.status(error.status).json({ ok: false, error: error.message });
        throw error;
      }
    }
    if (body.action === "patterns") {
      try {
        await synthesizePatterns(user.id);
      } catch (error) {
        if (error instanceof PatternsError) return response.status(error.status).json({ ok: false, error: error.message });
        throw error;
      }
      return response.status(200).json({ ok: true, ...(await ideasPayload()) });
    }
    if (body.action === "backfill_check" || body.action === "backfill_start" || body.action === "backfill_stop") {
      try {
        const backfill = body.action === "backfill_check" ? await checkBackfill() : body.action === "backfill_start" ? await startBackfill(user.id) : await stopBackfill();
        if (body.action !== "backfill_check") await audit(user, `sales_agent_${body.action}`, "sales_agent_idea_backfill", "default", { eligible: backfill.eligible, estimateUsd: backfill.estimateUsd, budgetUsd: backfill.budgetUsd });
        return response.status(200).json({ ok: true, ...(await loadIdeas()), backfill });
      } catch (error) {
        if (error instanceof BackfillError) return response.status(error.status).json({ ok: false, error: error.message });
        throw error;
      }
    }
    if (body.action === "ideas") {
      const run = await collectIdeas(new Date(), { perRun: 5 });
      return response.status(200).json({ ok: true, ...run, ...(await ideasPayload()) });
    }
    if (body.action && body.action !== "review") return response.status(400).json({ ok: false, error: "إجراء غير صحيح" });
    const reviewed = await reviewPendingClosures();
    const ai = await refineWithAi();
    await notifyClosureFindings();
    return response.status(200).json({ ok: true, ...reviewed, ...ai });
  }

  // إعدادات الوكيل نفسه، ولمدير النظام فقط.
  if (request.method === "PUT") {
    if (!admin) return response.status(403).json({ ok: false, error: "إعدادات مدير المبيعات الذكي لمدير النظام فقط" });
    const body = parseBody(request);
    const patch: { apiEnabled?: boolean; alertsEnabled?: boolean; excludedUserIds?: string[]; ideasEnabled?: boolean; ideasDailyLimit?: number; ideasLookbackDays?: number; callsEnabled?: boolean; callsDailyLimit?: number; coachEnabled?: boolean; trainingUserIds?: string[] } = {};
    for (const key of ["excludedUserIds", "trainingUserIds"] as const) {
      if (!Array.isArray(body[key])) continue;
      const ids: string[] = body[key].map((value: unknown) => String(value));
      if (!ids.every((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) return response.status(400).json({ ok: false, error: "قائمة الموظفين غير صحيحة" });
      patch[key] = [...new Set(ids)];
    }
    if (typeof body.apiEnabled === "boolean") patch.apiEnabled = body.apiEnabled;
    if (typeof body.alertsEnabled === "boolean") patch.alertsEnabled = body.alertsEnabled;
    if (typeof body.ideasEnabled === "boolean") patch.ideasEnabled = body.ideasEnabled;
    if (typeof body.callsEnabled === "boolean") patch.callsEnabled = body.callsEnabled;
    if (typeof body.coachEnabled === "boolean") patch.coachEnabled = body.coachEnabled;
    for (const [key, min, max] of [["ideasDailyLimit", 0, 200], ["ideasLookbackDays", 7, 120], ["callsDailyLimit", 0, 500]] as const) {
      if (body[key] === undefined) continue;
      const number = Number(body[key]);
      if (!Number.isInteger(number) || number < min || number > max) return response.status(400).json({ ok: false, error: `القيمة لازم تكون من ${min} إلى ${max}` });
      patch[key] = number;
    }
    if (!Object.keys(patch).length) return response.status(400).json({ ok: false, error: "لا يوجد إعداد صحيح للحفظ" });
    const settings = await saveSalesAgentSettings(user.id, patch);
    await audit(user, "sales_agent_settings_saved", "sales_agent_settings", "default", patch);
    return response.status(200).json({ ok: true, settings });
  }

  return response.status(405).json({ ok: false, error: "Method not allowed" });
}
