import type { FitGroup } from "./_agent-platformfit.js";

/**
 * Caption rules (pure code, no database, no model). The model only drafts text; these rules decide whether a draft is allowed
 * to reach the approvals inbox. Source: the owner's caption template in the knowledge library («captions») and platform limits.
 */
export const CONTACT_PHONE = "920014635";
export const CONTACT_SITE = "mzjcars.com";
export const CONTACT_LINE = `📞 ${CONTACT_PHONE} | ${CONTACT_SITE}`;
const X_LINK_LENGTH = 23;

type Rule = { max: number; hashtagMin: number; hashtagMax: number; emoji: boolean; contact: boolean; exactHashtags?: string[] };
export const CAPTION_RULES: Record<FitGroup, Rule> = {
  facebook: { max: 2200, hashtagMin: 3, hashtagMax: 6, emoji: true, contact: true },
  instagram: { max: 2200, hashtagMin: 3, hashtagMax: 6, emoji: true, contact: true },
  // TikTok: exactly three hashtags (trend, idea topic, #MZJ).
  tiktok: { max: 2200, hashtagMin: 3, hashtagMax: 3, emoji: true, contact: true },
  // Snapchat content is capped at 160 characters in total (BulkPublish limit) and Snap's review dislikes website text, so no contact line.
  snapchat: { max: 160, hashtagMin: 2, hashtagMax: 4, emoji: true, contact: false },
  linkedin: { max: 3000, hashtagMin: 3, hashtagMax: 5, emoji: false, contact: true },
  youtube: { max: 2200, hashtagMin: 3, hashtagMax: 6, emoji: true, contact: true },
  google: { max: 1500, hashtagMin: 2, hashtagMax: 2, emoji: true, contact: true, exactHashtags: ["#MZJ", "#سيارات_السعودية"] },
  // X: 280 in total; a link counts as 23 characters whatever its length.
  x: { max: 280, hashtagMin: 2, hashtagMax: 3, emoji: true, contact: true },
};

const EMOJI = /\p{Extended_Pictographic}/u;
const PRICE = /\d[\d,٬.٠-٩]*\s*(ريال|ر\.?\s?س|SAR|﷼)/i;
const BANNED = /(أرخص|الأرخص|أقل سعر|أقل الأسعار|عرض خاص|خصم|تخفيض|متوفر الآن|متوفرة الآن|كل الفئات والألوان|ضعف المنافسين|ضمان الأسعار)/;

export function hashtagList(hashtags: string) {
  return String(hashtags || "").split(/\s+/).map((t) => t.trim()).filter(Boolean);
}

/** Length as the platform counts it (X counts the site as a 23-character link). */
export function countedLength(group: FitGroup, caption: string, hashtags: string) {
  let text = group === "snapchat" || group === "x" ? `${caption}\n${hashtags}` : caption;
  if (group === "x") text = text.split(CONTACT_SITE).join("x".repeat(X_LINK_LENGTH));
  return [...text.trim()].length;
}

export function validateCaption(group: FitGroup, caption: string, hashtags: string): string[] {
  const rule = CAPTION_RULES[group];
  const problems: string[] = [];
  const text = String(caption || "").trim(), tags = hashtagList(hashtags);
  if (!text) problems.push("الكابشن فارغ");
  if (!tags.length) problems.push("الهاشتاج فارغ");
  if (text) {
    if (countedLength(group, text, hashtags) > rule.max) problems.push(`الطول يتجاوز ${rule.max} حرفًا`);
    if (!rule.emoji && EMOJI.test(text)) problems.push("هذه المنصة بدون إيموجي");
    if (rule.contact && !(text.includes(CONTACT_PHONE) && text.includes(CONTACT_SITE))) problems.push("سطر التواصل ناقص");
    if (!rule.contact && (text.includes(CONTACT_SITE) || /https?:\/\//i.test(text))) problems.push("هذه المنصة بدون رابط الموقع");
    if (PRICE.test(text)) problems.push("يحتوي سعرًا");
    if (BANNED.test(text)) problems.push("يحتوي ادعاء أو عرضًا غير مسموح");
    if (/\n\s*\n\s*\n/.test(text)) problems.push("أسطر فارغة زائدة");
  }
  if (tags.some((t) => !/^#[^\s#]+$/.test(t))) problems.push("هاشتاج بصيغة غير صحيحة");
  if (new Set(tags.map((t) => t.toLowerCase())).size !== tags.length) problems.push("هاشتاج مكرر");
  if (tags.length && !tags.includes("#MZJ")) problems.push("#MZJ مطلوب");
  if (tags.length && (tags.length < rule.hashtagMin || tags.length > rule.hashtagMax)) problems.push(`عدد الهاشتاجات يجب أن يكون ${rule.hashtagMin === rule.hashtagMax ? rule.hashtagMin : `${rule.hashtagMin}–${rule.hashtagMax}`}`);
  if (rule.exactHashtags && tags.length && [...tags].sort().join(" ") !== [...rule.exactHashtags].sort().join(" ")) problems.push(`هاشتاج هذه المنصة: ${rule.exactHashtags.join(" ")}`);
  return problems;
}

export type CaptionDraft = { id: string; caption: string; hashtags: string };

/** Extracts the JSON array from a model reply (it may wrap it in a code fence or add a sentence around it). */
export function parseCaptionReply(reply: string): CaptionDraft[] {
  const text = String(reply || "");
  const start = text.indexOf("["), end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const rows = JSON.parse(text.slice(start, end + 1));
    if (!Array.isArray(rows)) return [];
    return rows.map((row) => ({ id: String(row?.id ?? "").trim(), caption: String(row?.caption ?? "").trim(), hashtags: String(row?.hashtags ?? "").trim().replace(/\s+/g, " ") }))
      .filter((row) => row.id);
  } catch { return []; }
}

export const GROUP_RULE_TEXT: Record<FitGroup, string> = {
  facebook: "فيسبوك: قالب كامل مع إيموجي",
  instagram: "إنستجرام: قالب كامل مع إيموجي",
  tiktok: "تيك توك: ثلاثة هاشتاجات بالضبط (ترند، محتوى الفكرة، #MZJ)",
  snapchat: "سناب: الكابشن والهاشتاج معًا لا يتجاوزان 160 حرفًا، بدون رابط الموقع ولا سطر تواصل",
  linkedin: `لينكد إن: بدون أي إيموجي حتى في سطر التواصل (اكتبه هكذا: ${CONTACT_PHONE} | ${CONTACT_SITE})، نبرة مؤسسية`,
  youtube: "يوتيوب: السطر الأول عنوان واضح للفيديو",
  google: "جوجل: سطران ثم سطر التواصل، والهاشتاج #MZJ #سيارات_السعودية فقط",
  x: "X: الكابشن والهاشتاج معًا لا يتجاوزان 280 حرفًا (الموقع يحسب 23 حرفًا)، فاختصر",
};

export function captionSystemPrompt(knowledge: string) {
  return `أنت كاتب محتوى لمعارض MZJ للسيارات في السعودية. تكتب كابشن وهاشتاج بلهجة سعودية طبيعية.
القالب: سطر افتتاحي بإيموجي فيه الفكرة، سطر للفكرة أو الفائدة، سطر دعوة هادئة بدون بيع مباشر، ثم سطر التواصل حرفيًا: ${CONTACT_LINE}
الهاشتاج: #MZJ #تاريخ_تثق_به #سيارات_السعودية + وسم أو وسمان خاصان بالفكرة (يتغير العدد حسب المنصة كما في قواعدها).
ممنوع: أسعار، أقساط، عروض، خصومات، ادعاء توفر أو أفضلية («أرخص»، «كل الفئات متوفرة»)، أسماء أشخاص من البريف، أي تاريخ.
اعتمد على نص الفكرة فقط ولا تخترع معلومة أو مواصفة غير مذكورة فيها.
اخرج مصفوفة JSON فقط بلا أي شرح: [{"id":"...","caption":"...","hashtags":"#MZJ #..."}] وعنصر لكل id مطلوب.
${knowledge ? `\nمرجع المالك (يتقدم على ما سبق عند التعارض):\n${knowledge.slice(0, 6000)}` : ""}`;
}
