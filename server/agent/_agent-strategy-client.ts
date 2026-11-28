import { agentConfig } from "./_agent-config.js";

/**
 * Read-only client for the strategy system gateway (api/agent-gateway.js in the strategy project).
 * Phase 1 only calls operations that are on the gateway's own read allowlist.
 */
export async function strategyRead(operation: string, params: Record<string, unknown> = {}) {
  const cfg = agentConfig();
  if (!cfg.strategyConfigured) {
    return { ok: false, error: "مفتاح الربط مع سيستم الاستراتيجية (MZJ_STRATEGY_AGENT_KEY) غير مضبوط" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`${cfg.strategyBase}/api/agent-gateway`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.strategyKey}` },
      body: JSON.stringify({ operation, params }),
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, status: response.status, error: String(payload?.error || "تعذر قراءة بيانات الاستراتيجية") };
    return payload as Record<string, unknown>;
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.name === "AbortError" ? "انتهت مهلة الاتصال بسيستم الاستراتيجية" : "تعذر الاتصال بسيستم الاستراتيجية" };
  } finally {
    clearTimeout(timer);
  }
}
