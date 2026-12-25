import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowsClockwise, Barbell, CaretDown, ChartLineUp, ChatCircleText, Check, CheckCircle, Copy, Hourglass, Printer, Target, X, XCircle } from "@phosphor-icons/react";
import { crmFetch } from "../api";
import "./CrmSalesAgentTraining.css";

// drill: الخطط اللي اتعملت قبل الشكل المبسط.
type Point = { title: string; evidence: string; steps?: string[]; drill?: string; phrases: string[]; examples: Array<{ wants: string; did: string; better: string }> };
type Example = { wants: string; did: string; better: string };
type Weakness = { skill: string; count: number; problem: string; coach: string; examples: Example[] };
type Progress = { cards: number; rows: Array<{ skill: string; before: number; now: number }> };
type Plan = { summary: string; followup: string; points: Point[]; diagnosis?: { strength: string; sold: number; weaknesses: Weakness[]; progress?: Progress; checked?: string[] } };
type Row = { id: string; name: string; branch: string; isManager?: boolean; weekFrom: string | null; cards: number; plan: Plan | null };
export type TrainingData = { weekFrom: string; minCards: number; skills?: Record<string, string>; admin: boolean; pending: number; rows: Row[] };

const day = (value: string, offset = 0) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "long", timeZone: "UTC" });
};
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((part) => part.replace(/^ال(?=.)/, "")[0]).join(" ");
// أرقام البطاقات الداخلية (#5 و#7) مالهاش معنى للي بيقرا الخطة.
const readable = (text: string) => text.replace(/\s*\([^()]*#\d[^()]*\)/g, "");
const headline = (text: string) => text.replace(/^\s*أهم حاجة يشتغل عليها\s*(إنه|:)?\s*/, "");

function Phrase({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <li>
      <span>{text}</span>
      <button type="button" aria-label="نسخ الجملة" title="نسخ" onClick={() => void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
        {copied ? <Check size={15} weight="bold" /> : <Copy size={15} />}
      </button>
    </li>
  );
}

function PointView({ point, index }: { point: Point; index: number }) {
  const [open, setOpen] = useState(index === 0);
  const steps = point.steps?.length ? point.steps : point.drill ? [point.drill] : [];
  const example = point.examples[0];
  return (
    <article className="tp-point" data-first={index === 0}>
      <button type="button" className="tp-point-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="tp-number">{index + 1}</span>
        <span><small>{index === 0 ? "ركّز على دي الأسبوع ده" : "بعدها"}</small><b>{point.title}</b></span>
        <CaretDown size={18} />
      </button>
      {open ? (
        <div className="tp-point-body">
          <p className="tp-why">{readable(point.evidence)}</p>
          {steps.length ? <div><h4><Barbell size={18} weight="duotone" />اعمل كده</h4><ol>{steps.map((step) => <li key={step}>{step}</li>)}</ol></div> : null}
          {point.phrases.length ? <div><h4><ChatCircleText size={18} weight="duotone" />قول للعميل</h4><ul>{point.phrases.map((phrase) => <Phrase key={phrase} text={phrase} />)}</ul></div> : null}
          {example ? (
            <details>
              <summary>مثال من محادثاتك</summary>
              <p className="tp-wants"><b>العميل:</b> {example.wants}</p>
              <p className="tp-did"><XCircle size={17} weight="fill" /><span><b>إنت عملت:</b> {example.did}</span></p>
              <p className="tp-better"><CheckCircle size={17} weight="fill" /><span><b>الأحسن:</b> {example.better}</span></p>
            </details>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function PlanView({ row, plan }: { row: Row; plan: Plan }) {
  return (
    <section className="tp-plan" aria-label={`خطة ${row.name}`}>
      <header className="tp-hero">
        <i className="tp-avatar large">{initials(row.name)}</i>
        <div><h2>{row.name}</h2><p>{row.branch}</p></div>
        <div className="tp-goal"><Target size={22} weight="duotone" /><div><b>هدفك الأسبوع ده</b><p>{headline(plan.summary)}</p></div></div>
      </header>
      {plan.followup ? (
        <div className="tp-follow"><ChartLineUp size={20} weight="duotone" /><div><b>الأسبوع اللي فات</b><p>{readable(plan.followup)}</p></div></div>
      ) : null}
      {plan.points.map((point, index) => <PointView key={point.title} point={point} index={index} />)}
    </section>
  );
}

const share = (row: Row, weakness: Weakness) => Math.round((weakness.count / Math.max(row.cards, 1)) * 100);
const level = (percent: number) => (percent >= 30 ? "high" : percent >= 15 ? "mid" : "low");
// المعروض مستوى المهارة (الأعلى أحسن) = المحادثات اللي ما ظهرش فيها الغلط. اللون من نسبة الغلط.
const score = (row: Row, weakness: Weakness) => 100 - share(row, weakness);
// الخطط اللي اتعملت قبل المهارات المضافة اتقيمت على القايمة الثابتة بس.
const FIXED_SKILLS = ["answer", "needs", "qualify", "alternative", "objection", "next_step", "close"];
const checked = (row: Row, skill: string) => (row.plan?.diagnosis?.checked || FIXED_SKILLS).includes(skill);

/** خريطة الفريق: كل مندوب × كل مهارة، النسبة من محادثاته المقفولة. */
function TeamMap({ rows, skills, onPick }: { rows: Row[]; skills: Record<string, string>; onPick?: (id: string) => void }) {
  const diagnosed = rows.filter((row) => row.plan?.diagnosis);
  if (!diagnosed.length) return <div className="tp-empty"><Hourglass size={34} weight="duotone" /><b>الخريطة لسه ما اتعملتش</b><p>بتظهر أول ما الخطط تتجهز بالشكل الجديد.</p></div>;
  const totals = Object.keys(skills).map((skill) => {
    const found = diagnosed.flatMap((row) => row.plan!.diagnosis!.weaknesses.filter((item) => item.skill === skill).map((item) => ({ row, item })));
    const cards = diagnosed.filter((row) => checked(row, skill)).reduce((sum, row) => sum + row.cards, 0);
    return { skill, reps: found.length, percent: 100 - Math.round((found.reduce((sum, entry) => sum + entry.item.count, 0) / Math.max(cards, 1)) * 100) };
  }).filter((total) => total.reps).sort((a, b) => a.percent - b.percent);
  return (
    <section className="tp-map">
      <p className="tp-how">الرقم = مستواه في المهارة من محادثاته. <b>كل ما علي كان أحسن.</b></p>
      {totals[0] ? <p className="tp-team">أضعف مهارة في الفريق: <b>{skills[totals[0].skill]}</b>، محتاجة شغل عند {totals[0].reps} من {diagnosed.length}. دي تتعمل في تدريب جماعي.</p> : null}
      <div className="tp-scroll">
        <table>
          <thead><tr><th>الاسم</th><th>محادثات</th><th>اشترى</th>{totals.map((total) => <th key={total.skill}>{skills[total.skill]}</th>)}</tr></thead>
          <tbody>
            {diagnosed.map((row) => (
              <tr key={row.id}>
                <th>{onPick ? <button type="button" onClick={() => onPick(row.id)}>{row.name}</button> : row.name}<small>{row.isManager ? `مدير ${row.branch}` : row.branch}</small></th>
                <td>{row.cards}</td><td>{row.plan!.diagnosis!.sold}</td>
                {totals.map((total) => {
                  const item = row.plan!.diagnosis!.weaknesses.find((entry) => entry.skill === total.skill);
                  return <td key={total.skill} data-level={item ? level(share(row, item)) : undefined}>{item ? `${score(row, item)}%` : checked(row, total.skill) ? "100%" : "—"}</td>;
                })}
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th>الفريق</th><td /><td />{totals.map((total) => <td key={total.skill}>{total.percent}%</td>)}</tr></tfoot>
        </table>
      </div>
      <p className="tp-note">المستوى = نسبة محادثاته المقفولة (بيع أو من غير بيع) اللي ما ظهرش فيها ضعف في المهارة. 100% معناها ما ظهرش ضعف، و«—» لسه ما اتقيمتش. التحليل من الشات والملاحظات بس، مش المكالمات.</p>
    </section>
  );
}

// أقل من كده النسبة بتتغير بمحادثة واحدة فما يتبنيش عليها حكم.
const ENOUGH_NEW = 5;
const trend = (item: { before: number; now: number }) => (item.now <= item.before - 10 ? "better" : item.now >= item.before + 10 ? "worse" : "same");
const TREND = { better: "اتحسن", worse: "نزل", same: "زي ما هو" };

function ProgressView({ progress, skills }: { progress?: Progress; skills: Record<string, string> }) {
  if (!progress) return <p className="tp-note">التحسن بيظهر مع خطة الأسبوع الجاي، من المحادثات اللي هتتقفل بعد الخطة دي.</p>;
  return (
    <div className="tp-progress">
      <h4>التحسن من الخطة اللي فاتت ({progress.cards} محادثة جديدة)</h4>
      {progress.cards < ENOUGH_NEW ? <p className="tp-note">المحادثات الجديدة قليلة، استنى قبل ما تحكم.</p> : null}
      <table>
        <thead><tr><th>المهارة</th><th>قبل</th><th>دلوقتي</th><th>النتيجة</th></tr></thead>
        <tbody>{progress.rows.map((item) => (
          <tr key={item.skill} data-trend={progress.cards < ENOUGH_NEW ? undefined : trend(item)}>
            <th>{skills[item.skill]}</th><td>{100 - item.before}%</td><td>{100 - item.now}%</td><td>{progress.cards < ENOUGH_NEW ? "—" : TREND[trend(item)]}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Diagnosis({ row, skills }: { row: Row; skills: Record<string, string> }) {
  const diagnosis = row.plan?.diagnosis;
  if (!diagnosis) return <div className="tp-empty"><Hourglass size={34} weight="duotone" /><b>{row.name}</b><p>التقييم بيظهر أول ما خطته تتجهز بالشكل الجديد.</p></div>;
  return (
    <section className="tp-plan" aria-label={`تقييم ${row.name}`}>
      <div className="tp-diag-head"><p className="tp-how">النسبة = مستواه في المهارة. <b>الأعلى أحسن.</b></p><h3>{row.name}</h3><p>{row.cards} محادثة مقفولة، اشترى منهم {diagnosis.sold}</p>{diagnosis.strength ? <p className="tp-strength"><CheckCircle size={17} weight="fill" />{diagnosis.strength}</p> : null}</div>
      <ProgressView progress={diagnosis.progress} skills={skills} />
      {diagnosis.weaknesses.map((item) => (
        <article className="tp-weak" key={item.skill} data-level={level(share(row, item))}>
          <header><b>{skills[item.skill]}</b><span>{score(row, item)}% (ناقصة في {item.count} محادثة)</span></header>
          <p>{item.problem}</p>
          <p className="tp-coach"><b>اشتغل معاه:</b> {item.coach}</p>
          <details>
            <summary>أمثلة من محادثاته</summary>
            {item.examples.map((example, index) => (
              <div key={index}>
                <p className="tp-wants"><b>العميل:</b> {example.wants}</p>
                <p className="tp-did"><XCircle size={17} weight="fill" /><span><b>المندوب:</b> {example.did}</span></p>
                <p className="tp-better"><CheckCircle size={17} weight="fill" /><span><b>الأحسن:</b> {example.better}</span></p>
              </div>
            ))}
          </details>
        </article>
      ))}
    </section>
  );
}

type PrintWhat = "weak" | "plan" | "both";
const PRINT_CHOICES: Array<[PrintWhat, string]> = [["weak", "نقاط الضعف"], ["plan", "خطة المندوب"], ["both", "الاتنين"]];
const printable = (row: Row, what: PrintWhat) => Boolean(row.plan) && (what !== "weak" || Boolean(row.plan?.diagnosis));

function PrintMenu({ label, disabled, onPick }: { label: string; disabled: boolean; onPick: (what: PrintWhat) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="tp-print-menu">
      <button type="button" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}><Printer size={16} />{label}<CaretDown size={14} /></button>
      {open ? <span role="menu">{PRINT_CHOICES.map(([key, text]) => <button key={key} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(key); }}>{text}</button>)}</span> : null}
    </span>
  );
}

function SheetHead({ row, title, week }: { row: Row; title: string; week: string }) {
  return (
    <header className="tp-sheet-head">
      <div><small>{title}</small><h1>{row.name}</h1><p>{row.isManager ? `مدير ${row.branch}` : row.branch} · {week}</p></div>
      <img src="/logo.png" alt="MZJ" />
    </header>
  );
}

/** تقرير نقاط الضعف بأمثلتها، للمدرب. */
function WeakSheet({ row, week, skills }: { row: Row; week: string; skills: Record<string, string> }) {
  const diagnosis = row.plan!.diagnosis!;
  return (
    <section className="tp-sheet">
      <SheetHead row={row} title="تقرير نقاط الضعف" week={week} />
      <div className="tp-sheet-facts">
        <div><b>{row.cards}</b><span>محادثة مقفولة اتحللت</span></div>
        <div><b>{diagnosis.sold}</b><span>اشترى منهم</span></div>
        <div><b>{diagnosis.weaknesses.length}</b><span>نقاط ضعف</span></div>
      </div>
      {diagnosis.strength ? <p className="tp-sheet-strength"><b>بيعمل كويس:</b> {diagnosis.strength}</p> : null}
      {diagnosis.progress ? <ProgressView progress={diagnosis.progress} skills={skills} /> : null}
      <h2>الملخص</h2>
      <table className="tp-sheet-summary">
        <thead><tr><th>المهارة</th><th>مستواه (الأعلى أحسن)</th><th>ناقصة في</th></tr></thead>
        <tbody>{diagnosis.weaknesses.map((item) => (
          <tr key={item.skill}><th>{skills[item.skill]}</th><td><span><i style={{ width: `${score(row, item)}%` }} /></span><b>{score(row, item)}%</b></td><td>{item.count} من {row.cards}</td></tr>
        ))}</tbody>
      </table>
      <h2>التفاصيل والأمثلة</h2>
      {diagnosis.weaknesses.map((item, index) => (
        <article key={item.skill} className="tp-sheet-weak">
          <h3><span>{index + 1}</span>{skills[item.skill]}<em>{score(row, item)}%</em></h3>
          <p><b>المشكلة:</b> {item.problem}</p>
          <p><b>إزاي تشتغل عليها:</b> {item.coach}</p>
          {item.examples.length ? (
            <table>
              <thead><tr><th>العميل كان عايز</th><th>اللي حصل</th><th>الأحسن</th></tr></thead>
              <tbody>{item.examples.map((example, at) => <tr key={at}><td>{example.wants}</td><td>{example.did}</td><td>{example.better}</td></tr>)}</tbody>
            </table>
          ) : null}
        </article>
      ))}
    </section>
  );
}

/** ورقة المندوب: خطته بس، من غير تقييم المدرب. */
function PlanSheet({ row, week }: { row: Row; week: string }) {
  const plan = row.plan!;
  return (
    <section className="tp-sheet">
      <SheetHead row={row} title="خطة التدريب الأسبوعية" week={week} />
      <p className="tp-sheet-goal"><small>هدفك الأسبوع ده</small>{headline(plan.summary)}</p>
      {plan.followup ? <p className="tp-sheet-strength"><b>الأسبوع اللي فات:</b> {readable(plan.followup)}</p> : null}
      {plan.points.map((point, index) => {
        const example = point.examples[0];
        return (
          <article key={point.title} className="tp-sheet-weak">
            <h3><span>{index + 1}</span>{point.title}</h3>
            <p>{readable(point.evidence)}</p>
            <h4>اعمل كده</h4>
            <ul className="tp-sheet-steps">{(point.steps?.length ? point.steps : point.drill ? [point.drill] : []).map((step) => <li key={step}>{step}</li>)}</ul>
            {point.phrases.length ? <><h4>قول للعميل</h4>{point.phrases.map((phrase) => <p key={phrase} className="tp-sheet-phrase">«{phrase}»</p>)}</> : null}
            {example ? (
              <table>
                <thead><tr><th>العميل</th><th>إنت عملت</th><th>الأحسن</th></tr></thead>
                <tbody><tr><td>{example.wants}</td><td>{example.did}</td><td>{example.better}</td></tr></tbody>
              </table>
            ) : null}
          </article>
        );
      })}
    </section>
  );
}

function RepCard({ row, skills, onOpen }: { row: Row; skills: Record<string, string>; onOpen: () => void }) {
  const diagnosis = row.plan?.diagnosis;
  const worst = diagnosis?.weaknesses[0];
  return (
    <button type="button" className="tp-card" data-level={worst ? level(share(row, worst)) : undefined} onClick={onOpen}>
      <span className="tp-card-head">
        <i className="tp-avatar">{initials(row.name)}</i>
        <span><b>{row.name}{row.isManager ? <em className="tp-role">مدير الفرع</em> : null}</b><small>{row.plan ? `${row.cards} محادثة${diagnosis ? ` · اشترى ${diagnosis.sold}` : ""}` : "لسه مفيش خطة"}</small></span>
      </span>
      {diagnosis?.progress && diagnosis.progress.cards >= ENOUGH_NEW ? (
        <span className="tp-card-progress">اتحسن في {diagnosis.progress.rows.filter((item) => trend(item) === "better").length} من {diagnosis.progress.rows.length}</span>
      ) : null}
      {diagnosis ? diagnosis.weaknesses.slice(0, 3).map((item) => (
        <span className="tp-meter" key={item.skill} data-level={level(share(row, item))}>
          <span><span>{skills[item.skill]}</span><b>{score(row, item)}%</b></span>
          <i><i style={{ width: `${score(row, item)}%` }} /></i>
        </span>
      )) : row.plan ? <span className="tp-card-points">{row.plan.points.map((point) => <span key={point.title}>{point.title}</span>)}</span> : null}
    </button>
  );
}

/** عمود لكل فرع، وكارت لكل مندوب بأهم 3 نقط ضعف. */
function Board({ rows, skills, onOpen }: { rows: Row[]; skills: Record<string, string>; onOpen: (id: string) => void }) {
  return (
    <div className="tp-board">
      {[...new Set(rows.map((row) => row.branch))].map((branch) => {
        const reps = rows.filter((row) => row.branch === branch);
        const counts = new Map<string, number>();
        reps.forEach((row) => row.plan?.diagnosis?.weaknesses.forEach((item) => counts.set(item.skill, (counts.get(item.skill) || 0) + item.count)));
        const top = [...counts].sort((a, b) => b[1] - a[1])[0];
        return (
          <section className="tp-column" key={branch} aria-label={branch}>
            <header><h3>{branch}</h3><span>{reps.length}</span>{top ? <p>أضعف مهارة: {skills[top[0]]}</p> : null}</header>
            {reps.map((row) => <RepCard key={row.id} row={row} skills={skills} onOpen={() => onOpen(row.id)} />)}
          </section>
        );
      })}
    </div>
  );
}

function NoPlan({ row, minCards }: { row: Row; minCards: number }) {
  return <div className="tp-empty"><Hourglass size={34} weight="duotone" /><b>{row.name}</b><p>لسه مفيش خطة. بتطلع أول سبت بعد ما يبقى عنده {minCards} محادثات مقفولة ومتحللة.</p></div>;
}

export function TrainingTab({ data, onReload }: { data: TrainingData; onReload: () => void }) {
  const [selected, setSelected] = useState("");
  const [running, setRunning] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<"board" | "map">("board");
  const [detail, setDetail] = useState<"weak" | "plan">("weak");
  const [printing, setPrinting] = useState<{ who: "one" | "all" | "map"; what: PrintWhat } | null>(null);
  useEffect(() => {
    if (!printing) return;
    document.body.classList.add("tp-printing");
    const done = () => setPrinting(null);
    window.addEventListener("afterprint", done);
    const timer = setTimeout(() => window.print(), 100);
    return () => { clearTimeout(timer); window.removeEventListener("afterprint", done); document.body.classList.remove("tp-printing"); };
  }, [printing]);
  useEffect(() => {
    if (!selected) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setSelected(""); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [selected]);
  const skills = data.skills || {};
  const withPlan = data.rows.filter((row) => row.plan);
  const team = data.rows.length > 1;
  const current = team ? data.rows.find((row) => row.id === selected) : data.rows[0];
  // خطة من الشكل القديم مفيهاش تقييم، فنفتح على الخطة نفسها.
  const open = (id: string) => {
    const plan = data.rows.find((row) => row.id === id)?.plan;
    setSelected(id);
    setDetail(plan && !plan.diagnosis ? "plan" : "weak");
  };

  // كل خطة بتاريخ أسبوعها هي: الخطة القديمة ما تاخدش تاريخ الأسبوع الحالي.
  const weekOf = (row: Row) => { const from = row.weekFrom || data.weekFrom; return `من ${day(from)} إلى ${day(from, 6)}`; };
  const oldWeek = (row: Row) => (row.weekFrom && row.weekFrom !== data.weekFrom ? <p className="tp-old-week">خطة سابقة: {weekOf(row)}</p> : null);
  const sheets = (rows: Row[], what: PrintWhat) => rows.filter((row) => printable(row, what)).flatMap((row) => [
    what !== "plan" && row.plan!.diagnosis ? <WeakSheet key={`${row.id}-weak`} row={row} week={weekOf(row)} skills={skills} /> : null,
    what !== "weak" ? <PlanSheet key={`${row.id}-plan`} row={row} week={weekOf(row)} /> : null,
  ]);

  async function build() {
    setRunning(true); setError("");
    try {
      let remaining = data.pending;
      // كل طلب بيجهز 3 مناديب؛ بنكمل لحد ما يخلصوا أو يقف التقدم.
      while (remaining > 0) {
        const result = await crmFetch<{ made: number; remaining: number }>("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action: "training" }) });
        remaining = result.remaining;
        setLeft(remaining);
        if (!result.made) break;
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تجهيز الخطط");
    } finally {
      setRunning(false); setLeft(null);
      onReload();
    }
  }

  return (
    <div className="tp">
      <div className="tp-top">
        <div><h2>خطة التدريب الأسبوعية</h2><p>من {day(data.weekFrom)} إلى {day(data.weekFrom, 6)}</p></div>
        {data.rows.length > 1 ? <dl><div><dt>خطط جاهزة</dt><dd>{withPlan.length}</dd></div><div><dt>متدربين</dt><dd>{data.rows.length}</dd></div><div><dt>محادثات متحللة</dt><dd>{data.rows.reduce((sum, row) => sum + row.cards, 0)}</dd></div></dl> : null}
      </div>
      {data.admin && data.pending ? (
        <div className="sa-callout">
          <span>{running ? `بيجهز الخطط... فاضل ${left ?? data.pending}` : `${data.pending} خطة محتاجة تتجهز أو تتجدد بالشكل الجديد.`}</span>
          <button type="button" className="sa-training-build" onClick={() => void build()} disabled={running}><ArrowsClockwise size={15} />جهّز الخطط دلوقتي</button>
        </div>
      ) : null}
      {error ? <div className="sa-error" role="alert">{error}</div> : null}
      {team ? (
        <div className="tp-bar">
          <div role="tablist">
            {([["board", "الفروع"], ["map", "مقارنة المهارات"]] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => setView(key)}>{label}</button>)}
          </div>
          <div>
            {view === "map"
              ? <button type="button" onClick={() => setPrinting({ who: "map", what: "weak" })} disabled={!data.rows.some((row) => row.plan?.diagnosis)}><Printer size={16} />اطبع المقارنة</button>
              : <PrintMenu label="اطبع للكل" disabled={!withPlan.length} onPick={(what) => setPrinting({ who: "all", what })} />}
          </div>
        </div>
      ) : null}
      {printing ? createPortal(
        <div className="tp-print" dir="rtl">
          {printing.who === "map" ? <TeamMap rows={data.rows} skills={skills} /> : sheets(printing.who === "one" && current ? [current] : withPlan, printing.what)}
        </div>, document.body) : null}
      {!data.rows.length ? <p className="sa-quiet">مفيش مناديب في نطاقك</p>
        : !team ? (current?.plan ? <div className="tp-single">{oldWeek(current)}<PlanView row={current} plan={current.plan} /></div> : <NoPlan row={current!} minCards={data.minCards} />)
        : view === "map" ? <TeamMap rows={data.rows} skills={skills} onPick={(id) => { open(id); }} />
        : <Board rows={data.rows} skills={skills} onOpen={(id) => { open(id); }} />}
      {team && current ? createPortal(
        // برّه الصفحة: حركة ظهور .sa-view بتخلي position:fixed يتحسب من جواها فاللوحة تتقص.
        <div className="sa tp-overlay" dir="rtl" onClick={() => setSelected("")}>
          <div className="tp-drawer" role="dialog" aria-modal="true" aria-label={current.name} onClick={(event) => event.stopPropagation()}>
            <div className="tp-bar">
              <div role="tablist">
                {([["weak", "نقط الضعف"], ["plan", "خطة المندوب"]] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={detail === key} onClick={() => setDetail(key)}>{label}</button>)}
              </div>
              <div>
                <PrintMenu label="اطبع" disabled={!current.plan} onPick={(what) => setPrinting({ who: "one", what })} />
                <button type="button" aria-label="إغلاق" onClick={() => setSelected("")}><X size={16} /></button>
              </div>
            </div>
            {!current.plan ? <NoPlan row={current} minCards={data.minCards} />
              : detail === "weak" ? <>{oldWeek(current)}<Diagnosis key={current.id} row={current} skills={skills} /></>
              : <>{oldWeek(current)}<PlanView key={current.id} row={current} plan={current.plan} /></>}
          </div>
        </div>, document.body) : null}
    </div>
  );
}
