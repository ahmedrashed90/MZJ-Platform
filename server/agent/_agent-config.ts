export type AgentMode = "readonly" | "supervised" | "auto";

function clean(value: unknown) { return String(value ?? "").trim(); }

/** Phase 1 ships read-only. Any other value is ignored until the write tools are built. */
export function agentMode(): AgentMode {
  return "readonly";
}

/** USD per million tokens (input, output). Estimate only; unknown models are priced as Sonnet. */
export function modelPrice(model: string) {
  return /haiku/i.test(model) ? { input: 0.1, output: 0.5 } : { input: 2, output: 10 };
}

export function agentConfig() {
  const anthropicKey = clean(process.env.ANTHROPIC_API_KEY);
  const agentUserId = clean(process.env.MZJ_AGENT_USER_ID);
  const strategyKey = clean(process.env.MZJ_STRATEGY_AGENT_KEY);
  const strategyBase = (clean(process.env.MZJ_STRATEGY_AGENT_URL) || "https://content-strategy-khaki.vercel.app").replace(/\/+$/, "");
  const model = clean(process.env.MZJ_AGENT_MODEL) || "claude-sonnet-5-5";
  const dailyCallLimit = Math.max(1, Math.min(2000, Number(process.env.MZJ_AGENT_DAILY_CALL_LIMIT) || 40));
  return {
    mode: agentMode(),
    anthropicKey,
    agentUserId,
    strategyKey,
    strategyBase,
    model,
    dailyCallLimit,
    maxToolRounds: 10,
    maxOutputTokens: 12000,
    configured: Boolean(anthropicKey),
    strategyConfigured: Boolean(strategyKey),
    agentUserConfigured: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(agentUserId),
  };
}
