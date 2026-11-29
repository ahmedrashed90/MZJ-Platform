import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireAdmin } from "./_auth.js";
import { strategyRead } from "./agent/_agent-strategy-client.js";

/**
 * Marketing-side window on the strategy idea bank (single source of truth stays in the strategy system).
 * GET            -> list of ideas (same data the strategy ideas page shows)
 * GET ?code=XXX  -> the full brief of one idea
 * Read only. Owner (platform.superadmin) only.
 */
export default async function strategyIdeasHandler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const user = await requireAdmin(request, response);
  if (!user) return;
  try {
    const code = typeof request.query.code === "string" ? request.query.code : "";
    if (code) return response.status(200).json(await strategyRead("idea_detail", { code }));
    return response.status(200).json(await strategyRead("ideas_list", {}));
  } catch (error) {
    return response.status(200).json({ ok: false, error: error instanceof Error ? error.message : "تعذر قراءة الأفكار من الاستراتيجية" });
  }
}
