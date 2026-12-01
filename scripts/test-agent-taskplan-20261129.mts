import assert from "node:assert/strict";
import { buildTaskPlan, type StrategyIdea } from "../server/agent/_agent-taskplan.ts";
const mk = (n: number, cat: string, kind: string, extra: Partial<StrategyIdea> = {}): StrategyIdea => ({ code: `X-${cat.length}-${String(n).padStart(3, "0")}`, title: `t${n}`, kind, marketingCategory: cat, reviewStatus: "معتمد", ...extra });
const ideas: StrategyIdea[] = [];
for (const cat of ["بيعي - قسط", "تعريفي - بالبراند", "تعريفي - مواصفات السيارات", "تعريفي - بالويب سايت"]) for (let n = 0; n < 6; n++) ideas.push(mk(n, cat, n % 2 ? "video" : "image"), mk(n + 10, cat, "image"));
ideas.push(mk(99, "بيعي - كاش", "video", { marketingTaskId: "t" }), mk(98, "بيعي - كاش", "video", { reviewStatus: "بانتظار المراجعة" }), mk(97, "بيعي - كاش", "video", { requiresVerification: true }));
const plan = buildTaskPlan(ideas, 2027, 2, "2027-01-10");
assert.equal(plan.tasks.length, 4);
for (const t of plan.tasks) {
  assert.equal(t.rows.length, 9);
  const c = (e: string, k: string) => t.rows.filter((r) => r.executor === e && r.kind === k).length;
  assert.equal(c("محمود فؤاد", "video"), 2); assert.equal(c("محمود فؤاد", "image"), 1);
  assert.equal(c("بلال فتحي", "video"), 2); assert.equal(c("بلال فتحي", "image"), 1);
  assert.equal(c("عبدالله حسن", "image"), 3); assert.equal(c("عبدالله حسن", "video"), 0);
  assert.equal(t.rows.filter((r) => r.kind === "video").length, 4);
}
const codes = plan.tasks.flatMap((t) => t.rows.map((r) => r.code)).filter(Boolean);
assert.equal(new Set(codes).size, codes.length);
assert.ok(!codes.some((c) => ["X-8-099", "X-8-098", "X-8-097"].includes(String(c))));
assert.deepEqual(plan.tasks[0].rows.map((r) => r.executorDelivery).slice(0, 4), ["2027-01-31", "2027-01-31", "2027-01-31", "2027-02-02"]);
assert.ok(plan.tasks[0].rows[0].najiDate && plan.tasks[1].rows[0].najiDate === null && plan.tasks[2].rows[0].najiDate);
const short = buildTaskPlan(ideas.filter((i) => i.kind !== "video"), 2027, 2);
assert.equal(short.allComplete, false); assert.equal(short.tasks[0].shortage.video, 4);
console.log("task plan tests passed");
