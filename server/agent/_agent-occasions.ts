/**
 * Occasion / season fit for the task-plan preview (pure, no I/O).
 * An idea about an occasion (Founding Day, National Day, Ramadan, Eid, Flag Day...) can only be published around that
 * occasion. This module classifies an idea by its title and tells whether the occasion falls inside the agenda's
 * publishing window. Hijri dates come from the Umm al-Qura calendar (Intl), the Saudi official calendar.
 * Output is for REPORTING only; like the calendar, it is never passed into a write tool.
 */
export type OccasionKey = "founding" | "national" | "flag" | "ramadan" | "eid_fitr" | "eid_adha";
type Window = { start: string; end: string };

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
export function shiftIso(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const hijriFormat = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", { day: "numeric", month: "numeric", year: "numeric", timeZone: "UTC" });
function hijri(date: Date) {
  const parts = Object.fromEntries(hijriFormat.formatToParts(date).map((p) => [p.type, p.value]));
  return { month: Number(parts.month), day: Number(parts.day) };
}
/** First and last Gregorian day of a hijri month falling in Gregorian year `year` (first occurrence). */
function hijriMonthSpan(year: number, month: number): Window | null {
  let start = "", end = "";
  for (let i = 0; i < 366; i++) {
    const d = new Date(Date.UTC(year, 0, 1 + i));
    if (hijri(d).month === month) { const day = d.toISOString().slice(0, 10); if (!start) start = day; end = day; }
    else if (start) break;
  }
  return start ? { start, end } : null;
}
function hijriDay(year: number, month: number, dayOfMonth: number) {
  for (let i = 0; i < 366; i++) {
    const d = new Date(Date.UTC(year, 0, 1 + i)), h = hijri(d);
    if (h.month === month && h.day === dayOfMonth) return d.toISOString().slice(0, 10);
  }
  return null;
}

/** Windows (Gregorian) in which an idea about the occasion may be published. A week of lead-up before the day itself. */
export function occasionWindows(key: OccasionKey, year: number): Window[] {
  if (key === "founding") return [{ start: iso(year, 2, 15), end: iso(year, 2, 22) }];
  if (key === "national") return [{ start: iso(year, 9, 16), end: iso(year, 9, 23) }];
  if (key === "flag") return [{ start: iso(year, 3, 4), end: iso(year, 3, 11) }];
  if (key === "ramadan") { const span = hijriMonthSpan(year, 9); return span ? [{ start: shiftIso(span.start, -7), end: span.end }] : []; }
  if (key === "eid_fitr") { const first = hijriDay(year, 10, 1); return first ? [{ start: shiftIso(first, -7), end: shiftIso(first, 5) }] : []; }
  const arafa = hijriDay(year, 12, 10);
  return arafa ? [{ start: shiftIso(arafa, -7), end: shiftIso(arafa, 3) }] : [];
}

export const OCCASION_LABEL: Record<OccasionKey, string> = {
  founding: "يوم التأسيس", national: "اليوم الوطني", flag: "يوم العلم", ramadan: "رمضان", eid_fitr: "عيد الفطر", eid_adha: "عيد الأضحى",
};
const PATTERNS: [OccasionKey, RegExp][] = [
  ["founding", /تأسيس|يوم بدينا|FOUND-/i],
  ["national", /اليوم الوطني|يوم الوطن/],
  ["flag", /يوم العلم/],
  ["eid_fitr", /عيد الفطر|معايدة|العيد|عيدكم|عيديه|عيدية/],
  ["eid_adha", /عيد الأضحى|الأضحى|الاضحى|الحج/],
  ["ramadan", /رمضان|رمضاني|الصيام|الإفطار|الافطار|السحور|ليالي رمضان|الشهر الفضيل/],
];

/** Occasions an idea is about, from its title and code. «العيد» alone counts as Eid al-Fitr unless the title says الأضحى. */
export function ideaOccasions(idea: { title?: string; code?: string }): OccasionKey[] {
  const text = `${idea.title || ""} ${idea.code || ""}`;
  const found = new Set<OccasionKey>();
  for (const [key, pattern] of PATTERNS) if (pattern.test(text)) found.add(key);
  if (found.has("eid_adha")) found.delete("eid_fitr");
  return [...found];
}

const overlaps = (a: Window, b: Window) => a.start <= b.end && b.start <= a.end;
/** Does the occasion (in any year touching the publishing window) overlap the window? */
export function occasionFitsWindow(key: OccasionKey, window: Window) {
  const y0 = Number(window.start.slice(0, 4)), y1 = Number(window.end.slice(0, 4));
  for (let y = y0; y <= y1; y++) if (occasionWindows(key, y).some((w) => overlaps(w, window))) return true;
  return false;
}

/**
 * Season verdict for one idea against the agenda's publishing window.
 *  - neutral: no occasion in its title, usable any time
 *  - fits: about an occasion that falls inside the window
 *  - outside: about occasions, none of which fall inside the window (must NOT be used in this agenda)
 */
export function seasonVerdict(idea: { title?: string; code?: string }, window: Window) {
  const keys = ideaOccasions(idea);
  if (!keys.length) return { verdict: "neutral" as const, occasions: [] as OccasionKey[] };
  const inside = keys.filter((k) => occasionFitsWindow(k, window));
  return inside.length ? { verdict: "fits" as const, occasions: inside } : { verdict: "outside" as const, occasions: keys };
}
