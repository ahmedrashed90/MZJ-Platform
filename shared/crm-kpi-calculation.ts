/** Canonical UI calculation, moved unchanged from CrmKpiPage. */
export type DailyRow = { attendance: number; appearance: number; behavior: number; customerRating: number; salesCount: number };
export type KpiDetails = {
  workDays: number;
  branchCode?: string;
  branchName?: string;
  departmentCode?: string;
  departmentName?: string;
  speed: { maxAllowedMinutes: number; dailyDelaySales: Record<string, Array<string | number>>; dailyDelayNotes: Record<string, string[]> };
  efficiency: {
    personality: { customerFitHonesty: number; carNotesHonesty: number };
    technical: { currentPrices: number; oldPrices: number; carSpecs: number; competitorsComparison: number; salesChannels: number };
  };
  dailyPerformance: Record<string, DailyRow>;
  finalKpi?: Record<string, unknown>;
};

export function number(value: unknown, fallback = 0) {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

export function clamp(value: unknown, minimum = 0, maximum = 100) {
  return Math.max(minimum, Math.min(maximum, number(value)));
}

export function businessDates(from: string, to: string) {
  if (!from || !to) return [];
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return [];
  const result: string[] = [];
  for (const current = new Date(start); current <= end && result.length < 370; current.setUTCDate(current.getUTCDate() + 1)) {
    if (current.getUTCDay() === 5) continue;
    result.push(`${current.getUTCFullYear()}-${String(current.getUTCMonth() + 1).padStart(2, "0")}-${String(current.getUTCDate()).padStart(2, "0")}`);
  }
  return result;
}

export function rating(total: number) {
  if (total >= 100) return "ممتاز";
  if (total >= 90) return "جيد جداً";
  if (total >= 80) return "جيد";
  if (total >= 60) return "مقبول";
  if (total >= 50) return "ضعيف";
  return "غير مناسب";
}

export function emptyDetails(workDays = 1): KpiDetails {
  return {
    workDays: Math.max(1, workDays),
    speed: { maxAllowedMinutes: 3, dailyDelaySales: {}, dailyDelayNotes: {} },
    efficiency: {
      personality: { customerFitHonesty: 0, carNotesHonesty: 0 },
      technical: { currentPrices: 0, oldPrices: 0, carSpecs: 0, competitorsComparison: 0, salesChannels: 0 },
    },
    dailyPerformance: {},
  };
}

export function normalizeDetails(input: any, workDays: number): KpiDetails {
  const base = emptyDetails(workDays);
  return {
    ...base,
    ...(input || {}),
    workDays: Math.max(1, workDays),
    speed: { ...base.speed, ...(input?.speed || {}), dailyDelaySales: input?.speed?.dailyDelaySales || {}, dailyDelayNotes: input?.speed?.dailyDelayNotes || {} },
    efficiency: {
      personality: { ...base.efficiency.personality, ...(input?.efficiency?.personality || {}) },
      technical: { ...base.efficiency.technical, ...(input?.efficiency?.technical || {}) },
    },
    dailyPerformance: input?.dailyPerformance || {},
  };
}

export function calculate(detailsInput: KpiDetails) {
  const details = detailsInput || emptyDetails();
  const workDays = Math.max(1, Math.floor(number(details.workDays, 1)));
  const maximumAllowed = Math.max(0.01, number(details.speed?.maxAllowedMinutes, 3));
  const delayValues = Object.values(details.speed?.dailyDelaySales || {}).flatMap((entry) => Array.isArray(entry) ? entry : [entry])
    .filter((entry) => String(entry ?? "").trim() !== "")
    .map((entry) => Math.max(0, number(entry)));
  const totalDelay = delayValues.reduce((sum, value) => sum + value, 0);
  const averageDelay = delayValues.length ? totalDelay / delayValues.length : 0;
  const speedRate = delayValues.length ? clamp(100 - (averageDelay / maximumAllowed) * 100) : 0;
  const personality = details.efficiency?.personality || basePersonality;
  const technical = details.efficiency?.technical || baseTechnical;
  const personalityRate = (clamp(personality.customerFitHonesty) + clamp(personality.carNotesHonesty) + speedRate) / 3;
  const technicalRate = (clamp(technical.currentPrices) + clamp(technical.oldPrices) + clamp(technical.carSpecs) + clamp(technical.competitorsComparison) + clamp(technical.salesChannels)) / 5;
  const efficiencyRate = (personalityRate + technicalRate) / 2;
  const efficiencyPoints = (efficiencyRate >= 90 ? 3 : efficiencyRate >= 75 ? 2 : efficiencyRate >= 60 ? 1 : 0) * workDays;
  const performance = Object.values(details.dailyPerformance || {});
  const attendancePoints = performance.reduce((sum, row) => sum + clamp(row.attendance, 0, 3), 0);
  const appearancePoints = performance.reduce((sum, row) => sum + clamp(row.appearance, 0, 3), 0);
  const behaviorPoints = performance.reduce((sum, row) => sum + clamp(row.behavior, 0, 3), 0);
  const customerPoints = performance.reduce((sum, row) => sum + clamp(row.customerRating, 0, 3), 0);
  const salesCount = performance.reduce((sum, row) => sum + Math.max(0, number(row.salesCount)), 0);
  const disciplineRate = clamp(((attendancePoints + appearancePoints + behaviorPoints) / Math.max(1, workDays * 9)) * 100);
  const valueRate = clamp(((customerPoints + salesCount) / 80) * 100);
  const finalRate = ((efficiencyRate + disciplineRate) / 2 + valueRate) / 2;
  const totalPoints = attendancePoints + appearancePoints + behaviorPoints + efficiencyPoints + customerPoints + salesCount;
  return { workDays, totalDelay, averageDelay, speedRate, personalityRate, technicalRate, efficiencyRate, efficiencyPoints, attendancePoints, appearancePoints, behaviorPoints, customerPoints, salesCount, disciplineRate, valueRate, finalRate, totalPoints, rating: rating(Math.round(finalRate)) };
}

const basePersonality = { customerFitHonesty: 0, carNotesHonesty: 0 };
const baseTechnical = { currentPrices: 0, oldPrices: 0, carSpecs: 0, competitorsComparison: 0, salesChannels: 0 };

/** Same branch preference and ordering as the Add Representative Evaluation table. */
export function rowForKpiAgent<T extends {user_id:string;branch_code?:string|null}>(rows:T[],agent:{id:string;branch_code?:string|null}):T|undefined {
  return rows.find(row => row.user_id === agent.id && (!agent.branch_code || !row.branch_code || row.branch_code === agent.branch_code))
    || rows.find(row => row.user_id === agent.id);
}
