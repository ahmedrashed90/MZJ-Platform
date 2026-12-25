/**
 * تقييم المناديب والفروع في تبويبي «المناديب» و«المديرين»: أربع محاور مقارنة بمتوسط اللي ظاهرين،
 * و«الأوائل» (أعلى فرع وأعلى مندوب في كل مقياس). قراءة فقط.
 */
import { loadManagers, loadPeople, loadReps } from "./_sales-agent-data.js";
import { canSeeTraining, trainingSkillScores, type SkillScore } from "./_sales-agent-training.js";

export type Level = "good" | "watch" | "weak";
export type Axis = { key: "result" | "follow" | "closing" | "skill"; label: string; value: string; level: Level | null };
export type Numbers = { sales: number; registered: number; buyers: number; open: number; unanswered: number; overdue: number; closures: number; quickClosures: number; talkSeconds: number | null; skill: number | null };
export type Leader = { winners: Array<{ name: string; branch: string }>; value: string };
export type LeaderRow = { label: string; hint: string; branch: Leader | null; rep: Leader | null };

// أقل من كده النسبة بتتقلب بعميل واحد، فما يتبنيش عليها حكم ولا ترتيب.
const MIN_REGISTERED = 10;
const MIN_OPEN = 5;
const MIN_CLOSURES = 10;

const percent = (part: number, total: number) => Math.min(100, Math.round((part / total) * 1000) / 10);
const conversion = (n: Numbers) => (n.registered >= MIN_REGISTERED ? percent(n.buyers, n.registered) : null);
const late = (n: Numbers) => (n.open >= MIN_OPEN ? percent(n.unanswered + n.overdue, n.open) : null);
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
    axis("follow", "المتابعة", late(n), average(team.unanswered + team.overdue, team.open), lower, (v) => `متأخر ${v}%`),
    axis("closing", "الإقفال", quick(n), average(team.quickClosures, team.closures), lower, (v) => `${v}% في أول يومين`),
    ...(withSkill ? [axis("skill", "المهارة", n.skill, team.skill, (v, a) => (v >= a ? "good" : v >= a - 5 ? "watch" : "weak"), (v) => `${v}%`)] : []),
  ];
}

// branch = فرع المندوب، وفاضي لصف الفرع نفسه.
type Named = { name: string; branch: string; numbers: Numbers };

export function leaders(branches: Named[], reps: Named[], withSkill: boolean): LeaderRow[] {
  const pick = (list: Named[], value: (n: Numbers) => number | null, lowest: boolean, text: (v: number) => string): Leader | null => {
    const known = list.flatMap((item) => { const v = value(item.numbers); return v === null ? [] : [{ name: item.name, branch: item.branch, v }]; });
    if (!known.length) return null;
    const best = (lowest ? Math.min : Math.max)(...known.map((item) => item.v));
    // صفر في مقياس «الأكتر أحسن» مش إنجاز.
    if (!lowest && best <= 0) return null;
    return { winners: known.filter((item) => item.v === best).map(({ name, branch }) => ({ name, branch })), value: text(best) };
  };
  const row = (label: string, hint: string, value: (n: Numbers) => number | null, lowest: boolean, text: (v: number) => string): LeaderRow =>
    ({ label, hint, branch: pick(branches, value, lowest, text), rep: pick(reps, value, lowest, text) });
  // المحاور الأربعة الأول بنفس أسامي التقييم، وبعدها المبيعات والمكالمات.
  return [
    row("النتيجة", "أعلى نسبة تحويل", conversion, false, (v) => `تحويل ${v}%`),
    row("المتابعة", "أقل تأخير", late, true, (v) => `متأخر ${v}%`),
    row("الإقفال", "أقل إقفال مستعجل", quick, true, (v) => `${v}% في أول يومين`),
    ...(withSkill ? [row("المهارة", "أعلى مستوى", (n) => n.skill, false, (v) => `${v}%`)] : []),
    row("المبيعات", "أكتر عدد", (n) => n.sales, false, (v) => `${v} مبيعة`),
    row("المكالمات", "أكتر دقايق كلام", (n) => (n.talkSeconds === null ? null : Math.round(n.talkSeconds / 60)), false, (v) => `${v} دقيقة`),
  ];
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
  return { ...data, rows, leaders: leaders(branches, reps, withSkill) };
}
