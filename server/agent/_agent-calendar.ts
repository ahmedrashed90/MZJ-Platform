/**
 * MZJ date calculator (pure, no I/O). Encodes the monthly date template from the mzj-workflow rules.
 * Output is for REPORTING / planning discussion only. It must never be passed into a write-tool input:
 * the agent never changes dates (see _agent-date-guard.ts). Dates are plain ISO strings (UTC arithmetic, no timezone drift).
 *
 * Template (month 2 of 2027 is the fixed reference; every following month = reference + 28 days):
 *  - delivery: Sun / Tue / Thu, 3 ideas per day, blocks in order sales → brand → specs → website (3 dates each)
 *  - publishing window: from the 4th of the month, 33 days (4th → +32 days)
 *  - funding: sales 15th, brand 20th, specs 25th of the month; website the 5th of the next month
 *  - campaign end: the 20th of the next month
 */
export const BLOCKS = ["sales", "brand", "specs", "website"] as const;
export type Block = (typeof BLOCKS)[number];
export const BLOCK_AR: Record<Block, string> = { sales: "بيعي", brand: "تعريفي - بالبراند", specs: "تعريفي - مواصفات السيارات", website: "تعريفي - بالويب سايت" };

const REF_YEAR = 2027, REF_MONTH = 2, REF_FIRST_DELIVERY = "2027-01-31", SHIFT_DAYS = 28;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function addDays(iso: string, n: number) {
  if (!ISO.test(iso)) throw new Error(`تاريخ غير صالح: ${iso}`);
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** 0 = Sunday … 5 = Friday, 6 = Saturday */
export function weekday(iso: string) { return new Date(`${iso}T00:00:00Z`).getUTCDay(); }
const pad = (n: number) => String(n).padStart(2, "0");
export function ymd(year: number, month: number, dayOfMonth: number) {
  // month may overflow (13 → January next year)
  const d = new Date(Date.UTC(year, month - 1, dayOfMonth));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
function assertMonth(year: number, month: number) {
  if (!Number.isInteger(year) || year < 2026 || year > 2040 || !Number.isInteger(month) || month < 1 || month > 12) throw new Error("شهر/سنة غير صالحين");
}

/** Delivery dates for the 4 blocks of agenda month (year, month): 3 dates each, Sun/Tue/Thu. */
export function deliveryDates(year: number, month: number): Record<Block, string[]> {
  assertMonth(year, month);
  const diff = (year - REF_YEAR) * 12 + (month - REF_MONTH);
  let cursor = addDays(REF_FIRST_DELIVERY, SHIFT_DAYS * diff);
  const out = {} as Record<Block, string[]>;
  for (const block of BLOCKS) {
    const dates = [cursor, addDays(cursor, 2), addDays(cursor, 4)];
    out[block] = dates;
    cursor = addDays(cursor, 7);
  }
  return out;
}

/** Delivery date of idea number `position` (1..9) inside a block: 3 ideas share one date. */
export function deliveryForIdea(year: number, month: number, block: Block, position: number) {
  if (!Number.isInteger(position) || position < 1 || position > 9) throw new Error("ترتيب الفكرة من 1 إلى 9");
  return deliveryDates(year, month)[block][Math.floor((position - 1) / 3)];
}

export function publishWindow(year: number, month: number) {
  assertMonth(year, month);
  const start = ymd(year, month, 4);
  return { start, end: addDays(start, 32), days: 33 };
}

export function fundingDates(year: number, month: number): Record<Block, string> {
  assertMonth(year, month);
  return { sales: ymd(year, month, 15), brand: ymd(year, month, 20), specs: ymd(year, month, 25), website: ymd(year, month + 1, 5) };
}

export function campaignEnd(year: number, month: number) { assertMonth(year, month); return ymd(year, month + 1, 20); }

/** Naji photography: one date per idea, day after day, Fridays skipped. */
export function najiDates(start: string, count: number) {
  if (!ISO.test(start)) throw new Error("تاريخ البداية غير صالح");
  if (!Number.isInteger(count) || count < 1 || count > 60) throw new Error("العدد من 1 إلى 60");
  const out: string[] = [];
  let d = start;
  while (out.length < count) {
    if (weekday(d) !== 5) out.push(d);
    d = addDays(d, 1);
  }
  return out;
}

/** The next Sun/Tue/Thu on or after `from` (executor delivery slots). */
export function nextDeliverySlot(from: string) {
  let d = from;
  for (let i = 0; i < 7; i++, d = addDays(d, 1)) if ([0, 2, 4].includes(weekday(d))) return d;
  return from;
}

export function planDates(year: number, month: number) {
  return {
    month: `${year}-${pad(month)}`,
    delivery: deliveryDates(year, month),
    publishWindow: publishWindow(year, month),
    funding: fundingDates(year, month),
    campaignEnd: campaignEnd(year, month),
    note: "قالب حساب فقط للمناقشة. لا تُمرَّر هذه التواريخ في أي أداة كتابة؛ أحمد هو من يحدد ويعتمد.",
  };
}
