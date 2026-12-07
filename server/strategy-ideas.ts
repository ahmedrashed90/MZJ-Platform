import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requirePermission } from "./_auth.js";
import { strategyRead } from "./agent/_agent-strategy-client.js";

/**
 * Marketing-side window on the strategy idea bank (single source of truth stays in the strategy system).
 * GET            -> list of ideas (same data the strategy ideas page shows)
 * GET ?code=XXX  -> the full brief of one idea
 * POST {action:'review', code, decision:'معتمد'|'مرفوض'} -> the owner's review decision, written to the strategy idea.
 * Gated by marketing.ideas.view (read) / marketing.ideas.review (decision); the owner passes both.
 */
export default async function strategyIdeasHandler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET" && request.method !== "POST") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const user = await requirePermission(request, response, request.method === "GET" ? "marketing.ideas.view" : "marketing.ideas.review");
  if (!user) return;
  if (request.method === "POST") {
    const body = (typeof request.body === "string" ? JSON.parse(request.body || "{}") : request.body) || {};
    if (body.action !== "review") return response.status(400).json({ ok: false, error: "إجراء غير مدعوم" });
    const code = String(body.code || "").slice(0, 44);
    const decision = String(body.decision || "");
    if (!["معتمد", "مرفوض"].includes(decision)) return response.status(400).json({ ok: false, error: "القرار يجب أن يكون معتمد أو مرفوض" });
    const result = await strategyRead("review_idea", { code, decision });
    return response.status(result.ok === false ? 400 : 200).json(result);
  }
  try {
    const code = typeof request.query.code === "string" ? request.query.code : "";
    if (code) return response.status(200).json(await strategyRead("idea_detail", { code }));
    return response.status(200).json(await strategyRead("ideas_list", {}));
  } catch (error) {
    return response.status(200).json({ ok: false, error: error instanceof Error ? error.message : "تعذر قراءة الأفكار من الاستراتيجية" });
  }
}
