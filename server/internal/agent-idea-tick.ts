import type { VercelRequest, VercelResponse } from "@vercel/node";
import { safeSecretEquals } from "../_auth.js";
import { AGENT_TOOLS } from "../agent/_agent-tools.js";
import { runIdeaJobTick } from "../agent/_agent-idea-jobs.js";

/** Per-minute tick: writes at most ONE queued idea (one Claude call) and adds it to the approvals inbox. */
export default async function handler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const secret = String(process.env.CRON_SECRET || "").trim();
  const auth = String(request.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!secret) return response.status(503).json({ ok: false, error: "CRON_SECRET is required" });
  if (!token || !safeSecretEquals(token, secret)) return response.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const propose = AGENT_TOOLS.find((t) => t.name === "propose_action");
    const ideaSchema = (propose?.input_schema as any)?.properties?.idea;
    if (!ideaSchema) return response.status(500).json({ ok: false, error: "مخطط الفكرة غير متاح" });
    const result = await runIdeaJobTick(ideaSchema);
    console.info("Agent idea tick", JSON.stringify(result));
    return response.status(200).json({ ok: true, ...result });
  } catch (error) {
    console.error("Agent idea tick failed", error instanceof Error ? error.message : error);
    return response.status(500).json({ ok: false, error: "تعذر تنفيذ توليد الأفكار" });
  }
}
