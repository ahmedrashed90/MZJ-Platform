import { useRef, useState } from "react";
import { Phone, PhoneIncoming, PhoneOutgoing, PhoneX, UploadSimple } from "@phosphor-icons/react";
import { batchCdrRows, readCdrCsv } from "../../../shared/pbx-cdr";
import { crmFetch } from "../api";
import { CallAnalysis, CallPatterns, type CallCardView, type PatternsData } from "./CrmSalesAgentCallInsights";

type Call = {
  id: string; userId: string; agent: string; extension: string; direction: "in" | "out" | "missed"; answered: boolean;
  startedAt: string; talkSeconds: number; phone: string; customer: string; inCrm: boolean; needsCallback: boolean;
  analysis?: { status: string; card: CallCardView | null } | null;
};
export type CallsData = {
  agentSeenAt: string | null; agentSource: "office" | "email" | "push"; push?: { last?: { at: string; legs: number; fields?: string[]; sample?: string }; denied?: { at: string; scheme: string } }; startDate: string; testMode: boolean; patterns?: PatternsData; from: string; to: string; missedToCall: number; lastCallAt: string | null; lastImportAt: string | null; calls: Call[];
  reps: Array<{ id: string; name: string; extension: string; inAnswered: number; outTotal: number; outAnswered: number; talkSeconds: number; needsCallback: number }>;
};
type Summary = {
  saved: number; duplicates: number; beforeStart: number; total: number; missed: number;
  reps: Array<{ name: string; extension: string; inAnswered: number; outTotal: number; outAnswered: number; talkSeconds: number }>;
};

/** يجمع نتايج الدفعات: كل مكالمة كاملة جوه دفعة واحدة فالجمع سليم. */
function addSummary(total: Summary | null, next: Summary): Summary {
  if (!total) return next;
  return {
    saved: total.saved + next.saved, duplicates: total.duplicates + next.duplicates, beforeStart: total.beforeStart + next.beforeStart,
    total: total.total + next.total, missed: total.missed + next.missed,
    reps: total.reps.map((rep) => {
      const other = next.reps.find((item) => item.extension === rep.extension);
      return other ? { ...rep, inAnswered: rep.inAnswered + other.inAnswered, outTotal: rep.outTotal + other.outTotal, outAnswered: rep.outAnswered + other.outAnswered, talkSeconds: rep.talkSeconds + other.talkSeconds } : rep;
    }),
  };
}

function talk(seconds: number) {
  if (!seconds) return "—";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function when(value: string) {
  return new Intl.DateTimeFormat("ar-EG-u-nu-latn", { timeZone: "Asia/Riyadh", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function localPhone(phone: string) {
  return phone.startsWith("966") ? `0${phone.slice(3)}` : phone;
}

const KIND = {
  in: { label: "داخلة", icon: PhoneIncoming },
  out: { label: "صادرة", icon: PhoneOutgoing },
  missed: { label: "ماحدش رد", icon: PhoneX },
} as const;

type Filter = "all" | "callback" | "in" | "out" | "missed" | "new";

const FILTERS: Array<{ key: Filter; label: string; test: (call: Call) => boolean }> = [
  { key: "all", label: "الكل", test: () => true },
  { key: "callback", label: "محتاج إعادة اتصال", test: (call) => call.needsCallback },
  { key: "in", label: "داخلة", test: (call) => call.direction === "in" },
  { key: "out", label: "صادرة", test: (call) => call.direction === "out" },
  { key: "missed", label: "ماحدش رد", test: (call) => call.direction === "missed" },
  { key: "new", label: "أرقام مش في CRM", test: (call) => !call.inCrm },
];

const dayKey = (value: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(new Date(value));
const dayName = (value: string) => new Intl.DateTimeFormat("ar-EG-u-nu-latn", { timeZone: "Asia/Riyadh", weekday: "long", day: "numeric", month: "long" }).format(new Date(value));
// مواعيد الدوام، علشان يبان الفوات بيحصل في أنهي وقت.
const PERIODS: Array<{ label: string; test: (hour: number) => boolean }> = [
  { label: "من 9 الصبح لـ 12 الظهر", test: (hour) => hour >= 9 && hour < 12 },
  { label: "من 12 الظهر لـ 3 العصر", test: (hour) => hour >= 12 && hour < 15 },
  { label: "من 3 العصر لـ 9 بالليل", test: (hour) => hour >= 15 && hour < 21 },
  { label: "بره مواعيد الدوام", test: (hour) => hour < 9 || hour >= 21 },
];

const hourOf = (value: string) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Riyadh", hour: "2-digit", hourCycle: "h23" }).format(new Date(value)));
const clock = (value: string) => new Intl.DateTimeFormat("ar-EG-u-nu-latn", { timeZone: "Asia/Riyadh", hour: "numeric", minute: "2-digit" }).format(new Date(value));

export function CallsTab({ data, onImported }: { data: CallsData; onImported: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ name: string; batches: string[][][]; preview: Summary } | null>(null);
  const [result, setResult] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [agent, setAgent] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(30);
  const [period, setPeriod] = useState<number | null>(null);
  const [search, setSearch] = useState("");

  async function send(batches: string[][][], dryRun: boolean) {
    let total: Summary | null = null;
    for (const rows of batches) {
      total = addSummary(total, await crmFetch<Summary>("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action: "calls_import", rows, dryRun }) }));
    }
    return total as Summary;
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true); setError(""); setPending(null); setResult(null);
    try {
      const batches = batchCdrRows(readCdrCsv(await file.text()));
      if (!batches.length) throw new Error("الملف مفيهوش مكالمات");
      setPending({ name: file.name, batches, preview: await send(batches, true) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر قراءة الملف");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function save() {
    if (!pending) return;
    setBusy(true); setError("");
    try {
      setResult(await send(pending.batches, false));
      setPending(null);
      onImported();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر حفظ المكالمات. ارفع الملف تاني، المكالمات اللي اتحفظت مش هتتكرر.");
    } finally {
      setBusy(false);
    }
  }

  const base = data.calls.filter((call) => (!agent || call.userId === agent)
    && (!search.trim() || `${call.customer} ${localPhone(call.phone)} ${call.agent}`.includes(search.trim())));
  const inPeriod = base.filter((call) => period === null || PERIODS[period].test(hourOf(call.startedAt)));
  const calls = inPeriod.filter((call) => FILTERS.find((item) => item.key === filter)!.test(call));
  const days: Array<{ key: string; title: string; items: Call[] }> = [];
  for (const call of calls.slice(0, limit)) {
    const key = dayKey(call.startedAt);
    if (days[days.length - 1]?.key !== key) days.push({ key, title: dayName(call.startedAt), items: [] });
    days[days.length - 1].items.push(call);
  }
  const periods = PERIODS.map((item, index) => {
    const mine = base.filter((call) => call.direction !== "out" && item.test(hourOf(call.startedAt)));
    return { index, label: item.label, total: mine.length, missed: mine.filter((call) => call.direction === "missed").length };
  });
  const incoming = base.filter((call) => call.direction !== "out");
  const missed = incoming.filter((call) => call.direction === "missed").length;
  const talkMinutes = Math.round(base.reduce((sum, call) => sum + call.talkSeconds, 0) / 60);
  const reset = () => setLimit(30);
  const savable = pending ? pending.preview.total - pending.preview.beforeStart : 0;

  // برنامج المكتب بيبعت كل 5 دقايق (سكوت نص ساعة = واقف)؛ الإيميل يومي والإرسال اللحظي مع المكالمات بس (سكوت يوم ونص = واقف).
  const byEmail = data.agentSource === "email";
  const agentStopped = data.agentSeenAt ? Date.now() - Date.parse(data.agentSeenAt) > (data.agentSource === "office" ? 30 : 36 * 60) * 60_000 : false;

  return (
    <>
      {agentStopped && data.agentSeenAt ? (
        <div className="sa-callout">
          <span>المكالمات بطلت توصل. {byEmail ? "اتأكد إن إيميل السنترال بيوصل. " : data.agentSource === "push" ? "اتأكد إن الإرسال اللحظي مفعل في السنترال. " : "اتأكد إن جهاز المكتب شغال. "}آخر اتصال: {when(data.agentSeenAt)}</span>
        </div>
      ) : null}
      {data.push?.last && !data.push.last.legs ? (
        <div className="sa-callout">
          <span>السنترال بعت رسالة بصيغة مش مفهومة: {when(data.push.last.at)}<small dir="ltr" style={{ display: "block", wordBreak: "break-all" }}>{data.push.last.fields?.join(", ")} {data.push.last.sample}</small></span>
        </div>
      ) : null}
      {data.push?.denied && (!data.push.last || data.push.denied.at > data.push.last.at) ? (
        <div className="sa-callout"><span>السنترال (أو غيره) حاول يبعت بيوزر أو كلمة سر غلط: {when(data.push.denied.at)}</span></div>
      ) : null}
      <div className="sa-summary">
        {([
          { key: "all", value: base.length, label: "مكالمة في المجموع" },
          { key: "missed", value: missed, label: `مكالمة داخلة محدش رد عليها (من ${incoming.length})`, tone: "danger" },
          { key: "callback", value: base.filter((call) => call.needsCallback).length, label: "رقم لسه محتاج نرجع نكلمه", tone: "warning" },
        ] as Array<{ key: Filter; value: number; label: string; tone?: string }>).map((item) => (
          <button key={item.key} type="button" data-tone={item.value ? item.tone : undefined} aria-pressed={filter === item.key} onClick={() => { setFilter(item.key); reset(); }}>
            <strong>{item.value}</strong><span>{item.label}</span>
          </button>
        ))}
        <div><strong>{talkMinutes}</strong><span>دقيقة كلام مع العملاء</span></div>
      </div>

      <section className="sa-panel">
        <header><div><h2>المكالمات الداخلة بتفوت امتى؟</h2><p>دوس على الوقت علشان تشوف مكالماته في السجل.</p></div></header>
        <div className="sa-periods">
          {periods.map((item) => (
            <button key={item.index} type="button" aria-pressed={period === item.index} onClick={() => { setPeriod(period === item.index ? null : item.index); reset(); }}>
              <b>{item.label}</b>
              <i aria-hidden="true"><u style={{ width: item.total ? `${(item.missed / item.total) * 100}%` : 0 }} /></i>
              <span>{item.total ? `محدش رد على ${item.missed} من ${item.total}` : "مفيش مكالمات"}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="sa-panel sa-log">
        <header><div><h2>سجل المكالمات</h2><p>{period === null ? "الأحدث أولاً" : PERIODS[period].label}{data.lastCallAt ? ` · آخر مكالمة وصلت ${when(data.lastCallAt)}` : ""}</p></div><b>{calls.length}</b></header>
        <div className="sa-log-tools">
          <div className="sa-chips" role="group" aria-label="نوع المكالمات">
            {FILTERS.map((item) => (
              <button key={item.key} type="button" aria-pressed={filter === item.key} onClick={() => { setFilter(item.key); reset(); }}>{item.label}<b>{inPeriod.filter(item.test).length}</b></button>
            ))}
          </div>
          <input type="search" value={search} onChange={(event) => { setSearch(event.target.value); reset(); }} placeholder="دور باسم أو رقم" aria-label="بحث في المكالمات" />
          <select value={agent} onChange={(event) => { setAgent(event.target.value); reset(); }} aria-label="المندوب">
            <option value="">كل المناديب</option>
            {data.reps.map((rep) => <option key={rep.id} value={rep.id}>{rep.name}</option>)}
          </select>
        </div>
        {calls.length ? <div className="sa-row sa-row-head" aria-hidden="true"><span>الساعة</span><span>العميل</span><span>المندوب</span><span>النتيجة</span><span>مدة الكلام</span></div> : null}
        {days.map((day) => (
          <div className="sa-day" key={day.key}>
            <h3>{day.title}</h3>
            <ul>
              {day.items.map((call) => {
                const Icon = KIND[call.direction].icon;
                const result = call.direction === "missed" ? "محدش رد" : call.direction === "in" ? "داخلة واترد عليها" : call.answered ? "صادرة ورد" : "صادرة وماردش";
                return (
                  <li key={call.id} className="sa-row">
                    <time>{clock(call.startedAt)}</time>
                    <div className="sa-who">
                      <b>{call.customer || <bdi dir="ltr">{localPhone(call.phone)}</bdi>}</b>
                      <span>{call.customer ? <bdi dir="ltr">{localPhone(call.phone)}</bdi> : call.inCrm ? "عميل بدون اسم" : "مش في CRM"}</span>
                    </div>
                    <span className="sa-rep">{call.agent || "—"}</span>
                    <span className="sa-result">
                      <em data-kind={call.direction} data-answered={call.answered}><Icon size={13} weight="bold" /> {result}</em>
                      {call.needsCallback ? <small>لازم نرجع نكلمه</small> : null}
                    </span>
                    <span className="sa-length" dir="ltr">{talk(call.talkSeconds)}</span>
                    {call.analysis ? <CallAnalysis callId={call.id} analysis={call.analysis} /> : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {!calls.length ? <div className="sa-empty"><Phone size={26} weight="duotone" /><span>مفيش مكالمات بالاختيار ده</span></div> : null}
        {calls.length > limit ? <button type="button" className="sa-more" onClick={() => setLimit(limit + 100)}>عرض أكتر ({calls.length - limit})</button> : null}
      </section>

      {data.patterns ? <CallPatterns data={data.patterns} from={data.from} to={data.to} onRefresh={onImported} /> : null}

      {data.reps.length ? (
        <div className="sa-people">
          {data.reps.map((rep) => (
            <article key={rep.id}>
              <header>
                <span className="sa-avatar" aria-hidden="true">{rep.name.trim().charAt(0) || "؟"}</span>
                <div><h3>{rep.name}</h3><span>تحويلة {rep.extension}</span></div>
              </header>
              <dl>
                <div><dt>داخلة رد عليها</dt><dd>{rep.inAnswered}</dd></div>
                <div><dt>صادرة</dt><dd>{rep.outTotal}</dd></div>
                <div><dt>منها اترد عليها</dt><dd>{rep.outAnswered}</dd></div>
                <div><dt>إجمالي الكلام (دقيقة:ثانية)</dt><dd>{talk(rep.talkSeconds)}</dd></div>
                <div data-tone={rep.needsCallback ? "warning" : undefined}><dt>عملاء محتاجين إعادة اتصال</dt><dd>{rep.needsCallback}</dd></div>
              </dl>
            </article>
          ))}
        </div>
      ) : <div className="sa-callout"><span>مفيش مستخدم مربوط برقم تحويلة. ضيف الرقم من «المستخدمون والصلاحيات».</span></div>}

      <details className="sa-backup">
        <summary>رفع سجل المكالمات يدوي (احتياطي)</summary>
      <section className="sa-panel">
        <header>
          <div>
            <h2>رفع سجل المكالمات (احتياطي)</h2>
            <p>من السنترال: CDR ← Download All Records (أو نتيجة البحث). بيتحفظ من {data.startDate} وبعده بس.{data.testMode ? " (وضع تجربة: مكالمات ديسمبر تختفي من 1 يناير 2027.)" : ""}{data.lastCallAt ? ` آخر مكالمة محفوظة: ${when(data.lastCallAt)}.` : ""}</p>
          </div>
        </header>
        <div className="sa-upload">
          <input ref={input} type="file" accept=".csv,text/csv" hidden onChange={(event) => void pick(event.target.files?.[0])} />
          <button type="button" disabled={busy} onClick={() => input.current?.click()}><UploadSimple size={17} weight="bold" /> {busy ? "جاري القراءة..." : "اختار ملف السجل"}</button>
          {error ? <p className="sa-upload-error" role="alert">{error}</p> : null}
          {result ? <p>اتحفظ {result.saved} مكالمة{result.duplicates ? ` · ${result.duplicates} كانت محفوظة قبل كده` : ""}{result.beforeStart ? ` · ${result.beforeStart} قبل تاريخ البداية ما اتحفظتش` : ""}.</p> : null}
        </div>
        {pending ? (
          <div className="sa-upload-preview">
            <p><b>فحص «{pending.name}»</b> (لسه ما اتحفظش حاجة): {pending.preview.total} مكالمة، منهم {pending.preview.missed} ماحدش رد عليها{pending.preview.beforeStart ? `، و${pending.preview.beforeStart} قبل ${data.startDate}` : ""}.</p>
            <ul>{pending.preview.reps.map((rep) => (
              <li key={rep.extension}>{rep.name} ({rep.extension}): داخلة {rep.inAnswered} · صادرة {rep.outTotal} (اترد على {rep.outAnswered}) · كلام {talk(rep.talkSeconds)}</li>
            ))}</ul>
            <div className="sa-actions">
              <button type="button" disabled={busy || !savable} onClick={() => void save()}>{savable ? `احفظ ${savable} مكالمة` : "مفيش مكالمات بعد تاريخ البداية"}</button>
              <button type="button" className="ghost" disabled={busy} onClick={() => setPending(null)}>إلغاء</button>
            </div>
          </div>
        ) : null}
      </section>
      </details>
    </>
  );
}
