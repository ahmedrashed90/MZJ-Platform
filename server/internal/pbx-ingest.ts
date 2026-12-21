import type { VercelRequest, VercelResponse } from "@vercel/node";
import { safeSecretEquals } from "../_auth.js";
import { parseBody } from "../_crm-utils.js";
import { CallsError, importCalls, markAgentSeen } from "../crm/_sales-agent-calls.js";
import { rowsFromCdrApi } from "../../shared/pbx-cdr.js";

/** استقبال المكالمات من برنامج جهاز المكتب. بيتحقق بمفتاح PBX_INGEST_KEY ومفيهوش أي قراءة لبيانات العملاء. */
export default async function handler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "POST") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const secret = String(process.env.PBX_INGEST_KEY || "").trim();
  if (secret.length < 24) return response.status(503).json({ ok: false, error: "PBX_INGEST_KEY is missing or shorter than 24 characters" });
  const key = String(request.headers["x-pbx-key"] || "").trim();
  if (!key || !safeSecretEquals(key, secret)) return response.status(401).json({ ok: false, error: "Wrong key" });
  const body = parseBody(request);
  const dryRun = body.dryRun !== false;
  try {
    const rows = rowsFromCdrApi(body.calls);
    // فترة من غير مكالمات ليست خطأ: نسجل إن البرنامج شغال وبس.
    const result = rows.length ? await importCalls(null, rows, dryRun) : null;
    if (!dryRun) await markAgentSeen();
    return response.status(200).json({
      ok: true,
      legs: rows.length,
      saved: result?.saved || 0,
      total: result?.total || 0,
      missed: result?.missed || 0,
      // أرقام فقط: البرنامج مش محتاج أسماء المناديب.
      reps: (result?.reps || []).map(({ name: _name, ...rep }) => rep),
    });
  } catch (error) {
    if (error instanceof CallsError) return response.status(error.status).json({ ok: false, error: error.message });
    console.error("PBX ingest failed", error instanceof Error ? error.message : error);
    return response.status(500).json({ ok: false, error: "Import failed" });
  }
}
