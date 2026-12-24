import type { VercelRequest, VercelResponse } from "@vercel/node";
import { safeSecretEquals } from "../_auth.js";
import { runSalesAgentAlerts } from "../crm/_sales-agent-alerts.js";
import { collectIdeas, runAutoPatterns } from "../crm/_sales-agent-ideas.js";
import { runAutoTraining } from "../crm/_sales-agent-training.js";
import { notifyClosureFindings, refineWithAi, reviewPendingClosures } from "../crm/_sales-agent-closures.js";

export default async function handler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const secret = String(process.env.CRON_SECRET || "").trim();
  const auth = String(request.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!secret) return response.status(503).json({ ok: false, error: "CRON_SECRET is required" });
  if (!token || !safeSecretEquals(token, secret)) return response.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const alerts = await runSalesAgentAlerts();
    const reviewed = await reviewPendingClosures();
    const ai = await refineWithAi();
    const findings = await notifyClosureFindings();
    // لو الملخص التلقائي اتعمل في الساعة دي، تحليل العملاء الجداد يستنى الساعة الجاية علشان وقت التشغيل.
    const summary = await runAutoPatterns();
    const ideas = summary.patternsMade || summary.patternsFailed ? { ideasAnalyzed: 0, ideasSkipped: 0 } : await collectIdeas();
    // خطط التدريب في ساعة مفيهاش ملخص أنماط.
    const training = summary.patternsMade || summary.patternsFailed ? {} : await runAutoTraining();
    const result = { ...alerts, ...reviewed, ...ai, ...ideas, ...summary, ...training, closureAlerts: findings.created };
    console.info("Sales agent alerts tick", JSON.stringify(result));
    return response.status(200).json({ ok: true, ...result });
  } catch (error) {
    console.error("Sales agent alerts tick failed", error instanceof Error ? error.message : error);
    return response.status(500).json({ ok: false, error: "تعذر تنفيذ تنبيهات مدير المبيعات الذكي" });
  }
}
