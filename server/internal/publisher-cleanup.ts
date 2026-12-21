import type { VercelRequest, VercelResponse } from "@vercel/node";
import { safeSecretEquals } from "../_auth.js";
import { getSql } from "../_db.js";
import { ensurePublisherSchema, runPublisherCleanup } from "../_publisher.js";

// Hourly cron: removes unfinished/finished MZJ Publisher uploads from storage and expired sessions.
export default async function internalPublisherCleanupHandler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET") return response.status(405).json({ ok: false, error: "Method not allowed" });
  const secret = String(process.env.CRON_SECRET || "").trim();
  const auth = String(request.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!secret) return response.status(503).json({ ok: false, error: "CRON_SECRET is required" });
  if (!token || !safeSecretEquals(token, secret)) return response.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    await ensurePublisherSchema();
    const result = await runPublisherCleanup(getSql());
    console.info("MZJ Publisher cleanup", JSON.stringify(result));
    return response.status(200).json(result);
  } catch {
    console.error("MZJ Publisher cleanup failed");
    return response.status(500).json({ ok: false, error: "Cleanup failed" });
  }
}
