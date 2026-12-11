/**
 * Agent date lock (pure functions, no imports).
 *
 * Rule: the AI agent must NEVER change any date in either system.
 * Enforced in code, in three independent layers:
 *   1. DATE_MUTATING_ACTIONS  - actions that can change a date are never exposed to the agent.
 *   2. findDateFields()       - any write-tool input that carries a date-like key or value is rejected.
 *   3. diffDateSnapshots()    - before/after snapshot of every date column around each write;
 *                               a single difference means rollback + alert (used from Phase 2).
 */

/** Marketing actions that (can) change a date. Source of truth: server/marketing/*.ts. Never expose these. */
export const DATE_MUTATING_ACTIONS: ReadonlySet<string> = new Set([
  "work_save_plan_executor_dates",
  "work_strategy_save_entry_dates",
  "work_approve_plan_executor_dates",
  "work_update_plan",
  "work_update_plan_funding",
  "work_update_plan_agenda_window",
  "work_reschedule_agenda_ideas",
  "work_tiktok_reschedule",
  "work_bulk_reschedule",
  "work_save_plan",
  "work_update_task",
  "work_update_item",
  "work_save_agenda_idea_dates",
  "save_publish_prep",
  "create_manual_publish_entry",
  "publish_now",
]);

/** Strategy-gateway operations that (can) change a date. */
export const DATE_MUTATING_STRATEGY_OPS: ReadonlySet<string> = new Set([
  "schedule",
  "reschedule",
  "update_post_date",
  "update_publication_date",
  "set_due_date",
]);

const DATE_KEY = /(date|due|deadline|schedul|reschedul|publish_?on|publish_?at|published_?at|planned_?on|scheduled_?on|window|time|when|موعد|تاريخ|وقت|جدول)/i;
const DATE_VALUE = /^\s*\d{4}-\d{2}-\d{2}([T\s]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?\s*$/;

export type DateFieldHit = { path: string; reason: "key" | "value" };

/** Returns every path in `input` that looks like a date (by key name or by value shape). */
export function findDateFields(input: unknown, basePath = "$", depth = 0): DateFieldHit[] {
  const hits: DateFieldHit[] = [];
  if (depth > 8 || input === null || input === undefined) return hits;
  if (typeof input === "string") {
    if (DATE_VALUE.test(input)) hits.push({ path: basePath, reason: "value" });
    return hits;
  }
  if (input instanceof Date) return [{ path: basePath, reason: "value" }];
  if (Array.isArray(input)) {
    input.forEach((item, index) => hits.push(...findDateFields(item, `${basePath}[${index}]`, depth + 1)));
    return hits;
  }
  if (typeof input === "object") {
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      const path = `${basePath}.${key}`;
      if (DATE_KEY.test(key)) hits.push({ path, reason: "key" });
      hits.push(...findDateFields(value, path, depth + 1));
    }
  }
  return hits;
}

export class DateLockError extends Error {
  readonly code = "DATE_LOCK";
  constructor(message: string, readonly hits: DateFieldHit[] = []) {
    super(message);
    this.name = "DateLockError";
  }
}

/** Layer 1 + 2 for a WRITE tool. Read tools may filter by date and do not call this. */
export function assertWriteAllowed(input: { action?: string; strategyOp?: string; payload?: unknown }) {
  const action = String(input.action || "").trim();
  if (action && DATE_MUTATING_ACTIONS.has(action)) {
    throw new DateLockError(`الإجراء ${action} يغيّر تواريخ، وممنوع على الـ Agent`);
  }
  const op = String(input.strategyOp || "").trim();
  if (op && DATE_MUTATING_STRATEGY_OPS.has(op)) {
    throw new DateLockError(`عملية الاستراتيجية ${op} تغيّر تواريخ، وممنوعة على الـ Agent`);
  }
  const hits = findDateFields(input.payload);
  if (hits.length) {
    throw new DateLockError(`المدخلات تحتوي على تواريخ (${hits.map((h) => h.path).join("، ")}) والـ Agent لا يرسل تواريخ أبدًا`, hits);
  }
}

export type DateSnapshot = Record<string, string>;
export type DateDiff = { key: string; before: string | null; after: string | null };

/** Layer 3: compare two snapshots; any change/addition/removal of a date is a violation. */
export function diffDateSnapshots(before: DateSnapshot, after: DateSnapshot): DateDiff[] {
  const diffs: DateDiff[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const a = key in before ? before[key] : null;
    const b = key in after ? after[key] : null;
    if (a !== b) diffs.push({ key, before: a, after: b });
  }
  return diffs.sort((x, y) => x.key.localeCompare(y.key));
}
