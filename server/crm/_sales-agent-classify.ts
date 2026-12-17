/**
 * تصنيف إقفال «غير مؤهل» من ملاحظات المندوب ورسائل الشات وتوقيتاتها.
 * دوال نقية بدون قاعدة بيانات وبدون API، حتى يعمل التقرير والـAPI مقفول.
 */
export const CATEGORIES = {
  finance: "تمويل أو ميزانية",
  not_customer: "ليس عميلاً أصلاً",
  unavailable: "السيارة غير متوفرة",
  used: "يريد سيارة مستعملة",
  unreachable: "لا يرد أو الجوال مغلق",
  bought_elsewhere: "اشترى من جهة أخرى",
  no_reason: "بدون سبب مكتوب",
  other: "سبب جديد",
} as const;
export type Category = keyof typeof CATEGORIES;

export const VERDICTS = {
  review: "محتاج مراجعة",
  alternative: "كان ممكن يتعرض بديل",
  sound: "إقفال سليم",
  praise: "شغل ممتاز",
  not_counted: "لا يُحسب على المندوب",
} as const;
export type Verdict = keyof typeof VERDICTS;

export type ClosureMessage = { at: string; inbound: boolean; human: boolean; body: string; by: string };
export type ClosureEvidence = { notes: string; messages: ClosureMessage[]; closedAt: string };
export type ClosureReview = { category: Category; reason: string; verdict: Verdict; summary: string };

const REJECTION = /تعذر\s+إكمال\s+طلبك\s+بسبب\s*:?/;
const UNREACHED_TEMPLATE = /لم\s+نتمكن\s+من\s+الوصول/;
const AUTO_TEMPLATE = /تم\s+استلام\s+الطلب|سيتم\s+التواصل\s+معك\s+قريب|لم\s+نتمكن\s+من\s+الوصول/;

function normalize(text: string) {
  return String(text || "").replace(/[\u064B-\u065F\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
}

// الأنماط تُطابق على نص مُوحّد (ا بدل أ/إ/آ، ي بدل ى، ه بدل ة).
const RULES: Array<[Category, RegExp]> = [
  ["not_customer", /لم يسجل|ماسجل|ما سجل|لم يطلب|ماطلبت|ما طلبت|لم اطلب|وظيف|شاغر|مسوق|تست|غير مهتم بشرا|غير مهتم|لا يريد الشرا|عدم تسجيل|عدم التسجيل|بعدم التسجيل|عدم الاستفسار|استفسار فقط/],
  ["bought_elsewhere", /(^| )(و|ف)?اشتري( |$)|تم الشراء من|اخذ سياره من/],
  ["used", /مستعمل|مستخدمه/],
  ["finance", /التزام|ائتمان|استقطاع|راتب|تمويليه|الجهات التمويل|تجاوز العمر|العمر يتجاوز|رخصته منتهي|دفعه اولي|لا يسمح|لايسمح|مرفوض/],
  ["unavailable", /عدم توفر|عدم توافر|غير متوفر|مش متوفر|مش موجود/],
  ["unreachable", /لم يرد|لا يرد|مابيرد|لم يتم الرد|لا يوجد رد|مغلق|تعذر التواصل|تعذر الرد|تعزر الرد/],
];

export function noteEntries(notes: string) {
  return String(notes || "").split(/(?=\[\d{2}\/\d{2}\/\d{4}[^\]]*\])/).map((part) => part.trim()).filter(Boolean)
    .filter((part) => !/إجابات فورم/.test(part));
}

export function statedReason(evidence: ClosureEvidence) {
  const rejection = [...evidence.messages].reverse().find((m) => !m.inbound && REJECTION.test(m.body));
  const sent = rejection ? rejection.body.replace(/[\s\S]*?تعذر\s+إكمال\s+طلبك\s+بسبب\s*:?/, "").replace(/للمزيد من التفاصيل[\s\S]*$/, "").trim() : "";
  const entries = noteEntries(evidence.notes);
  const lastNote = (entries[entries.length - 1] || "").replace(/^\[[^\]]*\]\s*/, "").trim();
  return { sent, lastNote, rejectionAt: rejection?.at || "" };
}

function match(text: string): Category | null {
  const value = normalize(text);
  if (!value) return null;
  for (const [category, pattern] of RULES) if (pattern.test(value)) return category;
  return null;
}

export function classifyCategory(evidence: ClosureEvidence): Category {
  const { sent, lastNote } = statedReason(evidence);
  const inbound = evidence.messages.filter((m) => m.inbound).map((m) => m.body).join(" ");
  const notes = noteEntries(evidence.notes).join(" ");
  if (match(`${lastNote} ${sent}`) === "not_customer" || /وظيف|شاغر/.test(normalize(inbound))) return "not_customer";
  const found = match(lastNote) || match(sent) || match(notes);
  if (found) return found;
  return sent || lastNote ? "other" : "no_reason";
}

const ALTERNATIVE_TRIED = /اقترح|ترشيح|رشحت|طرح|بديل|عرضت|50\/50|بحثت|عن طريق شركته/;
const NOT_NEGOTIABLE = /تجاوز العمر|العمر يتجاوز|رخصته منتهي/;

export function reviewClosure(evidence: ClosureEvidence): ClosureReview {
  const category = classifyCategory(evidence);
  const { sent, lastNote, rejectionAt } = statedReason(evidence);
  const reason = (sent || lastNote || "").slice(0, 300);
  const all = normalize(`${noteEntries(evidence.notes).join(" ")} ${sent}`);
  const closedMs = Date.parse(evidence.closedAt);
  const findings: string[] = [];

  if (category === "finance") {
    const endMs = rejectionAt ? Date.parse(rejectionAt) : closedMs;
    const unreached = [...evidence.messages].reverse()
      .find((m) => !m.inbound && m.human && UNREACHED_TEMPLATE.test(m.body) && Date.parse(m.at) <= endMs);
    if (unreached) {
      const minutes = Math.round((endMs - Date.parse(unreached.at)) / 60_000);
      if (minutes <= 15) findings.push(`اتقفل بسبب تمويل بعد ${Math.max(1, minutes)} دقيقة من رسالة «لم نتمكن من الوصول إليكم». محتاج نعرف امتى اتقيّم العميل.`);
    }
  }
  if (/رفض الطلب من قبلكم/.test(normalize(sent)) && category === "finance") {
    findings.push("العميل اتبعتله «تم رفض الطلب من قبلكم»، لكن ملاحظة المندوب بتقول السبب تمويل أو راتب.");
  }
  const lastInbound = [...evidence.messages].reverse().find((m) => m.inbound);
  if (lastInbound && rejectionAt && Date.parse(lastInbound.at) > Date.parse(rejectionAt) && /اتصل|كلمني|ابي|أبي|ابغى|أبغى|متى|كم /.test(lastInbound.body)) {
    findings.push(`العميل بعت بعد رسالة الرفض: «${lastInbound.body.slice(0, 120)}».`);
  }
  if (category === "no_reason" && !evidence.messages.some((m) => !m.inbound && m.human && !AUTO_TEMPLATE.test(m.body))) {
    findings.push("اتقفل من غير ملاحظة ومن غير سبب في الشات.");
  }
  if (findings.length) return { category, reason, verdict: "review", summary: findings.join(" ") };

  if (category === "not_customer") return { category, reason, verdict: "not_counted", summary: "مش فرصة بيع حقيقية." };
  if (category === "other") return { category, reason, verdict: "review", summary: "سبب مش من الأسباب المعروفة. اقراه وشوف لو مقبول." };
  if (category === "finance" && !ALTERNATIVE_TRIED.test(all) && !NOT_NEGOTIABLE.test(all)) {
    return { category, reason, verdict: "alternative", summary: "اتقفل بسبب تمويل ومفيش في الملاحظات إنه اتعرض عليه سيارة أرخص أو دفعة أو نظام تاني." };
  }
  if (category === "unavailable" && !ALTERNATIVE_TRIED.test(all)) {
    return { category, reason, verdict: "alternative", summary: "اتقفل لعدم التوفر ومفيش في الملاحظات بحث عن السيارة أو عرض بديل." };
  }
  if (category === "bought_elsewhere") return { category, reason, verdict: "review", summary: "العميل اشترى من جهة تانية. يستاهل نعرف ضاع ليه." };
  return { category, reason, verdict: "sound", summary: "السبب واضح ومسجل." };
}

/** مفتاح ثابت للسبب الجديد، حتى يصل عنه تنبيه واحد لا تنبيه لكل عميل. */
export function reasonKey(reason: string) {
  return normalize(reason).replace(/[^\p{L}\p{N} ]/gu, "").slice(0, 80);
}
