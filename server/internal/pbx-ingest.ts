import type { VercelRequest, VercelResponse } from "@vercel/node";
import { safeSecretEquals } from "../_auth.js";
import { parseBody } from "../_crm-utils.js";
import { CallsError, importCalls, markAgentSeen } from "../crm/_sales-agent-calls.js";
import { batchCdrRows, readCdrCsv, rowsFromCdrApi, type CdrRow } from "../../shared/pbx-cdr.js";

/** استقبال المكالمات من برنامج جهاز المكتب (calls) أو من ملف السجل المبعوت بالإيميل (csv). بيتحقق بمفتاح PBX_INGEST_KEY ومفيهوش أي قراءة لبيانات العملاء. */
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
    const fromEmail = typeof body.csv === "string";
    let rows: CdrRow[];
    if (fromEmail) {
      try {
        rows = readCdrCsv(body.csv as string);
      } catch (error) {
        return response.status(400).json({ ok: false, error: error instanceof Error ? error.message : "Bad CSV" });
      }
    } else rows = rowsFromCdrApi(body.calls);
    // فترة من غير مكالمات ليست خطأ: نسجل إن المصدر شغال وبس.
    const results = [];
    for (const batch of batchCdrRows(rows)) results.push(await importCalls(null, batch, dryRun));
    const reps = new Map<string, { extension: string; inAnswered: number; outTotal: number; outAnswered: number; talkSeconds: number }>();
    // أرقام فقط: المرسل مش محتاج أسماء المناديب.
    for (const { name: _name, ...rep } of results.flatMap((result) => result.reps)) {
      const sum = reps.get(rep.extension);
      if (!sum) reps.set(rep.extension, { ...rep });
      else {
        sum.inAnswered += rep.inAnswered; sum.outTotal += rep.outTotal; sum.outAnswered += rep.outAnswered; sum.talkSeconds += rep.talkSeconds;
      }
    }
    if (!dryRun) await markAgentSeen(fromEmail ? "email" : "office");
    const total = (key: "saved" | "total" | "missed") => results.reduce((sum, result) => sum + result[key], 0);
    return response.status(200).json({
      ok: true,
      legs: rows.length,
      saved: total("saved"),
      total: total("total"),
      missed: total("missed"),
      reps: [...reps.values()],
    });
  } catch (error) {
    if (error instanceof CallsError) return response.status(error.status).json({ ok: false, error: error.message });
    console.error("PBX ingest failed", error instanceof Error ? error.message : error);
    return response.status(500).json({ ok: false, error: "Import failed" });
  }
}
