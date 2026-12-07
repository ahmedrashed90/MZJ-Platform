import { createNotification, notificationDedupe } from "../_notifications.js";

/**
 * One place for every bell notification the marketing manager raises, so whatever it does reaches the owner
 * like any other user action in the system. Recipients: MZJ_AGENT_ALERT_USER_IDS when set, otherwise the
 * system administrators (same as the other agent alerts). Never throws: a failed bell must not break the action.
 */
export async function notifyAgent(input: {
  eventType: string; title: string; body: string; severity?: "info" | "warning" | "danger";
  entityType?: string; entityId?: string; dedupeScope: string; dedupeId: string; metadata?: Record<string, string | number | boolean | null>;
}) {
  const audience = String(process.env.MZJ_AGENT_ALERT_USER_IDS || "").split(",").map((v) => v.trim()).filter(Boolean);
  try {
    return await createNotification({
      systemCode: "marketing", eventType: input.eventType, title: input.title.slice(0, 160), body: input.body.slice(0, 600),
      entityType: input.entityType || "agent_action", entityId: input.entityId, actionUrl: "/marketing/agent",
      severity: input.severity || "info", actorName: "مدير التسويق الذكي", audienceUserIds: audience,
      metadata: input.metadata || {}, dedupeKey: notificationDedupe(input.dedupeScope, input.dedupeId, 1),
    });
  } catch (error) {
    console.warn("Agent notification failed", input.eventType, error instanceof Error ? error.message : error);
    return null;
  }
}
