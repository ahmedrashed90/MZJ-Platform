import { watchTaskDraft } from "./_agent-taskdraft-watch.js";
import { watchPendingCreativeLinks } from "./_agent-pending-links.js";
import { watchPlatformFit } from "./_agent-platformfit-run.js";
import { runWeeklyLearning } from "./_agent-learning.js";
import { watchCaptions } from "./_agent-captions.js";
import { watchPublishFixes } from "./_agent-publishfix.js";
import { createNotification, notificationDedupe } from "../_notifications.js";
import { liveSnapshot, riyadhToday, type LiveSnapshot } from "./_agent-live.js";
import { briefNotificationBody, missingLinks, missingLinksBody, publishBrief } from "./_agent-publish-brief.js";

/**
 * Turns the live dashboard's "needs attention" items into bell notifications (marketing system).
 * Additive only: it calls the existing createNotification and never changes notification logic.
 * One notification per category per Riyadh day (dedupe key), so the bell is not spammed.
 * Recipients: MZJ_AGENT_ALERT_USER_IDS (comma-separated user ids) when set, otherwise no audience list
 * (visible to system administrators and users with full marketing scope, as the bell already works).
 */
const ACTION_URL = "/marketing/agent";

type Alert = { key: string; title: string; body: string; severity: "warning" | "danger"; count: number };

export function buildAlerts(s: LiveSnapshot): Alert[] {
  const out: Alert[] = [];
  const waiting = s.waitingReview.items.filter((i) => (i.waitingDays ?? 0) >= 1);
  if (waiting.length) {
    out.push({ key: "waiting-review", severity: "danger", count: waiting.length, title: `${waiting.length} ملف مرفوع وبانتظار مراجعتك`,
      body: waiting.slice(0, 5).map((i) => `${i.taskNo} · ${i.idea} · ${i.assignee} (ينتظر ${i.waitingDays} يوم)`).join("\n") });
  }
  const late = s.overdue.items.filter((i) => (i.lateDays ?? 0) > 0);
  if (late.length) {
    out.push({ key: "overdue", severity: "danger", count: late.length, title: `${late.length} بند متأخر عن موعد التسليم`,
      body: late.slice(0, 5).map((i) => `${i.taskNo} · ${i.idea} · ${i.assignee} (متأخر ${i.lateDays} يوم)`).join("\n") });
  }
  if (s.publishing.failedLast7Days.length) {
    out.push({ key: "publish-failed", severity: "danger", count: s.publishing.failedLast7Days.length, title: `${s.publishing.failedLast7Days.length} منشور فشل نشره خلال آخر 7 أيام`,
      body: s.publishing.failedLast7Days.slice(0, 5).map((f) => `${f.date} · ${f.platform} · ${f.postType}`).join("\n") });
  }
  const soon = s.agendaMissingCaption.filter((a) => a.date <= addDaysIso(s.today, 2));
  if (soon.length) {
    out.push({ key: "caption-missing", severity: "warning", count: soon.length, title: `${soon.length} فكرة تُنشر خلال يومين بدون كابشن`,
      body: soon.slice(0, 5).map((a) => `${a.date} · ${a.idea}`).join("\n") });
  }
  return out;
}
function addDaysIso(iso: string, n: number) { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

function recipients() {
  return String(process.env.MZJ_AGENT_ALERT_USER_IDS || "").split(",").map((v) => v.trim()).filter(Boolean);
}

export async function runAgentAlerts(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Riyadh", hour: "2-digit", hour12: false }).format(now));
  if (hour < 8 || hour >= 21) return { skipped: "outside-hours", created: 0 };
  const snap = await liveSnapshot();
  const day = riyadhToday(now);
  let created = 0;
  const audience = recipients();
  for (const alert of buildAlerts(snap)) {
    const id = await createNotification({
      systemCode: "marketing", eventType: `agent_${alert.key.replace(/-/g, "_")}`, title: alert.title, body: alert.body,
      entityType: "agent_alert", actionUrl: ACTION_URL, severity: alert.severity, actorName: "مدير التسويق الذكي",
      audienceUserIds: audience, metadata: { count: alert.count, day },
      dedupeKey: notificationDedupe("agent-alert", alert.key, day),
    });
    if (id) created += 1;
  }
  // Morning publishing brief: once per Riyadh day, listing today's posts and any that would not publish on time.
  const brief = await publishBrief({ from: day, to: day });
  if (brief.checked) {
    const id = await createNotification({
      systemCode: "marketing", eventType: "agent_publish_brief", title: `بيان نشر اليوم: ${brief.checked} منشور${brief.problems ? ` · ${brief.problems} فيه مشكلة` : ""}`,
      body: briefNotificationBody(brief), entityType: "agent_alert", actionUrl: ACTION_URL, severity: brief.problems ? "danger" : "warning",
      actorName: "مدير التسويق الذكي", audienceUserIds: audience, metadata: { checked: brief.checked, problems: brief.problems, day },
      dedupeKey: notificationDedupe("agent-alert", "publish-brief", day),
    });
    if (id) created += 1;
  }
  // Missing post links (last 7 days): re-alerts when the number changes, so it never repeats the same count.
  const missing = await missingLinks(day, 7);
  if (missing.length) {
    const id = await createNotification({
      systemCode: "marketing", eventType: "agent_missing_links", title: `${missing.length} منشور رابطه غير مسجّل`,
      body: missingLinksBody(missing), entityType: "agent_alert", actionUrl: ACTION_URL, severity: "danger",
      actorName: "مدير التسويق الذكي", audienceUserIds: audience, metadata: { count: missing.length, day },
      dedupeKey: notificationDedupe("agent-alert", `missing-links-${missing.length}`, day),
    });
    if (id) created += 1;
  }
  // Approved-ideas watcher: one inbox entry per agenda month when the 4 assignments are complete.
  let draft: Awaited<ReturnType<typeof watchTaskDraft>> | null = null;
  try { draft = await watchTaskDraft(now); if (draft.created) created += 1; } catch (error) { console.warn("Task draft watch failed", error instanceof Error ? error.message : error); }
  let fit: Awaited<ReturnType<typeof watchPlatformFit>> | null = null;
  try { fit = await watchPlatformFit(); created += fit.created.length; } catch (error) { console.warn("Platform fit watch failed", error instanceof Error ? error.message : error); }
  let captions: Awaited<ReturnType<typeof watchCaptions>> | null = null;
  try { captions = await watchCaptions(day); created += captions.created.length; } catch (error) { console.warn("Caption watch failed", error instanceof Error ? error.message : error); }
  let fixes: Awaited<ReturnType<typeof watchPublishFixes>> | null = null;
  try { fixes = await watchPublishFixes(day); created += fixes.created; } catch (error) { console.warn("Publish fix watch failed", error instanceof Error ? error.message : error); }
  let pendingLinks: { created: number } | null = null;
  try { pendingLinks = await watchPendingCreativeLinks(day); created += pendingLinks.created; } catch (error) { console.warn("Pending link watch failed", error instanceof Error ? error.message : error); }
  let learning: Awaited<ReturnType<typeof runWeeklyLearning>> | null = null;
  try { learning = await runWeeklyLearning(now); created += learning.created; } catch (error) { console.warn("Weekly learning failed", error instanceof Error ? error.message : error); }
  return { skipped: null, created, draft, fit, captions, fixes, pendingLinks, learning };
}
