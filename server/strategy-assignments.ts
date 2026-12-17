import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requirePermission } from "./_auth.js";
import { strategyRead } from "./agent/_agent-strategy-client.js";
import strategyIntegrationHandler from "./strategy-integration.js";

/**
 * Assignment creation inside the marketing system («إنشاء التكليفات»), same rules as the strategy system.
 * It reuses the SAME server logic that the strategy system calls (strategy-integration), in-process, with the same actor,
 * so tasks/agenda/campaign drafts are created exactly as before. Usage is then written back to the strategy idea.
 * Gated by marketing.assignments.view (read) / marketing.assignments.create (write); the owner passes both.
 *
 * GET  ?resource=stock|executors|catalog|plan-drafts|agenda-products|idea-assignments(&ideaCode=)
 * POST {action:'confirm-cars', code, mode, vehicles}
 *      {action:'assign', requestKey, typeId, name, source, items, placements?, links}  (links = one row per idea, see below)
 *      {action:'delete-draft', draftId}
 */
const READ_RESOURCES = new Set(["stock", "executors", "catalog", "plan-drafts", "agenda-products", "idea-assignments"]);
const PLAN_ID = "mzj-2026-launch-cycle-01";

type Captured = { status: number; body: any };

export async function callIntegration(resource: string, method: "GET" | "POST", scope: "read" | "assign", query: Record<string, string>, body?: unknown): Promise<Captured> {
  const key = String(process.env[scope === "read" ? "MZJ_STRATEGY_READ_KEY" : "MZJ_STRATEGY_ASSIGN_KEY"] || "").trim();
  if (key.length < 32) return { status: 503, body: { ok: false, error: "مفتاح الربط غير مضبوط في Vercel" } };
  const captured: Captured = { status: 200, body: null };
  const response: any = {
    setHeader() { return response; },
    status(code: number) { captured.status = code; return response; },
    json(payload: unknown) { captured.body = payload; return response; },
  };
  const fake: any = { method, headers: { authorization: `Bearer ${key}` }, query, body };
  await strategyIntegrationHandler(fake as VercelRequest, response as VercelResponse, resource);
  return captured;
}

/**
 * Creates one task (+ agenda / campaign drafts) from an assignment payload and writes the usage back to the strategy ideas.
 * Used by the «إنشاء التكليفات» screen and by the server-side creation that runs after the owner approves the manager's draft.
 */
export async function assignTask(input: Record<string, any>): Promise<Captured> {
  const { links, ...payload } = input;
  delete (payload as any).action;
  const ideaCodes: string[] = Array.isArray(payload?.source?.ideaCodes) ? payload.source.ideaCodes : [];
  if (!Array.isArray(links) || links.length !== ideaCodes.length) return { status: 400, body: { ok: false, error: "بيانات الربط ناقصة" } };
  // 1) mark the ideas «in flight» in the strategy system (same retry protection as the strategy screen).
  const marked = await strategyRead("mark_assignment_pending", { codes: ideaCodes, requestKey: String(payload.requestKey || "") });
  if (marked.ok === false) return { status: 409, body: marked };
  // 2) create the task (+ agenda / campaign drafts) through the same server logic.
  const created = await callIntegration("assignments", "POST", "assign", {}, payload);
  if (created.status >= 300) return created;
  const result = created.body;
  // 3) write the usage back to the strategy idea.
  const rows = Array.isArray(links) ? links : [];
  const mapped = rows.map((row: any) => {
    const item = (result.items || []).find((it: any) => it.client_key === row.clientKey);
    return { code: String(row.code || ""), taskId: String(result.id || ""), taskNo: String(result.taskNo ?? ""), itemId: String(item?.id || ""),
      executorName: String(row.executorName || ""), newDueDate: String(row.newDueDate || "") };
  });
  if (mapped.some((row) => !row.itemId)) return { status: 200, body: { ...result, linkWarning: "تم إنشاء التاسك لكن ربط المطلوبات لم يكتمل؛ أعد نفس الطلب" } };
  const linked = await strategyRead("link_idea_usage", { links: mapped });
  if (linked.ok === false) return { status: 200, body: { ...result, linkWarning: `تم إنشاء التاسك لكن تسجيل الاستخدام في الاستراتيجية فشل: ${linked.error || ""}. أعد نفس الطلب` } };
  return { status: created.status, body: { ...result, linked: true } };
}

function readBody(request: VercelRequest): Record<string, any> {
  try { return ((typeof request.body === "string" ? JSON.parse(request.body || "{}") : request.body) || {}) as Record<string, any>; } catch { return {}; }
}

export default async function strategyAssignmentsHandler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET" && request.method !== "POST") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const user = await requirePermission(request, response, request.method === "GET" ? "marketing.assignments.view" : "marketing.assignments.create");
  if (!user) return;
  try {
    if (request.method === "GET") {
      const resource = typeof request.query.resource === "string" ? request.query.resource : "";
      if (!READ_RESOURCES.has(resource)) return response.status(400).json({ ok: false, error: "مورد غير مدعوم" });
      const query: Record<string, string> = {};
      if (resource === "idea-assignments") {
        const ideaCode = typeof request.query.ideaCode === "string" ? request.query.ideaCode : "";
        if (!/^[A-Za-z0-9_-]{3,44}$/.test(ideaCode)) return response.status(400).json({ ok: false, error: "كود فكرة غير صالح" });
        query.ideaCode = ideaCode; query.planId = PLAN_ID;
      }
      const result = await callIntegration(resource, "GET", "read", query);
      return response.status(result.status).json(result.body);
    }

    const body = readBody(request);
    const action = String(body.action || "");

    if (action === "confirm-cars") {
      const result = await strategyRead("confirm_cars", { code: String(body.code || ""), mode: String(body.mode || ""), vehicles: Array.isArray(body.vehicles) ? body.vehicles : [] });
      return response.status(result.ok === false ? 400 : 200).json(result);
    }

    if (action === "delete-draft") {
      const result = await callIntegration("plan-drafts", "POST", "assign", {}, { draftId: body.draftId });
      return response.status(result.status).json(result.body);
    }

    if (action === "assign") {
      const result = await assignTask(body);
      return response.status(result.status).json(result.body);
    }
    return response.status(400).json({ ok: false, error: "إجراء غير مدعوم" });
  } catch (error) {
    return response.status(200).json({ ok: false, error: error instanceof Error ? error.message : "تعذر تنفيذ الطلب" });
  }
}
