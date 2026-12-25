/**
 * تقييم المناديب والفروع في تبويبي «المناديب» و«المديرين»: أربع محاور مقارنة بمتوسط اللي ظاهرين،
 * و«مندوب الفرع» (أعلى درجة إجمالية من المحاور الأربعة، للحافز). قراءة فقط.
 */
import { loadManagers, loadPeople, loadReps } from "./_sales-agent-data.js";
import { canSeeTraining, trainingSkillScores, type SkillScore } from "./_sales-agent-training.js";

export type Level = "good" | "watch" | "weak";
export type Axis = { key: "result" | "follow" | "closing" | "skill"; label: string; value: string; level: Level | null };
export type Numbers = { sales: number; registered: number; buyers: number; open: number; unanswered: number; overdue: number; closures: number; quickClosures: number; talkSeconds: number | null; skill: number | null };
export type Part = { key: Axis["key"]; label: string; points: number; detail: string };
export type Ranked = { name: string; branch: string; total: number; sales: number; parts: Part[] };
export type Ranking = { top: Ranked[]; topBranch: { names: string[]; total: number } | null; branches: Array<{ branch: string; reps: Ranked[]; excluded: string[] }> };

// أقل من كده النسبة بتتقلب بعميل واحد، فما يتبنيش عليها حكم ولا ترتيب.
const MIN_REGISTERED = 10;
const MIN_HANDLED = 10;
const MIN_CLOSURES = 10;

const percent = (part: number, total: number) => Math.min(100, Math.round((part / total) * 1000) / 10);
const conversion = (n: Numbers) => (n.registered >= MIN_REGISTERED ? percent(n.buyers, n.registered) : null);
// المتأخر من كل العملاء اللي اشتغل عليهم (المفتوحين + اللي قفلهم)، مش من المفتوحين بس:
// اللي بيقفل أول بأول ما يتظلمش، والاستعجال في الإقفال بيتحاسب في محوره.
const handled = (n: Numbers) => n.open + n.closures;
const late = (n: Numbers) => (handled(n) >= MIN_HANDLED ? percent(n.unanswered + n.overdue, handled(n)) : null);
const quick = (n: Numbers) => (n.closures >= MIN_CLOSURES ? percent(n.quickClosures, n.closures) : null);
const mean = (values: Array<number | null>) => {
  const known = values.filter((value): value is number => value !== null);
  return known.length ? Math.round(known.reduce((sum, value) => sum + value, 0) / known.length) : null;
};

export function addNumbers(list: Numbers[]): Numbers {
  const sum = (pick: (n: Numbers) => number) => list.reduce((total, n) => total + pick(n), 0);
  const talked = list.filter((n) => n.talkSeconds !== null);
  return {
    sales: sum((n) => n.sales), registered: sum((n) => n.registered), buyers: sum((n) => n.buyers), open: sum((n) => n.open),
    unanswered: sum((n) => n.unanswered), overdue: sum((n) => n.overdue), closures: sum((n) => n.closures), quickClosures: sum((n) => n.quickClosures),
    talkSeconds: talked.length ? talked.reduce((total, n) => total + n.talkSeconds!, 0) : null,
    skill: mean(list.map((n) => n.skill)),
  };
}

/** المتوسط = كل اللي ظاهرين لليوزر (مناديب ومديرين). */
export function scorecard(n: Numbers, team: Numbers, withSkill: boolean): Axis[] {
  const higher = (value: number, average: number): Level => (value >= average ? "good" : value >= average * 0.7 ? "watch" : "weak");
  const lower = (value: number, average: number): Level => (value <= average ? "good" : value <= average * 1.3 ? "watch" : "weak");
  const axis = (key: Axis["key"], label: string, value: number | null, average: number | null, judge: (v: number, a: number) => Level, text: (v: number) => string): Axis =>
    ({ key, label, value: value === null ? "—" : text(value), level: value === null || average === null ? null : judge(value, average) });
  const average = (part: number, total: number) => (total ? percent(part, total) : null);
  return [
    axis("result", "النتيجة", conversion(n), average(team.buyers, team.registered), higher, (v) => `تحويل ${v}%`),
    axis("follow", "المتابعة", late(n), average(team.unanswered + team.overdue, handled(team)), lower, (v) => `متأخر ${v}%`),
    axis("closing", "الإقفال", quick(n), average(team.quickClosures, team.closures), lower, (v) => `${v}% في أول يومين`),
    ...(withSkill ? [axis("skill", "المهارة", n.skill, team.skill, (v, a) => (v >= a ? "good" : v >= a - 5 ? "watch" : "weak"), (v) => `${v}%`)] : []),
  ];
}

// branch = فرع المندوب، وفاضي لصف الفرع نفسه.
type Named = { name: string; branch: string; numbers: Numbers };

/** النتيجة من 40 لأنها أرقام مؤكدة، والباقي 20 لكل محور. النتيجة نصها عدد المبيعات ونصها نسبة التحويل، الاتنين بالنسبة لأعلى واحد. */
function score(list: Named[], team: Numbers): Ranked[] {
  // من غير عملاء كفاية نسبة التحويل مالهاش معنى، فما يدخلش الترتيب.
  const eligible = list.filter((item) => conversion(item.numbers) !== null);
  const maxSales = Math.max(0, ...eligible.map((item) => item.numbers.sales));
  const maxConversion = Math.max(0, ...eligible.map((item) => conversion(item.numbers)!));
  const share = (value: number, max: number) => (max > 0 ? value / max : 0);
  const teamLate = handled(team) ? percent(team.unanswered + team.overdue, handled(team)) : 0;
  const teamQuick = team.closures ? percent(team.quickClosures, team.closures) : 0;
  // محور مالوش بيانات كفاية ياخد متوسط الفريق: لا يكسّب ولا يخسّر.
  const part = (key: Axis["key"], label: string, value: number | null, average: number, good: (v: number) => number, text: (v: number) => string): Part =>
    ({ key, label, points: Math.round(good(value ?? average) * 2) / 10, detail: value === null ? "بيانات قليلة، اتحسب بالمتوسط" : text(value) });
  return eligible.map(({ name, branch, numbers: n }) => {
    const rate = conversion(n)!;
    const parts: Part[] = [
      { key: "result", label: "النتيجة", points: Math.round((share(n.sales, maxSales) + share(rate, maxConversion)) * 200) / 10, detail: `${n.sales} مبيعة، تحويل ${rate}%` },
      part("follow", "المتابعة", late(n), teamLate, (v) => 100 - v, (v) => `متأخر ${v}%`),
      part("closing", "الإقفال", quick(n), teamQuick, (v) => 100 - v, (v) => `${v}% في أول يومين`),
      part("skill", "المهارة", n.skill, team.skill ?? 0, (v) => v, (v) => `${v}%`),
    ];
    return { name, branch, sales: n.sales, total: Math.round(parts.reduce((sum, item) => sum + item.points, 0) * 10) / 10, parts };
  }).sort((a, b) => b.total - a.total || b.sales - a.sales || a.name.localeCompare(b.name, "ar"));
}

export function ranking(branches: Named[], reps: Named[], team: Numbers): Ranking {
  const all = score(reps, team);
  const rankedBranches = score(branches, team);
  const names = [...new Set(reps.map((rep) => rep.branch))];
  return {
    top: all.filter((rep) => rep.total === all[0]!.total && rep.sales === all[0]!.sales),
    topBranch: rankedBranches.length ? { names: rankedBranches.filter((b) => b.total === rankedBranches[0]!.total).map((b) => b.name), total: rankedBranches[0]!.total } : null,
    branches: names.map((branch) => ({
      branch,
      reps: all.filter((rep) => rep.branch === branch),
      excluded: reps.filter((rep) => rep.branch === branch && conversion(rep.numbers) === null).map((rep) => rep.name),
    })),
  };
}

type Person = Awaited<ReturnType<typeof loadPeople>>["rows"][number];

async function prepare(user: any, admin: boolean, from: string, to: string) {
  const people = await loadPeople(user, from, to);
  // المهارة جاية من خطة التدريب، فما تظهرش غير للي مسموح له يشوف الخطة.
  const withSkill = await canSeeTraining(user.id, admin);
  const skills = withSkill ? await trainingSkillScores(people.rows.map((row) => row.id)) : new Map<string, SkillScore>();
  const numbers = (person: Person): Numbers => ({
    sales: person.sales, registered: person.registered, buyers: person.buyers, open: person.open, unanswered: person.unanswered,
    overdue: person.overdue, closures: person.closures, quickClosures: person.quickClosures,
    talkSeconds: person.calls ? person.calls.talkSeconds : null, skill: skills.get(person.id)?.score ?? null,
  });
  return { people, withSkill, skills, numbers, team: addNumbers(people.rows.map(numbers)) };
}

export async function loadRepsScored(user: any, admin: boolean, from: string, to: string) {
  const { people, withSkill, numbers, team } = await prepare(user, admin, from, to);
  const data = await loadReps(user, from, to, people);
  return { ...data, rows: data.rows.map((row) => ({ ...row, score: scorecard(numbers(row), team, withSkill) })) };
}

export async function loadManagersScored(user: any, admin: boolean, from: string, to: string) {
  const { people, withSkill, skills, numbers, team } = await prepare(user, admin, from, to);
  const data = await loadManagers(user, from, to, people);
  const members = (code: string) => people.rows.filter((row) => row.branchCode === code);
  const branches = data.rows.map((row) => ({ name: row.branch, branch: "", numbers: addNumbers(members(row.branchCode).map(numbers)) }));
  const rows = data.rows.map((row, index) => {
    const measured = members(row.branchCode).filter((person) => !person.isManager).flatMap((person) => {
      const improved = skills.get(person.id)?.improved;
      return improved === null || improved === undefined ? [] : [improved];
    });
    return {
      ...row,
      score: scorecard(branches[index]!.numbers, team, withSkill),
      improvement: withSkill ? { improved: measured.filter(Boolean).length, measured: measured.length } : null,
      managerScores: members(row.branchCode).filter((person) => person.isManager).map((person) => ({ name: person.name, score: scorecard(numbers(person), team, withSkill) })),
    };
  });
  const reps = people.rows.filter((person) => !person.isManager).map((person) => ({ name: person.name, branch: person.branch, numbers: numbers(person) }));
  // المهارة ربع الدرجة، فاللي مش مسموح له يشوفها ما يشوفش ترتيب ناقص.
  return { ...data, rows, ranking: withSkill ? ranking(branches, reps, team) : null };
}
