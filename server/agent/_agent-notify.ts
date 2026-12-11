import { createNotification, notificationDedupe } from "../_notifications.js";

/** A well-formed id that belongs to no user: a non-empty audience nobody matches is seen by system administrators only (they see everything). */
const NO_ONE = "00000000-0000-4000-8000-000000000000";

/**
 * One place for every bell notification the marketing manager raises, so whatever it does reaches people
 * like any other action in the system. Never throws: a failed bell must not break the action.
 *  - audience "marketing" (draft created / approved / changes requested, ideas short, proposals, agenda draft ready):
 *    no fixed audience, so every user of the marketing system sees it in the bell, without needing the manager page.
 *  - audience "admins" (operational details: task-by-task progress, stops, tool failures): MZJ_AGENT_ALERT_USER_IDS when set,
 *    otherwise system administrators only.
 */
export async function notifyAgent(input: {
  eventType: string; title: string; body: string; severity?: "info" | "warning" | "danger"; audience?: "marketing" | "admins";
  entityType?: string; entityId?: string; dedupeScope: string; dedupeId: string; metadata?: Record<string, string | number | boolean | null>;
}) {
  const configured = String(process.env.MZJ_AGENT_ALERT_USER_IDS || "").split(",").map((v) => v.trim()).filter(Boolean);
  const audienceUserIds = (input.audience || "marketing") === "marketing" ? [] : configured.length ? configured : [NO_ONE];
  try {
    return await createNotification({
      systemCode: "marketing", eventType: input.eventType, title: input.title.slice(0, 160), body: input.body.slice(0, 600),
      entityType: input.entityType || "agent_action", entityId: input.entityId, actionUrl: "/marketing/agent",
      severity: input.severity || "info", actorName: "مدير التسويق الذكي", audienceUserIds,
      metadata: input.metadata || {}, dedupeKey: notificationDedupe(input.dedupeScope, input.dedupeId, 1),
    });
  } catch (error) {
    console.warn("Agent notification failed", input.eventType, error instanceof Error ? error.message : error);
    return null;
  }
}
