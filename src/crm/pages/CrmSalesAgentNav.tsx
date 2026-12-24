import { useEffect, useRef, type ComponentType, type ReactNode, type TouchEvent } from "react";
import { CaretLeft, CaretRight } from "@phosphor-icons/react";

export type DeckItem = { key: string; label: string; icon: ComponentType<{ size?: number; weight?: "regular" | "fill" | "duotone" | "bold" }> };

/** كل قسم بيجاوب على سؤال واحد، علشان الصفحة تتفهم من غير شرح. */
const ABOUT: Record<string, { short: string; question: string; hint: string }> = {
  live: { short: "المستنيين والمتأخرين", question: "مين محتاج رد دلوقتي؟", hint: "ابدأ بالأحمر: عملاء مستنيين رد، وبعدهم المتابعات اللي فات ميعادها." },
  calls: { short: "السنترال وتحليله", question: "العملاء قالوا إيه في التليفون؟", hint: "كل مكالمة ومين رد، واللي اتفرغت منها تفتحها تشوف تحليلها." },
  daily: { short: "يوم بيوم", question: "مين محتاج متابعة النهارده؟", hint: "ملاحظات لكل مندوب ولكل فرع، ومعاها اللي يتعمل." },
  weekly: { short: "مقارنة بالأسبوع اللي قبله", question: "مين بيتحسن ومين بيتراجع؟", hint: "الأخضر تحسن، والبرتقالي محتاج كلام مع المندوب." },
  closures: { short: "ليه العميل اتقفل", question: "هل الإقفال كان صح؟", hint: "دوس على الحالة تشوف الملاحظات والشات والمكالمات اللي بني عليها الحكم." },
  sales: { short: "الفروع والمصادر", question: "البيع جاي منين؟", hint: "التحويل = العملاء اللي اشتروا من إجمالي العملاء." },
  reps: { short: "أداء كل مندوب", question: "كل مندوب شغله عامل إيه؟", hint: "«مش مربوط» معناها مالوش تحويلة، مش إنه ما اتكلمش." },
  managers: { short: "أداء كل فرع", question: "كل فرع ماشي إزاي؟", hint: "مبيعات الفرع، والمتأخر عند مين." },
  ideas: { short: "بطاقات من المحادثات", question: "العميل بيفكر إزاي؟", hint: "إيه اللي شجّعه وإيه اللي وقفه، وأنماط تتحول لمحتوى." },
  training: { short: "خطة كل مندوب", question: "كل مندوب يتدرب على إيه؟", hint: "دوس على اسم المندوب تشوف خطة الأسبوع." },
  ask: { short: "سؤال وجواب", question: "عايز تسأل المدير عن إيه؟", hint: "بيجاوب من أرقام السيستم بس." },
  settings: { short: "التشغيل والتكلفة", question: "المدير شغال على إيه؟", hint: "مفاتيح التشغيل وحدود التكلفة ومين بنتابعه." },
};

const ORDER = Object.keys(ABOUT);

/** شريط أقسام المدير: كل الأقسام في صف واحد من غير تقسيمات، والمفتوح مضيء. */
export function SectionDeck({ items, active, onSelect }: { items: readonly DeckItem[]; active: string; onSelect: (key: string) => void }) {
  const activeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { activeRef.current?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" }); }, [active]);
  const ordered = ORDER.flatMap((key) => items.filter((item) => item.key === key));

  return (
    <nav className="sa-rail" aria-label="أقسام مدير المبيعات">
      {ordered.map(({ key, label, icon: Icon }) => (
        <button key={key} type="button" data-key={key} title={ABOUT[key]?.short} ref={key === active ? activeRef : undefined} aria-current={key === active ? "page" : undefined} onClick={() => onSelect(key)}>
          <i><Icon size={22} weight={key === active ? "fill" : "duotone"} /></i>
          <b>{label}</b>
        </button>
      ))}
    </nav>
  );
}

/** عنوان القسم + التنقل بالسحب (موبايل) أو الأسهم (لوحة المفاتيح). */
export function SwipeStage({ items, active, onSelect, children }: { items: readonly DeckItem[]; active: string; onSelect: (key: string) => void; children: ReactNode }) {
  const order = ORDER.filter((key) => items.some((item) => item.key === key));
  const index = order.indexOf(active);
  const previous = order[index - 1];
  const next = order[index + 1];
  const start = useRef<{ x: number; y: number } | null>(null);
  const label = (key?: string) => items.find((item) => item.key === key)?.label || "";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).closest("input, textarea, select, [contenteditable]") || event.altKey || event.ctrlKey || event.metaKey) return;
      // الصفحة من اليمين للشمال: السهم الشمال = التالي.
      if (event.key === "ArrowLeft" && next) onSelect(next);
      if (event.key === "ArrowRight" && previous) onSelect(previous);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, previous, onSelect]);

  function onTouchStart(event: TouchEvent) {
    // ما نسرقش السحب من الجداول والقوائم اللي بتتسحب بالعرض.
    if ((event.target as HTMLElement).closest("input, textarea, select, .sa-hours, .sa-seg, table")) return;
    start.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  }
  function onTouchEnd(event: TouchEvent) {
    const from = start.current;
    start.current = null;
    if (!from) return;
    const dx = event.changedTouches[0].clientX - from.x;
    const dy = event.changedTouches[0].clientY - from.y;
    if (Math.abs(dx) < 80 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
    if (dx > 0 && next) onSelect(next);
    if (dx < 0 && previous) onSelect(previous);
  }

  return (
    <div className="sa-stage" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <header className="sa-question" key={`q-${active}`}>
        <div>
          <h2>{ABOUT[active]?.question}</h2>
          <p>{ABOUT[active]?.hint}</p>
        </div>
        <div className="sa-steps">
          <button type="button" disabled={!previous} onClick={() => previous && onSelect(previous)} title={label(previous)} aria-label={`القسم السابق ${label(previous)}`}><CaretRight size={16} weight="bold" /></button>
          <span>{index + 1} من {order.length}</span>
          <button type="button" disabled={!next} onClick={() => next && onSelect(next)} title={label(next)} aria-label={`القسم التالي ${label(next)}`}><CaretLeft size={16} weight="bold" /></button>
        </div>
      </header>
      <div className="sa-view" key={active}>{children}</div>
    </div>
  );
}
