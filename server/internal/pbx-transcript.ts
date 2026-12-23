import type { VercelRequest, VercelResponse } from "@vercel/node";
import { safeSecretEquals } from "../_auth.js";
import { parseBody } from "../_crm-utils.js";
import { analyzePendingCalls, recordingsNeeded, saveTranscript } from "../crm/_pbx-analysis.js";

/**
 * برنامج جهاز المكتب: action=need يسأل أنهي تسجيلات محتاجة تفريغ، وaction=save يبعت النص.
 * نفس مفتاح PBX_INGEST_KEY، ومفيش أي قراءة لبيانات العملاء.
 */
export default async function handler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "POST") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const secret = String(process.env.PBX_INGEST_KEY || "").trim();
  if (secret.length < 24) return response.status(503).json({ ok: false, error: "PBX_INGEST_KEY is missing or shorter than 24 characters" });
  const key = String(request.headers["x-pbx-key"] || "").trim();
  if (!key || !safeSecretEquals(key, secret)) return response.status(401).json({ ok: false, error: "Wrong key" });
  const body = parseBody(request);
  try {
    if (body.action === "need") return response.status(200).json({ ok: true, needed: await recordingsNeeded(body.items) });
    if (body.action === "save") {
      const result = await saveTranscript(body.call, body.transcript);
      if (result.saved) await analyzePendingCalls(1);
      return response.status(200).json({ ok: true, ...result });
    }
    return response.status(400).json({ ok: false, error: "Unknown action" });
  } catch (error) {
    console.error("PBX transcript failed", error instanceof Error ? error.message : error);
    return response.status(500).json({ ok: false, error: "Transcript failed" });
  }
}
