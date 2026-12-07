/**
 * Occasion / season fit for the task-plan preview (pure, no I/O).
 * An idea about an occasion (Founding Day, National Day, Ramadan, Eid, Flag Day...) can only be published around that
 * occasion. This module classifies an idea by its title and tells whether the occasion falls inside the agenda's
 * publishing window. Hijri dates come from the Umm al-Qura calendar (Intl), the Saudi official calendar.
 * Output is for REPORTING only; like the calendar, it is never passed into a write tool.
 */
export type OccasionKey = "founding" | "national" | "flag" | "mothers" | "ramadan" | "eid_fitr" | "eid_adha";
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

/**
 * Occasions whose agenda, campaign and assignments already exist in the system: they are NOT requested again.
 * Set by Ahmed (agendas exist up to Ramadan and Eid al-Fitr 2027). Add an entry only when its agenda is really built.
 */
export const COVERED_OCCASIONS: { key: OccasionKey; year: number }[] = [
  { key: "founding", year: 2027 }, { key: "ramadan", year: 2027 }, { key: "eid_fitr", year: 2027 },
];
const isCovered = (key: OccasionKey, year: number) => COVERED_OCCASIONS.some((c) => c.key === key && c.year === year);

/** Occasions that belong to one block only (block keys of the calendar). None for now: Mother's Day ideas may come in any category. */
export const OCCASION_BLOCKS: Partial<Record<OccasionKey, string[]>> = {};
export const occasionAllowedInBlock = (key: OccasionKey, block: string) => !OCCASION_BLOCKS[key] || OCCASION_BLOCKS[key]!.includes(block);

/**
 * Windows (Gregorian) in which an idea about the occasion may be published: a week of lead-up through the day itself.
 * Eids end the day BEFORE the first Eid day: nothing is published on or after the Eid.
 */
export function occasionWindows(key: OccasionKey, year: number): Window[] {
  if (key === "founding") return [{ start: iso(year, 2, 15), end: iso(year, 2, 22) }];
  if (key === "national") return [{ start: iso(year, 9, 16), end: iso(year, 9, 23) }];
  if (key === "flag") return [{ start: iso(year, 3, 4), end: iso(year, 3, 11) }];
  if (key === "mothers") return [{ start: iso(year, 3, 14), end: iso(year, 3, 21) }];
  if (key === "ramadan") { const span = hijriMonthSpan(year, 9); return span ? [{ start: shiftIso(span.start, -7), end: span.end }] : []; }
  if (key === "eid_fitr") { const first = hijriDay(year, 10, 1); return first ? [{ start: shiftIso(first, -7), end: shiftIso(first, -1) }] : []; }
  const eidDay = hijriDay(year, 12, 10);
  return eidDay ? [{ start: shiftIso(eidDay, -7), end: shiftIso(eidDay, -1) }] : [];
}

export const OCCASION_LABEL: Record<OccasionKey, string> = {
  founding: "يوم التأسيس", national: "اليوم الوطني", flag: "يوم العلم", mothers: "عيد الأم", ramadan: "رمضان", eid_fitr: "عيد الفطر", eid_adha: "عيد الأضحى",
};
const PATTERNS: [OccasionKey, RegExp][] = [
  ["founding", /تأسيس|يوم بدينا|FOUND-/i],
  ["national", /اليوم الوطني|يوم الوطن/],
  ["flag", /يوم العلم/],
  ["mothers", /عيد الأم|عيد الام|يوم الأم|يوم الام|(?:^|\s)MOM-/i],
  ["eid_fitr", /عيد الفطر|معايدة|العيد|عيدكم|عيديه|عيدية|(?:^|\s)EID-/i],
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
const clip = (w: Window, within: Window): Window => ({ start: w.start > within.start ? w.start : within.start, end: w.end < within.end ? w.end : within.end });
/** Does the occasion (in any year touching the publishing window) overlap the window? Covered years are skipped unless asked. */
export function occasionFitsWindow(key: OccasionKey, window: Window, includeCovered = false) {
  const y0 = Number(window.start.slice(0, 4)), y1 = Number(window.end.slice(0, 4));
  for (let y = y0; y <= y1; y++) {
    if (!includeCovered && isCovered(key, y)) continue;
    if (occasionWindows(key, y).some((w) => overlaps(w, window))) return true;
  }
  return false;
}

/** Occasions to request for an agenda window: not yet covered, with the part of their publish window inside it. */
export function occasionsInWindow(window: Window) {
  const out: { key: OccasionKey; label: string; start: string; end: string; blocks: string[] | null }[] = [];
  const y0 = Number(window.start.slice(0, 4)), y1 = Number(window.end.slice(0, 4));
  for (const key of Object.keys(OCCASION_LABEL) as OccasionKey[]) for (let y = y0; y <= y1; y++) {
    if (isCovered(key, y)) continue;
    for (const w of occasionWindows(key, y)) if (overlaps(w, window)) { const c = clip(w, window); out.push({ key, label: OCCASION_LABEL[key], start: c.start, end: c.end, blocks: OCCASION_BLOCKS[key] || null }); }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/**
 * Season verdict for one idea against the agenda's publishing window.
 *  - neutral: no occasion in its title, usable any time
 *  - fits: about an occasion that falls inside the window and still needs content
 *  - covered: its occasion falls inside the window but its agenda/campaign already exist (not requested again)
 *  - outside: its occasion does not fall inside the window (must NOT be used in this agenda)
 */
export function seasonVerdict(idea: { title?: string; code?: string }, window: Window) {
  const keys = ideaOccasions(idea);
  if (!keys.length) return { verdict: "neutral" as const, occasions: [] as OccasionKey[] };
  const inside = keys.filter((k) => occasionFitsWindow(k, window));
  if (inside.length) return { verdict: "fits" as const, occasions: inside };
  const covered = keys.filter((k) => occasionFitsWindow(k, window, true));
  return covered.length ? { verdict: "covered" as const, occasions: covered } : { verdict: "outside" as const, occasions: keys };
}
