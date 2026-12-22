import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createHash, createHmac } from "node:crypto";
import { safeSecretEquals } from "../_auth.js";
import { markAgentSeen, notePushDenied, receivePushedLegs } from "../crm/_sales-agent-calls.js";
import { createLeadsForPbxCalls } from "../crm/_pbx-leads.js";
import { rowsFromCdrApi } from "../../shared/pbx-cdr.js";

/**
 * استقبال «CDR Real-time Output» من السنترال: رسالة بعد كل مكالمة (JSON).
 * اسم المستخدم pbx وكلمة السر هي PBX_INGEST_KEY. السنترال ممكن يبعتها Basic أو Digest فبنقبل الاتنين.
 * مفيهوش أي قراءة لبيانات العملاء.
 */
const USER = "pbx";
const REALM = "MZJ PBX";
const NONCE_MS = 10 * 60_000;
const md5 = (value: string) => createHash("md5").update(value).digest("hex");
const sign = (secret: string, time: string) => createHmac("sha256", secret).update(time).digest("hex").slice(0, 32);

export function pushAuthorized(header: string, method: string, secret: string, now = Date.now()) {
  if (/^basic /i.test(header)) {
    const [user, ...rest] = Buffer.from(header.slice(6).trim(), "base64").toString("utf8").split(":");
    return user === USER && safeSecretEquals(rest.join(":"), secret);
  }
  if (!/^digest /i.test(header)) return false;
  const params: Record<string, string> = {};
  for (const match of header.slice(7).matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g)) params[match[1].toLowerCase()] = match[2] ?? match[3] ?? "";
  const [time, mac] = String(params.nonce || "").split(".");
  if (!time || !mac || !safeSecretEquals(mac, sign(secret, time)) || Math.abs(now - Number(time)) > NONCE_MS) return false;
  if (params.username !== USER || params.realm !== REALM) return false;
  const ha1 = md5(`${USER}:${REALM}:${secret}`);
  const ha2 = md5(`${method}:${params.uri || ""}`);
  const expected = md5(params.qop ? `${ha1}:${params.nonce}:${params.nc}:${params.cnonce}:${params.qop}:${ha2}` : `${ha1}:${params.nonce}:${ha2}`);
  return safeSecretEquals(String(params.response || ""), expected);
}

/** JSON أو form؛ أي حاجة تانية بترجع كنص علشان نشوف شكلها. */
function readPayload(request: VercelRequest): { payload: unknown; raw: string } {
  let body: unknown;
  try { body = request.body; } catch { return { payload: null, raw: "(invalid body for its content type)" }; }
  if (Buffer.isBuffer(body)) body = body.toString("utf8");
  if (typeof body !== "string") return { payload: body ?? null, raw: JSON.stringify(body ?? null) };
  try { return { payload: JSON.parse(body), raw: body }; } catch { return { payload: null, raw: body }; }
}

function fieldNames(payload: unknown, depth = 0): string[] {
  if (!payload || typeof payload !== "object" || depth > 3) return [];
  if (Array.isArray(payload)) return fieldNames(payload[0], depth + 1);
  return Object.entries(payload).flatMap(([key, value]) => (value && typeof value === "object" ? fieldNames(value, depth + 1) : [key])).slice(0, 60);
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  const secret = String(process.env.PBX_INGEST_KEY || "").trim();
  if (secret.length < 24) return response.status(503).json({ ok: false, error: "PBX_INGEST_KEY is missing or shorter than 24 characters" });
  const header = String(request.headers.authorization || "");
  if (!pushAuthorized(header, String(request.method || "POST"), secret)) {
    // محاولة ببيانات غلط تظهر في الشاشة؛ الطلب من غير بيانات (أول خطوة في Digest) طبيعي.
    if (header) await notePushDenied(header.split(" ")[0].slice(0, 20)).catch(() => undefined);
    const time = String(Date.now());
    response.setHeader("WWW-Authenticate", [`Digest realm="${REALM}", qop="auth", nonce="${time}.${sign(secret, time)}"`, `Basic realm="${REALM}"`]);
    return response.status(401).json({ ok: false, error: "Wrong user or password" });
  }
  if (request.method !== "POST") return response.status(200).json({ ok: true });
  const { payload, raw } = readPayload(request);
  try {
    const rows = rowsFromCdrApi(Array.isArray(payload) ? payload : [payload]);
    const saved = await receivePushedLegs(rows, {
      scheme: header.split(" ")[0],
      contentType: String(request.headers["content-type"] || "").slice(0, 80),
      fields: fieldNames(payload),
      sample: rows.length ? "" : raw.slice(0, 600),
    });
    await markAgentSeen("push");
    // فشل تسجيل الليد ما يرجعش خطأ للسنترال؛ الـ tick بيعيد المحاولة.
    await createLeadsForPbxCalls(3).catch((error) => console.error("PBX lead step failed", error instanceof Error ? error.message : error));
    return response.status(200).json({ ok: true, legs: rows.length, saved });
  } catch (error) {
    console.error("PBX push failed", error instanceof Error ? error.message : error);
    // السنترال بيحتفظ بالسجل ويعيد الإرسال لما الرد ما يكونش ناجح.
    return response.status(500).json({ ok: false, error: "Import failed" });
  }
}
