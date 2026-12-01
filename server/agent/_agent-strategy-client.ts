import { agentConfig } from "./_agent-config.js";
import type { AgentIdea } from "./_agent-idea.js";

/**
 * Client for the strategy system gateway (api/agent-gateway.js in the strategy project).
 * Reads use the gateway's read allowlist; the only write is strategyPushIdea below.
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

/**
 * The agent's single write to the strategy system: add ONE owner-approved idea to the idea bank.
 * Only the "push_idea" operation is ever sent from here; the gateway re-validates everything and refuses dates.
 */
export async function strategyPushIdea(idea: AgentIdea): Promise<{ ok: boolean; code?: string; approved?: boolean; error?: string }> {
  // Scene numbers belong to each system's stored representation, not the gateway input.
  // The strategy gateway validates unnumbered scenes and assigns numbers in array order.
  // Keep the approved proposal intact and translate only this outbound field.
  const strategyIdea = idea.type === "video" && idea.scenes
    ? { ...idea, scenes: idea.scenes.map(({ number: _number, ...scene }) => scene) }
    : idea;
  const result = await strategyRead("push_idea", { idea: strategyIdea });
  return result as { ok: boolean; code?: string; approved?: boolean; error?: string };
}
