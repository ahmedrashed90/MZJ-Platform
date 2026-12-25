import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowClockwise, Brain, Broadcast, CalendarBlank, CaretDown, ChartLineUp, ChatCircleDots, CheckCircle, ClipboardText,
  ClockCountdown, Crown, Gear, HourglassMedium, Lightbulb, Lightning, Notebook, PaperPlaneRight, PhoneCall, Sparkle, ShoppingBag, UserFocus, UsersThree, WarningCircle, XCircle,
} from "@phosphor-icons/react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { crmFetch, formatDate, queryString } from "../api";
import { CallsTab, type CallsData } from "./CrmSalesAgentCalls";
import { TrainingTab, type TrainingData } from "./CrmSalesAgentTraining";
import { SectionDeck, SwipeStage } from "./CrmSalesAgentNav";
import "./CrmSalesAgentPage.css";

type Category = "finance" | "not_customer" | "unavailable" | "used" | "unreachable" | "bought_elsewhere" | "no_reason" | "other";
type Verdict = "review" | "alternative" | "sound" | "praise" | "not_counted";

const CATEGORY_LABELS: Record<Category, string> = {
  finance: "تمويل أو ميزانية", not_customer: "ليس عميلاً أصلاً", unavailable: "السيارة غير متوفرة", used: "يريد سيارة مستعملة",
  unreachable: "لا يرد أو الجوال مغلق", bought_elsewhere: "اشترى من جهة أخرى", no_reason: "بدون سبب مكتوب", other: "سبب جديد",
};
const VERDICT_LABELS: Record<Verdict, string> = {
  review: "محتاج مراجعة", alternative: "كان ممكن يتعرض بديل", sound: "إقفال سليم", praise: "شغل ممتاز", not_counted: "لا يُحسب على المندوب",
};
const VERDICT_ORDER: Verdict[] = ["review", "alternative", "praise", "sound", "not_counted"];

type LeadCard = { id: string; customer: string; status: string; agent: string; branch: string; hours: number; days?: number };
type LiveData = {
  generatedAt: string;
  totals: { open: number; unanswered: number; offHours: number; overdue: number; windowClosing: number; closuresToday: number; salesToday: number; quickClosures7d: number };
  unanswered: LeadCard[]; overdue: LeadCard[]; windowClosing: LeadCard[];
  quickClosures: Array<{ id: string; customer: string; agent: string; closedBy: string; branch: string; hours: number; review: null | { category: Category; verdict: Verdict } }>;
  bulkClosures: Array<{ day: string; actorId: string; actorName: string; count: number }>;
};
type RepCalls = { inAnswered: number; outTotal: number; outAnswered: number; talkSeconds: number; needsCallback: number };
type Person = { id: string; name: string; branch: string; open: number; unanswered: number; overdue: number; closures: number; quickClosures: number; silentClosures: number; sales: number; registered: number; conversion: number; calls?: RepCalls | null; kpi: null | { rate: number; rating: string; from: string; to: string } };
type Axis = { key: string; label: string; value: string; level: "good" | "watch" | "weak" | null };
type Ranked = { name: string; branch: string; total: number; sales: number; parts: Array<{ key: string; label: string; points: number; detail: string }> };
type Ranking = { top: Ranked[]; branchScores: Ranked[]; branches: Array<{ branch: string; reps: Ranked[]; excluded: string[] }> };
type RepsData = { showKpi: boolean; rows: Array<Person & { score: Axis[] }> };
type ManagersData = {
  ranking: Ranking | null;
  showKpi: boolean;
  rows: Array<{ branchCode: string; branch: string; managers: string[]; reps: number; repNames: string[]; managerSales: number; open: number; unanswered: number; overdue: number; closures: number; quickClosures: number; silentClosures: number; sales: number; evaluated: string[]; notEvaluated: string[]; managerScores: Array<{ name: string; score: Ranked | null }> }>;
};
type Breakdown = Array<{ name: string; customers: number; buyers: number; sold: number; notQualified: number; conversion: number }>;
type SalesData = {
  totals: { customers: number; buyers: number; sold: number; notQualified: number; conversion: number; earlierBuyers: number };
  insights: Array<{ tone: "good" | "warning" | "danger"; title: string; detail: string; action: string }>;
  branches: Breakdown; departments: Breakdown; sources: Breakdown; statuses: Array<{ name: string; count: number }>;
};
type ClosureCase = {
  id: string; customer: string; agent: string; closedBy: string; branch: string; closedAt: string;
  category: Category; reason: string; verdict: Verdict; agentVerdict: Verdict; decided: boolean; note: string; summary: string; source: string;
  notes: string; messages: Array<{ at: string; inbound: boolean; human: boolean; body: string; by: string }>;
  calls?: { answered: number; unanswered: number; talkSeconds: number } | null;
};
type ClosuresData = { total: number; pending: number; cases: ClosureCase[] };
type Settings = { apiEnabled: boolean; alertsEnabled: boolean; ideasEnabled: boolean; ideasDailyLimit: number; ideasLookbackDays: number; callsEnabled: boolean; callsDailyLimit: number; coachEnabled: boolean; excludedUserIds: string[]; trainingUserIds: string[]; updatedAt: string | null; updatedByName: string | null };
type Staff = Array<{ id: string; name: string; branch: string; schedule: string | null }>;

type WeeklyNumbers = { registered: number; sales: number; closures: number; quickClosures: number; silentClosures: number; review: number; alternative: number; praise: number; responseMinutes: number | null; responses: number };
type WeeklyData = {
  offset: number; from: string; to: string; previous: { from: string; to: string };
  rows: Array<{ id: string; name: string; branch: string; now: WeeklyNumbers; before: WeeklyNumbers; calls?: RepCalls | null; callsBefore?: RepCalls | null; good: string[]; focus: string[]; cases: Array<{ customer: string; summary: string; verdict: Verdict }> }>;
};
type AskData = { apiEnabled: boolean; items: Array<{ id: string; question: string; answer: string; at: string }> };

type DailyNumbers = { works: boolean; open: number; registered: number; sales: number; closures: number; messagesSent: number; waiting: Array<{ customer: string }>; late: Array<{ customer: string }> };
type DailyData = {
  day: string; previous: string; isToday: boolean;
  summary: { reps: number; needFollowUp: number; sales: number; registered: number; waiting: number; late: number; top: Array<{ name: string; branch: string; line: string }> };
  branches: Array<{ branchCode: string; branch: string; managers: string[]; numbers: { reps: number; registered: number; sales: number; closures: number }; salesYesterday: number; good: string[]; focus: string[]; managerOwn: Array<{ name: string; good: string[]; focus: string[] }> }>;
  reps: Array<{ id: string; name: string; branch: string; callsLine?: string; numbers: DailyNumbers; salesYesterday: number; good: string[]; focus: string[]; cases: Array<{ customer: string; summary: string; verdict: Verdict }> }>;
};

type IdeasData = {
  enabled: boolean; apiEnabled: boolean; dailyLimit: number; lookbackDays: number; model: string;
  usage: { today: number; total: number; done: number; skipped: number; failed: number; empty: number; monthInputTokens: number; monthOutputTokens: number; pending: number; otherToday: { closureReviews: number; closureLimit: number; questions: number; questionLimit: number } };
  topics: Array<{ topic: string; sold: number; closed: number }>;
  failures: Array<{ sample: string; attempts: number; kind: "empty" | "failed" }>;
  patterns: { latest: null | { id: string; createdAt: string; cardCount: number; summary: { headline: string; patterns: Array<{ title: string; evidence: string; repTip: string; marketingIdea: string }>; soldVsClosed: string } }; usedToday: number; dailyLimit: number; minCards: number };
  backfill?: { status: "idle" | "checked" | "running" | "done" | "stopped"; total: number; eligible: number; estimateUsd: number; analyzed: number; skipped: number; spentUsd: number; budgetUsd: number; lastError: string; checkedAt: string | null };
  cards: Array<{ id: string; outcome: "sold" | "closed"; endedAt: string; customer: string; agent: string; branch: string; wants: string; car: string; payment: string; blocker: string; trigger: string; repMove: string; missed: string; topics: string[] }>;
};

type BackfillAction = "backfill_check" | "backfill_start" | "backfill_stop";

type Tab = "live" | "closures" | "weekly" | "daily" | "ideas" | "reps" | "managers" | "sales" | "calls" | "training" | "ask" | "settings";

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(new Date());
}

function plural(n: number, one: string, two: string, few: string, many: string) {
  if (n === 1) return one;
  if (n === 2) return two;
  return n >= 3 && n <= 10 ? `${n} ${few}` : `${n} ${many}`;
}

function waitingLabel(row: LeadCard) {
  if (row.hours < 1) return "مستني أقل من ساعة";
  if (row.hours < 9) return `مستني ${plural(row.hours, "ساعة", "ساعتين", "ساعات", "ساعة")}`;
  return `مستني من ${plural(Math.max(1, row.days || 0), "يوم", "يومين", "أيام", "يوم")}`;
}

function workDuration(minutes: number) {
  if (minutes < 60) return `${Math.max(1, minutes)} دقيقة`;
  if (minutes < 540) return plural(Math.round(minutes / 60), "ساعة", "ساعتين", "ساعات", "ساعة");
  return `${plural(Math.round(minutes / 540), "يوم", "يومين", "أيام", "يوم")} شغل`;
}

function duration(hours: number) {
  if (hours < 1) return "أقل من ساعة";
  if (hours < 24) return plural(hours, "ساعة", "ساعتين", "ساعات", "ساعة");
  return plural(Math.floor(hours / 24), "يوم", "يومين", "أيام", "يوم");
}

function dateTime(value: string) {
  return new Intl.DateTimeFormat("ar-EG-u-nu-latn", { timeZone: "Asia/Riyadh", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function Avatar({ name }: { name: string }) {
  return <i className="sa-avatar" aria-hidden="true">{name.trim().charAt(0) || "؟"}</i>;
}

function Stat({ label, value, icon, tone, hint }: { label: string; value: ReactNode; icon: ReactNode; tone?: "danger" | "warning" | "good"; hint?: string }) {
  return (
    <div className="sa-stat" data-tone={tone}>
      <span className="sa-stat-icon">{icon}</span>
      <strong>{value}</strong>
      <span className="sa-stat-label">{label}</span>
      {hint ? <small>{hint}</small> : null}
    </div>
  );
}

function Panel({ title, sub, count, children }: { title: string; sub?: string; count?: number; children: ReactNode }) {
  return (
    <section className="sa-panel">
      <header>
        <div><h2>{title}</h2>{sub ? <p>{sub}</p> : null}</div>
        {count !== undefined ? <b>{count}</b> : null}
      </header>
      {children}
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="sa-empty"><CheckCircle size={26} weight="duotone" /><span>{text}</span></div>;
}

function VerdictBadge({ verdict }: { verdict: Verdict }) {
  return <span className="sa-badge" data-verdict={verdict}>{VERDICT_LABELS[verdict]}</span>;
}

function LeadList({ rows, empty, verb, working }: { rows: LeadCard[]; empty: string; verb: string; working?: boolean }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return <Empty text={empty} />;
  const shown = all ? rows : rows.slice(0, 6);
  return (
    <>
      <ul className="sa-list">
        {shown.map((row) => (
          <li key={row.id}>
            <Avatar name={row.agent} />
            <div><b>{row.customer}</b><span>{row.agent} · {row.branch} · {row.status}</span></div>
            <em data-hot={row.hours >= (working ? 9 : 72)}>{working ? waitingLabel(row) : `${verb} ${duration(row.hours)}`}</em>
          </li>
        ))}
      </ul>
      {rows.length > 6 ? <button type="button" className="sa-more" onClick={() => setAll(!all)}>{all ? "عرض أقل" : `عرض الكل (${rows.length})`}</button> : null}
    </>
  );
}

function LiveTab({ data, onOpenClosures }: { data: LiveData; onOpenClosures: (() => void) | null }) {
  const t = data.totals;
  return (
    <>
      <div className="sa-stats">
        <Stat label="عملاء مستنيين رد" hint={t.offHours ? `+ ${t.offHours} بعتوا بره الدوام` : undefined} value={t.unanswered} tone={t.unanswered ? "danger" : "good"} icon={<ChatCircleDots size={20} weight="duotone" />} />
        <Stat label="متابعات اتأخرت" value={t.overdue} tone={t.overdue ? "warning" : "good"} icon={<ClockCountdown size={20} weight="duotone" />} />
        <Stat label="هيكملوا يوم بدون رد" value={t.windowClosing} tone={t.windowClosing ? "warning" : undefined} icon={<HourglassMedium size={20} weight="duotone" />} />
        <Stat label="عملاء مفتوحين" value={t.open} icon={<UsersThree size={20} weight="duotone" />} />
        <Stat label="اتقفلوا النهارده" value={t.closuresToday} icon={<XCircle size={20} weight="duotone" />} />
        <Stat label="مبيعات النهارده" value={t.salesToday} tone={t.salesToday ? "good" : undefined} icon={<ShoppingBag size={20} weight="duotone" />} />
      </div>
      {data.bulkClosures.length ? (
        <Panel title="إقفال عدد كبير في يوم واحد" sub="15 عميل أو أكثر اتقفلوا من نفس الموظف في نفس اليوم">
          <ul className="sa-list">
            {data.bulkClosures.map((row) => (
              <li key={row.actorId + row.day}><Avatar name={row.actorName} /><div><b>{row.actorName}</b><span>{row.day}</span></div><em data-hot="true">{row.count} عميل</em></li>
            ))}
          </ul>
        </Panel>
      ) : null}
      <div className="sa-grid2">
        <Panel title="بعتوا ومحدش رد عليهم" sub="ما بنعدش الليل والراحة وإجازة المندوب، ولا رسايل «تمام» و«شكراً»" count={data.unanswered.length}>
          <LeadList rows={data.unanswered} empty="مفيش عميل مستني رد في ساعات الدوام" verb="مستني" working />
        </Panel>
        <Panel title="متابعات اتأخرت" sub="ميعاد المتابعة عدى" count={data.overdue.length}>
          <LeadList rows={data.overdue} empty="مفيش متابعات متأخرة" verb="من" />
        </Panel>
      </div>
      {onOpenClosures ? (
        <Panel title="إقفال سريع" sub="اتقفلوا «غير مؤهل» خلال يومين من التسجيل، آخر 7 أيام" count={t.quickClosures7d}>
          {data.quickClosures.length ? (
            <>
              <ul className="sa-list">
                {data.quickClosures.slice(0, 6).map((row) => (
                  <li key={row.id}>
                    <Avatar name={row.agent} />
                    <div><b>{row.customer}</b><span>{row.agent} · {row.branch} · اتقفل بعد {duration(row.hours)}{row.review ? ` · ${CATEGORY_LABELS[row.review.category]}` : ""}</span></div>
                    {row.review ? <VerdictBadge verdict={row.review.verdict} /> : <span className="sa-badge">لسه ما اتراجعش</span>}
                  </li>
                ))}
              </ul>
              <button type="button" className="sa-more" onClick={onOpenClosures}>افتح تقرير الإقفالات</button>
            </>
          ) : <Empty text="مفيش إقفال سريع" />}
        </Panel>
      ) : null}
    </>
  );
}

type Decide = (eventId: string, verdict: Verdict | null, note: string) => Promise<boolean>;

function Decision({ item, saving, onDecide }: { item: ClosureCase; saving: boolean; onDecide: Decide }) {
  const [verdict, setVerdict] = useState<Verdict>(item.verdict);
  const [note, setNote] = useState(item.note);
  return (
    <div className="sa-decision">
      <h4>قرارك</h4>
      {item.decided ? <p className="muted">حكم المدير الذكي كان: {VERDICT_LABELS[item.agentVerdict]}</p> : null}
      <div className="sa-choices" role="group" aria-label="الحكم">
        {VERDICT_ORDER.map((key) => (
          <button key={key} type="button" aria-pressed={verdict === key} onClick={() => setVerdict(key)}>{VERDICT_LABELS[key]}</button>
        ))}
      </div>
      <textarea value={note} maxLength={500} rows={2} placeholder="ليه؟ (اختياري) — ده اللي هيتعلم منه" onChange={(event) => setNote(event.target.value)} />
      <div className="sa-actions">
        <button type="button" disabled={saving} onClick={() => void onDecide(item.id, verdict, note)}>{verdict === item.agentVerdict && !item.decided ? "موافق على الحكم" : "احفظ قراري"}</button>
        {item.decided ? <button type="button" className="ghost" disabled={saving} onClick={() => void onDecide(item.id, null, "").then((ok) => { if (ok) { setVerdict(item.agentVerdict); setNote(""); } })}>الغي قراري</button> : null}
      </div>
    </div>
  );
}

function CaseCard({ item, admin, saving, onDecide }: { item: ClosureCase; admin: boolean; saving: boolean; onDecide: Decide }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="sa-case" data-verdict={item.verdict}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Avatar name={item.agent} />
        <div>
          <b>{item.agent}<span> مع {item.customer}</span></b>
          <p>{item.summary}</p>
          <small>{CATEGORY_LABELS[item.category]} · {item.branch} · {dateTime(item.closedAt)}{item.closedBy !== item.agent ? ` · قفله ${item.closedBy}` : ""}{item.decided ? " · بقرارك" : ""}</small>
        </div>
        <VerdictBadge verdict={item.verdict} />
        <CaretDown size={16} className="sa-caret" />
      </button>
      {open ? (
        <div className="sa-evidence">
          {item.reason ? <div><h4>السبب المسجل</h4><p>{item.reason}</p></div> : null}
          <div><h4>مكالمات السنترال مع العميل</h4>{item.calls ? <p>{item.calls.answered} مكالمة اترد فيها · {item.calls.unanswered} من غير رد · {Math.round(item.calls.talkSeconds / 60)} دقيقة كلام</p> : <p className="muted">مفيش مكالمات مسجلة في السنترال</p>}</div>
          <div><h4>ملاحظات المندوب</h4>{item.notes ? <p>{item.notes}</p> : <p className="muted">مفيش ملاحظات</p>}</div>
          <div>
            <h4>الشات</h4>
            {item.messages.length ? (
              <ol>{item.messages.map((message, index) => (
                <li key={index} data-in={message.inbound}>
                  <span>{message.inbound ? "العميل" : message.human ? message.by || "موظف" : "رد آلي"} · {dateTime(message.at)}</span>
                  {message.body || "مرفق"}
                </li>
              ))}</ol>
            ) : <p className="muted">مفيش رسائل</p>}
          </div>
          {admin ? <Decision item={item} saving={saving} onDecide={onDecide} /> : null}
        </div>
      ) : null}
    </li>
  );
}

function ClosuresTab({ data, admin, running, onRun, onDecide }: { data: ClosuresData; admin: boolean; running: boolean; onRun: () => void; onDecide: Decide }) {
  const [verdict, setVerdict] = useState<Verdict | "">("");
  const [category, setCategory] = useState<Category | "">("");
  const [agent, setAgent] = useState("");
  const count = <K,>(pick: (item: ClosureCase) => K) => {
    const map = new Map<K, number>();
    for (const item of data.cases) map.set(pick(item), (map.get(pick(item)) || 0) + 1);
    return map;
  };
  const byVerdict = count((item) => item.verdict);
  const categories = [...count((item) => item.category).entries()].sort((a, b) => b[1] - a[1]);
  const agents = [...new Set(data.cases.map((item) => item.agent))].sort((a, b) => a.localeCompare(b, "ar"));
  const cases = data.cases
    .filter((item) => (!verdict || item.verdict === verdict) && (!category || item.category === category) && (!agent || item.agent === agent))
    .sort((a, b) => VERDICT_ORDER.indexOf(a.verdict) - VERDICT_ORDER.indexOf(b.verdict) || b.closedAt.localeCompare(a.closedAt));
  const max = categories[0]?.[1] || 1;
  return (
    <>
      {data.pending ? (
        <div className="sa-callout">
          <span>{data.pending} إقفال في الفترة لسه ما اتراجعوش. المراجعة بتشتغل لوحدها كل ساعة.</span>
          {admin ? <button type="button" onClick={onRun} disabled={running}>{running ? "جاري المراجعة..." : "راجعهم دلوقتي"}</button> : null}
        </div>
      ) : null}
      <div className="sa-verdicts">
        {VERDICT_ORDER.map((key) => (
          <button key={key} type="button" data-verdict={key} aria-pressed={verdict === key} onClick={() => setVerdict(verdict === key ? "" : key)}>
            <strong>{byVerdict.get(key) || 0}</strong><span>{VERDICT_LABELS[key]}</span>
          </button>
        ))}
      </div>
      <Panel title="اتقفلوا ليه" sub="دوس على السبب علشان تشوف العملاء بتوعه" count={data.cases.length}>
        {categories.length ? (
          <ul className="sa-bars">
            {categories.map(([key, total]) => (
              <li key={key}>
                <button type="button" aria-pressed={category === key} data-new={key === "other"} onClick={() => setCategory(category === key ? "" : key)}>
                  <span>{CATEGORY_LABELS[key]}</span>
                  <i><u style={{ width: `${(total / max) * 100}%` }} /></i>
                  <b>{total}</b>
                </button>
              </li>
            ))}
          </ul>
        ) : <Empty text="مفيش إقفالات متراجعة في الفترة" />}
      </Panel>
      <Panel title="الحالات" sub="دوس على أي حالة علشان تشوف الملاحظات والشات" count={cases.length}>
        <div className="sa-filters">
          <select value={agent} onChange={(event) => setAgent(event.target.value)} aria-label="المندوب">
            <option value="">كل المناديب</option>
            {agents.map((name) => <option key={name}>{name}</option>)}
          </select>
          {verdict || category || agent ? <button type="button" onClick={() => { setVerdict(""); setCategory(""); setAgent(""); }}>مسح الفلاتر</button> : null}
        </div>
        {cases.length ? <ul className="sa-cases">{cases.map((item) => <CaseCard key={item.id} item={item} admin={admin} saving={running} onDecide={onDecide} />)}</ul> : <Empty text="مفيش حالات بالفلتر ده" />}
      </Panel>
    </>
  );
}

const LEVEL_LABELS = { good: "كويس", watch: "محتاج متابعة", weak: "ضعيف" };

function Score({ axes }: { axes: Axis[] }) {
  return (
    <ul className="sa-score">
      {axes.map((axis) => (
        <li key={axis.key} data-level={axis.level || undefined}>
          <span>{axis.label}</span><b>{axis.level ? LEVEL_LABELS[axis.level] : "بيانات قليلة"}</b><small>{axis.value}</small>
        </li>
      ))}
    </ul>
  );
}

const branchName = (name: string) => `فرع ${name.replace(/^فرع /, "")}`;

const AXIS_WEIGHT: Record<string, number> = { result: 40, follow: 20, closing: 20, skill: 20 };
const percent = (value: number) => `${Math.round(value)}%`;
function RepsTab({ data }: { data: RepsData }) {
  if (!data.rows.length) return <Empty text="مفيش مناديب في نطاقك" />;
  const best = Math.max(1, ...data.rows.map((row) => row.sales));
  return (
    <div className="sa-people">
      {data.rows.map((row) => (
        <article key={row.id}>
          <header>
            <Avatar name={row.name} />
            <div><h3>{row.name}</h3><span>{row.branch}</span></div>
            {data.showKpi ? <b className="sa-kpi">{row.kpi ? `KPI ${row.kpi.rate}%` : "بدون تقييم"}</b> : null}
          </header>
          <div className="sa-sales">
            <div><strong>{row.sales}</strong><span>مبيعات</span></div>
            <div><strong>{row.registered}</strong><span>عملاء</span></div>
            <div><strong>{row.conversion}%</strong><span>تحويل</span></div>
          </div>
          <i className="sa-track"><u style={{ width: `${(row.sales / best) * 100}%` }} /></i>
          <Score axes={row.score} />
          <dl>
            <div><dt>مفتوحين دلوقتي</dt><dd>{row.open}</dd></div>
            <div data-tone={row.unanswered ? "danger" : undefined}><dt>مستنيين رده</dt><dd>{row.unanswered}</dd></div>
            <div data-tone={row.overdue ? "warning" : undefined}><dt>متابعات اتأخرت</dt><dd>{row.overdue}</dd></div>
            <div><dt>قفلهم في الفترة</dt><dd>{row.closures}</dd></div>
            <div><dt>منهم في أول يومين</dt><dd>{row.quickClosures}</dd></div>
            <div><dt>منهم بدون رسالة ولا مكالمة</dt><dd>{row.silentClosures}</dd></div>
            {row.calls ? (
              <>
                <div><dt>مكالمات رد عليها</dt><dd>{row.calls.inAnswered}</dd></div>
                <div><dt>مكالمات عملها (اترد)</dt><dd>{row.calls.outTotal} ({row.calls.outAnswered})</dd></div>
                <div><dt>دقايق الكلام</dt><dd>{Math.round(row.calls.talkSeconds / 60)}</dd></div>
                <div data-tone={row.calls.needsCallback ? "warning" : undefined}><dt>محتاجين إعادة اتصال</dt><dd>{row.calls.needsCallback}</dd></div>
              </>
            ) : <div><dt>المكالمات</dt><dd>مش مربوط</dd></div>}
          </dl>
        </article>
      ))}
    </div>
  );
}

// حلقة النسبة: دايرة SVG طول قوسها = النسبة.
function Ring({ value, label }: { value: number; label?: string }) {
  return (
    <figure className="sa-ring">
      <div>
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="44" />
          <circle cx="50" cy="50" r="44" pathLength={100} strokeDasharray={`${Math.round(value)} 100`} />
        </svg>
        <strong>{percent(value)}</strong>
      </div>
      {label ? <figcaption>{label}</figcaption> : null}
    </figure>
  );
}

function AxisRings({ parts }: { parts: Ranked["parts"] }) {
  return (
    <div className="sa-rings">
      {parts.map((item) => <Ring key={item.key} label={item.label} value={(item.points / AXIS_WEIGHT[item.key]!) * 100} />)}
    </div>
  );
}

function RankingPanel({ ranking }: { ranking: Ranking }) {
  return (
    <section className="sa-hall">
      <h2>مندوب الفرع</h2>
      <ul className="sa-champs">
        {ranking.branches.map(({ branch, reps }) => {
          const [winner, ...rest] = reps;
          const first = Boolean(winner && ranking.top.some((item) => item.name === winner.name && item.branch === winner.branch));
          return (
            <li key={branch} data-first={first || undefined}>
              <h3>{branchName(branch)}</h3>
              {winner ? (
                <>
                  <Crown className="sa-crown" weight="fill" aria-hidden="true" />
                  <Ring value={winner.total} />
                  <b className="sa-champ-name">{winner.name}</b>
                  {first ? <span className="sa-champ-badge">الأول على كل الفروع</span> : null}
                  <AxisRings parts={winner.parts} />
                </>
              ) : <p>—</p>}
              {rest.length ? (
                <ol start={2}>
                  {rest.map((rep, index) => (
                    <li key={rep.name}><em>{index + 2}</em><span>{rep.name}</span><b>{percent(rep.total)}</b></li>
                  ))}
                </ol>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function BranchHall({ scores, managers }: { scores: Ranked[]; managers: Map<string, string> }) {
  const [winner, ...rest] = scores;
  if (!winner) return null;
  return (
    <section className="sa-hall">
      <h2>الفرع</h2>
      <article className="sa-top-branch">
        <div>
          <Crown className="sa-crown" weight="fill" aria-hidden="true" />
          <Ring value={winner.total} />
        </div>
        <div>
          <span className="sa-champ-badge">أعلى فرع</span>
          <h3>{branchName(winner.name)}</h3>
          {managers.get(winner.name) ? <p>{managers.get(winner.name)}</p> : null}
        </div>
        <AxisRings parts={winner.parts} />
      </article>
      {rest.length ? (
        <ol className="sa-next-branches" start={2}>
          {rest.map((item, index) => (
            <li key={item.name}><em>{index + 2}</em><span>{branchName(item.name)}</span><b>{percent(item.total)}</b></li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function ManagersTab({ data }: { data: ManagersData }) {
  if (!data.rows.length) return <Empty text="مفيش فروع في نطاقك" />;
  return (
    <>
      {data.ranking ? <RankingPanel ranking={data.ranking} /> : null}
      {data.ranking ? <BranchHall scores={data.ranking.branchScores} managers={new Map(data.rows.map((row) => [row.branch, row.managers.join("، ")]))} /> : null}
      <section className="sa-floors">
        <h2>الفروع</h2>
        <ul>
          {data.rows.map((row) => (
            <li key={row.branchCode}>
              <h3>{branchName(row.branch)}</h3>
              <div className="sa-branch-sales">
                <div><strong>{row.sales}</strong><span>مبيعات الفرع</span></div>
                <div><strong>{row.sales - row.managerSales}</strong><span>من المناديب</span></div>
                <div><strong>{row.managerSales}</strong><span>من المدير</span></div>
              </div>
              <dl className="sa-branch-counts">
                <div><dt>مفتوحين دلوقتي</dt><dd>{row.open}</dd></div>
                <div data-tone={row.unanswered ? "danger" : undefined}><dt>مستنيين رد</dt><dd>{row.unanswered}</dd></div>
                <div data-tone={row.overdue ? "warning" : undefined}><dt>متابعات اتأخرت</dt><dd>{row.overdue}</dd></div>
                <div><dt>اتقفلوا في الفترة</dt><dd>{row.closures}</dd></div>
                <div><dt>منهم في أول يومين</dt><dd>{row.quickClosures}</dd></div>
                <div><dt>منهم بدون رسالة ولا مكالمة</dt><dd>{row.silentClosures}</dd></div>
              </dl>
              {data.ranking ? row.managerScores.map((boss) => (
                <div key={boss.name} className="sa-boss">
                  <header>
                    <div><small>تقييم المدير</small><b>{boss.name}</b></div>
                    <strong>{boss.score ? percent(boss.score.total) : "—"}</strong>
                  </header>
                  {boss.score ? <AxisRings parts={boss.score.parts} /> : null}
                </div>
              )) : null}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

const number = (value: number) => value.toLocaleString("ar-EG");

const usd = (value: number) => `$${value.toFixed(2)}`;

function BackfillPanel({ data, off, busy, onAction }: { data: NonNullable<IdeasData["backfill"]>; off: boolean; busy: boolean; onAction: (action: BackfillAction) => void }) {
  const running = data.status === "running";
  const resumable = data.status === "stopped" && Boolean(data.checkedAt);
  return (
    <Panel title="تحليل العملاء القدام" sub="مرة واحدة لكل اللي اتباع أو اتقفل قبل كده. الفحص ببلاش ومفيش خصم قبل ما توافق">
      <div className="sa-backfill">
        {data.status !== "idle" ? (
          <dl>
            <div><dt>عملاء قدام باقيين</dt><dd>{number(data.total)}</dd></div>
            <div><dt>هيتبعتوا لـ Claude</dt><dd>{number(data.eligible)}</dd></div>
            <div><dt>التكلفة المتوقعة</dt><dd dir="ltr">{usd(data.estimateUsd)}</dd></div>
            <div><dt>الحد الأقصى</dt><dd dir="ltr">{usd(data.budgetUsd)}</dd></div>
            {data.status !== "checked" ? <div><dt>اتحللوا</dt><dd>{number(data.analyzed)}</dd></div> : null}
            {data.status !== "checked" ? <div><dt>اتجاوزوا ببلاش</dt><dd>{number(data.skipped)}</dd></div> : null}
            <div><dt>المصروف الفعلي</dt><dd dir="ltr">{usd(data.spentUsd)}</dd></div>
          </dl>
        ) : null}
        {running ? <p>شغال في الخلفية على دفعات كل دقيقة، وتقدر تقفل الصفحة.</p> : null}
        {data.status === "done" ? <p>خلص تحليل القدام. الجداد بيتحللوا لوحدهم كل ساعة بعد الإقفال.</p> : null}
        {data.lastError ? <p className="sa-backfill-error">{data.lastError}</p> : null}
        <div className="sa-run">
          {running ? <button type="button" disabled={busy} onClick={() => onAction("backfill_stop")}>وقف التحليل</button> : null}
          {(data.status === "checked" && data.eligible + data.total > 0) || resumable ? (
            <button type="button" disabled={busy || off} onClick={() => onAction("backfill_start")}>{resumable ? "كمل التحليل" : `موافق، ابدأ (المتوقع ${usd(data.estimateUsd)})`}</button>
          ) : null}
          {!running ? <button type="button" disabled={busy} onClick={() => onAction("backfill_check")}>{busy ? "جاري..." : data.status === "idle" ? "افحص العدد والتكلفة" : "افحص تاني"}</button> : null}
        </div>
      </div>
    </Panel>
  );
}

function IdeasTab({ data, admin, running, onRun, onPatterns, onBackfill }: { data: IdeasData; admin: boolean; running: boolean; onRun: () => void; onPatterns: () => void; onBackfill: (action: BackfillAction) => void }) {
  const [topic, setTopic] = useState("");
  const [branch, setBranch] = useState("");
  const [agent, setAgent] = useState("");
  const [outcome, setOutcome] = useState<"" | "sold" | "closed">("");
  const u = data.usage;
  const off = !data.apiEnabled || !data.enabled;
  const widest = Math.max(1, ...data.topics.map((row) => row.sold + row.closed));
  const branches = [...new Set(data.cards.map((card) => card.branch))].sort();
  const agents = [...new Set(data.cards.map((card) => card.agent))].sort();
  const shown = data.cards.filter((card) => (!topic || card.topics.includes(topic)) && (!branch || card.branch === branch) && (!agent || card.agent === agent) && (!outcome || card.outcome === outcome));
  const filtered = Boolean(topic || branch || agent || outcome);
  const pat = data.patterns;
  return (
    <>
      {off ? (
        <div className="sa-callout">
          <span>{!data.apiEnabled ? "تحليل Claude مقفول، فمفيش أفكار بتتجمع. شغله من الإعدادات." : "جمع تفكير العملاء مقفول. شغله من الإعدادات وهيبدأ يحلل العملاء اللي اتباعوا واتقفلوا."}</span>
        </div>
      ) : null}
      <div className="sa-stats sa-stats-compact">
        <Stat label="اتحللوا النهارده" value={`${number(u.today)} / ${number(data.dailyLimit)}`} tone={u.today >= data.dailyLimit && data.dailyLimit > 0 ? "warning" : undefined} icon={<Lightbulb size={16} weight="duotone" />} />
        <Stat label="بطاقات اتجمعت" value={u.done} hint={`من ${u.total} عميل`} tone="good" icon={<Notebook size={16} weight="duotone" />} />
        <Stat label="مستنيين تحليل" value={u.pending} hint={`آخر ${data.lookbackDays} يوم`} icon={<HourglassMedium size={16} weight="duotone" />} />
        <Stat label="توكنز الشهر" value={number(u.monthInputTokens + u.monthOutputTokens)} hint={`${number(u.monthInputTokens)} دخل · ${number(u.monthOutputTokens)} خرج`} icon={<Lightbulb size={16} />} />
        <Stat label="مراجعة الإقفالات" value={`${number(u.otherToday.closureReviews)} / ${number(u.otherToday.closureLimit)}`} hint="النهارده" icon={<Lightbulb size={16} />} />
        <Stat label="أسئلة المدير" value={`${number(u.otherToday.questions)} / ${number(u.otherToday.questionLimit)}`} hint="النهارده" icon={<Lightbulb size={16} />} />
        <Stat label="اتجاوزوا" value={u.skipped} hint="مفيش كلام كفاية" icon={<Lightbulb size={16} />} />
        <Stat label="ردها فاضي" value={u.empty || 0} hint="مفيش فيه فكرة" icon={<Lightbulb size={16} />} />
        <Stat label="فشل تحليلهم" value={u.failed} tone={u.failed ? "danger" : undefined} icon={<Lightbulb size={16} />} />
      </div>
      {admin ? (
        <div className="sa-run">
          <button type="button" onClick={onRun} disabled={running || off}>{running ? "جاري التحليل..." : "حلل 5 عملاء دلوقتي"}</button>
          <small>الموديل {data.model} · بيتحلل كل عميل مرة واحدة</small>
        </div>
      ) : null}
      {admin && data.failures?.length ? (
        <details className="sa-failures">
          <summary>عينات للمراجعة: شات طلع فاضي أو رد ما اتقراش</summary>
          {data.failures.map((row, index) => <pre key={index}><b>{row.kind === "empty" ? "الشات اللي اتبعت (طلع فاضي):" : "رد Claude اللي ما اتقراش:"}</b>{"\n"}{row.sample}</pre>)}
        </details>
      ) : null}
      {admin && data.backfill ? <BackfillPanel data={data.backfill} off={off} busy={running} onAction={onBackfill} /> : null}
      <Panel title="ملخص الأنماط" sub="المدير بيقرا البطاقات ويطلعلك الأنماط المتكررة واقتراحات للمندوب وللتسويق. بيتجدد تلقائي كل 3 أيام" count={pat.latest?.summary.patterns.length}>
        <div className="sa-patterns">
          {admin ? (
            <div className="sa-run">
              <button type="button" onClick={onPatterns} disabled={running || !data.apiEnabled || data.usage.done < pat.minCards || pat.usedToday >= pat.dailyLimit}>{running ? "جاري التلخيص..." : "لخّص الأنماط دلوقتي"}</button>
              <small>{data.usage.done < pat.minCards ? `محتاج ${pat.minCards} بطاقة على الأقل (عندك ${data.usage.done})` : `النهارده ${pat.usedToday} من ${pat.dailyLimit} · بيقرا آخر 150 بطاقة`}</small>
            </div>
          ) : null}
          {pat.latest ? (
            <>
              <p className="sa-pattern-head"><b>{pat.latest.summary.headline}</b><small>من {pat.latest.cardCount} بطاقة · {new Date(pat.latest.createdAt).toLocaleString("ar-SA-u-nu-latn", { dateStyle: "medium", timeStyle: "short" })}</small></p>
              <div className="sa-pattern-grid">
                {pat.latest.summary.patterns.map((row, index) => (
                  <article key={index} className="sa-pattern">
                    <h3><i>{index + 1}</i>{row.title}</h3>
                    {row.evidence ? <p data-k="evidence">{row.evidence}</p> : null}
                    {row.repTip ? <p data-k="rep"><b>للمندوب</b>{row.repTip}</p> : null}
                    {row.marketingIdea ? <p data-k="marketing"><b>للتسويق</b>{row.marketingIdea}</p> : null}
                  </article>
                ))}
              </div>
              {pat.latest.summary.soldVsClosed ? <p className="sa-pattern-vs"><b>اشتروا مقابل اتقفلوا</b>{pat.latest.summary.soldVsClosed}</p> : null}
            </>
          ) : <Empty text="لسه مفيش ملخص. دوس «لخّص الأنماط» لما يتجمع عدد كافي من البطاقات" />}
        </div>
      </Panel>
      <Panel title="أكتر المواضيع اللي بتظهر" sub="دوس على موضوع علشان تشوف عملاءه تحت" count={data.topics.length}>
        {data.topics.length ? (
          <div className="sa-topic-chips">
            {data.topics.map((row) => (
              <button type="button" key={row.topic} className="sa-topic-chip" data-on={topic === row.topic ? "1" : undefined} onClick={() => setTopic(topic === row.topic ? "" : row.topic)}>
                <b>{row.topic}</b>
                <strong>{row.sold + row.closed}</strong>
                <span className="sa-topic-bar" aria-hidden="true"><i data-kind="sold" style={{ width: `${(row.sold / widest) * 100}%` }} /><i data-kind="closed" style={{ width: `${(row.closed / widest) * 100}%` }} /></span>
                <small>{row.sold} اشتروا · {row.closed} اتقفلوا</small>
              </button>
            ))}
          </div>
        ) : <Empty text="لسه مفيش بطاقات كفاية" />}
      </Panel>
      <Panel title="آخر البطاقات" sub="طريقة تفكير كل عميل، بدون أرقام تليفونات" count={shown.length}>
        <div className="sa-filters">
          <select value={branch} onChange={(event) => setBranch(event.target.value)} aria-label="الفرع"><option value="">كل الفروع</option>{branches.map((name) => <option key={name} value={name}>{name}</option>)}</select>
          <select value={agent} onChange={(event) => setAgent(event.target.value)} aria-label="المندوب"><option value="">كل المناديب</option>{agents.map((name) => <option key={name} value={name}>{name}</option>)}</select>
          <div className="sa-seg" role="group" aria-label="النتيجة">
            {([["", "الكل"], ["sold", "اشتروا"], ["closed", "اتقفلوا"]] as const).map(([value, label]) => <button type="button" key={value} data-on={outcome === value ? "1" : undefined} onClick={() => setOutcome(value)}>{label}</button>)}
          </div>
          {topic ? <span className="sa-filter-tag">الموضوع: {topic}</span> : null}
          {filtered ? <button type="button" className="sa-filter-clear" onClick={() => { setTopic(""); setBranch(""); setAgent(""); setOutcome(""); }}>مسح الفلاتر</button> : null}
        </div>
        {shown.length ? (
          <div className="sa-kanban">
            {shown.map((card) => (
              <article className="sa-weekly" key={card.id}>
                <header><Avatar name={card.customer} /><div><h3>{card.customer}</h3><span>{card.agent} · {card.branch} · {card.outcome === "sold" ? "اشترى" : "اتقفل"}</span></div></header>
                <div className="sa-notes sa-idea" data-k="wants"><h4>عايز إيه</h4><ul><li>{card.wants}{card.car ? ` (${card.car})` : ""}{card.payment !== "غير محدد" ? ` · ${card.payment}` : ""}</li></ul></div>
                {card.blocker ? <div className="sa-notes sa-idea" data-k="blocker"><h4>اللي وقفه</h4><ul><li>{card.blocker}</li></ul></div> : null}
                {card.trigger ? <div className="sa-notes sa-idea" data-k="trigger"><h4>اللي شجّعه</h4><ul><li>{card.trigger}</li></ul></div> : null}
                {card.repMove ? <div className="sa-notes sa-idea" data-k="rep"><h4>المندوب عمل إيه</h4><ul><li>{card.repMove}</li></ul></div> : null}
                {card.missed ? <div className="sa-notes sa-idea" data-k="missed"><h4>كان ممكن</h4><ul><li>{card.missed}</li></ul></div> : null}
                {card.topics.length ? <div className="sa-idea-topics"><span>المواضيع</span>{card.topics.map((name) => <button type="button" key={name} data-on={topic === name ? "1" : undefined} onClick={() => setTopic(topic === name ? "" : name)}>{name}</button>)}</div> : null}
              </article>
            ))}
          </div>
        ) : <Empty text={filtered ? "مفيش بطاقات بالفلاتر دي" : "لسه مفيش بطاقات"} />}
      </Panel>
    </>
  );
}

function shiftDay(day: string, delta: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

function DailyNotes({ good, focus }: { good: string[]; focus: string[] }) {
  return (
    <>
      {good.length ? <div className="sa-notes" data-kind="good"><h4>ماشي كويس</h4><ul>{good.map((line) => <li key={line}>{line}</li>)}</ul></div> : null}
      {focus.length ? <div className="sa-notes" data-kind="focus"><h4>تتصرف فيه</h4><ul>{focus.map((line) => <li key={line}>{line}</li>)}</ul></div> : null}
    </>
  );
}

function DailyTab({ data, onDay }: { data: DailyData; onDay: (day: string) => void }) {
  const s = data.summary;
  const quiet = data.reps.filter((row) => !row.focus.length && !row.good.length && !row.cases.length);
  const shown = data.reps.filter((row) => row.focus.length || row.good.length || row.cases.length);
  const cell = (label: string, value: number, now: number, before?: number) => (
    <div data-tone={before === undefined || now === before ? undefined : now > before ? "good" : "warning"}><dt>{label}</dt><dd>{value}{before === undefined ? null : <small>أمس {before}</small>}</dd></div>
  );
  return (
    <>
      <div className="sa-week">
        <button type="button" onClick={() => onDay(shiftDay(data.day, -1))}>اليوم اللي قبله</button>
        <div><b>{data.isToday ? "النهارده" : data.day}</b><span>{data.day}{data.isToday ? " · الأرقام لحد دلوقتي" : ""}</span></div>
        <button type="button" disabled={data.isToday} onClick={() => onDay(shiftDay(data.day, 1))}>اليوم اللي بعده</button>
      </div>
      <div className="sa-stats">
        <Stat label="مناديب محتاجين متابعة" value={s.needFollowUp} hint={`من ${s.reps}`} tone={s.needFollowUp ? "warning" : "good"} icon={<UserFocus size={20} weight="duotone" />} />
        <Stat label="سيارات اتباعت" value={s.sales} tone="good" icon={<ShoppingBag size={20} weight="duotone" />} />
        <Stat label="عملاء جداد" value={s.registered} icon={<UsersThree size={20} weight="duotone" />} />
        {data.isToday ? <Stat label="عملاء مستنيين رد" value={s.waiting} tone={s.waiting ? "danger" : undefined} icon={<HourglassMedium size={20} weight="duotone" />} /> : null}
        {data.isToday ? <Stat label="متابعات فات ميعادها" value={s.late} tone={s.late ? "warning" : undefined} icon={<ClockCountdown size={20} weight="duotone" />} /> : null}
      </div>
      {s.top.length ? (
        <Panel title="أهم حاجات تبدأ بيها" sub="أكتر المناديب اللي عندهم ملاحظات">
          <ul className="sa-insights">
            {s.top.map((item) => (
              <li key={item.name} data-tone="warning"><b>{item.name} · {item.branch}</b><p>{item.line}</p></li>
            ))}
          </ul>
        </Panel>
      ) : null}
      <Panel title="مديرو الفروع" sub="كل فرع واللي يتصرف فيه مديره">
        {data.branches.length ? (
          <div className="sa-grid2">
            {data.branches.map((row) => (
              <article className="sa-weekly" key={row.branchCode}>
                <header><Avatar name={row.branch} /><div><h3>{row.branch}</h3><span>{row.managers.length ? row.managers.join("، ") : "مفيش مدير فرع"} · {row.numbers.reps} مندوب</span></div></header>
                <dl>
                  {cell("مبيعات", row.numbers.sales, row.numbers.sales, row.salesYesterday)}
                  {cell("عملاء جداد", row.numbers.registered, row.numbers.registered)}
                  {cell("اتقفلوا", row.numbers.closures, row.numbers.closures)}
                </dl>
                <DailyNotes good={row.good} focus={row.focus} />
                {row.managerOwn.map((own) => (
                  <div className="sa-notes" key={own.name}><h4>{own.name} (شغله الشخصي)</h4><ul>{[...own.good, ...own.focus].map((line) => <li key={line}>{line}</li>)}</ul></div>
                ))}
                {!row.good.length && !row.focus.length ? <p className="sa-quiet">مفيش حاجة لافتة في الفرع النهارده.</p> : null}
              </article>
            ))}
          </div>
        ) : <Empty text="مفيش فروع في النطاق" />}
      </Panel>
      <Panel title="المناديب" sub="اللي ما لقيناش عنده حاجة لافتة بيظهر في الآخر بس" count={shown.length}>
        {shown.length ? (
          <div className="sa-grid2">
            {shown.map((row) => (
              <article className="sa-weekly" key={row.id}>
                <header><Avatar name={row.name} /><div><h3>{row.name}</h3><span>{row.branch}</span></div></header>
                <dl>
                  {cell("مبيعات", row.numbers.sales, row.numbers.sales, row.salesYesterday)}
                  {cell("عملاء جداد", row.numbers.registered, row.numbers.registered)}
                  {cell("رسايل بعتها", row.numbers.messagesSent, row.numbers.messagesSent)}
                </dl>
                {row.callsLine ? <p className="sa-quiet">{row.callsLine}</p> : null}
                <DailyNotes good={row.good} focus={row.focus} />
                {row.cases.length ? <div className="sa-notes"><h4>حالات النهارده</h4><ul>{row.cases.map((item, index) => <li key={index}><VerdictBadge verdict={item.verdict} /> <b>{item.customer}</b> — {item.summary}</li>)}</ul></div> : null}
              </article>
            ))}
          </div>
        ) : <Empty text="مفيش مناديب عندهم ملاحظات النهارده" />}
        {quiet.length ? <p className="sa-quiet">مفيش حاجة لافتة عند: {quiet.map((row) => row.name).join("، ")}.</p> : null}
      </Panel>
    </>
  );
}

function WeeklyTab({ data, onWeek }: { data: WeeklyData; onWeek: (offset: number) => void }) {
  const cell = (label: string, now: number, before: number, lowerIsBetter = false) => (
    <div data-tone={now === before ? undefined : (now < before) === lowerIsBetter ? "good" : "warning"}>
      <dt>{label}</dt><dd>{now}<small>كان {before}</small></dd>
    </div>
  );
  return (
    <>
      <div className="sa-week">
        <button type="button" disabled={data.offset >= 26} onClick={() => onWeek(data.offset + 1)}>الأسبوع الأقدم</button>
        <div><b>{data.offset === 0 ? "الأسبوع ده لحد النهارده" : data.offset === 1 ? "آخر أسبوع كامل" : `من ${data.offset} أسابيع`}</b><span>من {data.from} إلى {data.to} · المقارنة بالأسبوع اللي قبله</span></div>
        <button type="button" disabled={data.offset <= 0} onClick={() => onWeek(data.offset - 1)}>الأسبوع الأحدث</button>
      </div>
      {data.rows.length ? (
        <div className="sa-grid2">
          {data.rows.map((row) => (
            <article className="sa-weekly" key={row.id}>
              <header><Avatar name={row.name} /><div><h3>{row.name}</h3><span>{row.branch}</span></div></header>
              <dl>
                {cell("عملاء جداد", row.now.registered, row.before.registered)}
                {cell("مبيعات", row.now.sales, row.before.sales)}
                {cell("اتقفلوا", row.now.closures, row.before.closures, true)}
                {cell("قفلهم في أول يومين", row.now.quickClosures, row.before.quickClosures, true)}
                {cell("إقفال محتاج مراجعة", row.now.review, row.before.review, true)}
                <div title="الوقت المعتاد من أول رسالة للعميل لحد أول رد من المندوب، من غير الليل والراحة والإجازة"><dt>العميل بيستنى أول رد</dt><dd className="sa-wait">{row.now.responseMinutes === null ? "—" : workDuration(row.now.responseMinutes)}</dd></div>
              </dl>
              <p className="sa-quiet">{row.calls ? `مكالمات: ${row.calls.inAnswered + row.calls.outAnswered} اترد فيها (كان ${(row.callsBefore?.inAnswered || 0) + (row.callsBefore?.outAnswered || 0)}) · ${Math.round(row.calls.talkSeconds / 60)} دقيقة كلام` : "المكالمات: مش مربوط بتحويلة"}</p>
              {row.good.length ? <div className="sa-notes" data-kind="good"><h4>ماشي كويس</h4><ul>{row.good.map((line) => <li key={line}>{line}</li>)}</ul></div> : null}
              {row.focus.length ? <div className="sa-notes" data-kind="focus"><h4>اتكلم معاه في</h4><ul>{row.focus.map((line) => <li key={line}>{line}</li>)}</ul></div> : null}
              {row.cases.length ? <div className="sa-notes"><h4>حالات من أسبوعه</h4><ul>{row.cases.map((item, index) => <li key={index}><VerdictBadge verdict={item.verdict} /> <b>{item.customer}</b> — {item.summary}</li>)}</ul></div> : null}
              {!row.good.length && !row.focus.length && !row.cases.length ? <p className="sa-quiet">مفيش حاجة لافتة الأسبوع ده.</p> : null}
            </article>
          ))}
        </div>
      ) : <Empty text="مفيش مناديب في نطاقك" />}
    </>
  );
}

const ASK_EXAMPLES = ["مين أكتر مندوب محتاج تدريب الأسبوع ده وليه؟", "إيه الفرق بين فرع القادسية وفرع الملتقى الشهر ده؟", "أقولهم إيه في اجتماع السبت؟"];

function AskTab({ data, sending, onAsk }: { data: AskData; sending: boolean; onAsk: (question: string) => Promise<boolean> }) {
  const [text, setText] = useState("");
  const send = () => {
    const question = text.trim();
    if (!question || sending || !data.apiEnabled) return;
    void onAsk(question).then((ok) => { if (ok) setText(""); });
  };
  return (
    <div className="sa-ask">
      {!data.apiEnabled ? <div className="sa-callout"><span>تحليل Claude مقفول. شغله من تبويب الإعدادات علشان تقدر تسأل.</span></div> : null}
      {data.items.length ? (
        <ol>{data.items.map((item) => (
          <li key={item.id}>
            <div className="q">{item.question}</div>
            <div className="a"><Sparkle size={16} weight="fill" /><p>{item.answer}</p></div>
          </li>
        ))}</ol>
      ) : (
        <div className="sa-examples">
          <span>اسأل عن أي مندوب أو فرع أو رقم. مثلاً:</span>
          {ASK_EXAMPLES.map((example) => <button key={example} type="button" onClick={() => setText(example)}>{example}</button>)}
        </div>
      )}
      {sending ? <p className="sa-quiet">بيقرا الأرقام وبيجهز الرد...</p> : null}
      <form onSubmit={(event) => { event.preventDefault(); send(); }}>
        <textarea value={text} maxLength={1500} rows={2} placeholder="اكتب سؤالك" disabled={!data.apiEnabled || sending}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />
        <button type="submit" disabled={!data.apiEnabled || sending || !text.trim()} aria-label="إرسال"><PaperPlaneRight size={19} weight="fill" /></button>
      </form>
    </div>
  );
}

function SalesTab({ data }: { data: SalesData }) {
  const t = data.totals;
  const table = (title: string, rows: Breakdown) => {
    return (
      <Panel title={title} sub="البار = نسبة العملاء اللي اشتروا">
        {rows.length ? (
          <ul className="sa-breakdown">
            {rows.map((row) => (
              <li key={row.name}>
                <div><b>{row.name}</b><span>{row.buyers} اشتروا من {row.customers} عميل · {row.conversion}%{row.sold !== row.buyers ? ` · ${plural(row.sold, "سيارة", "سيارتين", "سيارات", "سيارة")}` : ""}</span></div>
                <i className="sa-track"><u style={{ width: `${Math.min(100, row.conversion)}%` }} /></i>
              </li>
            ))}
          </ul>
        ) : <Empty text="مفيش بيانات في الفترة" />}
      </Panel>
    );
  };
  return (
    <>
      <div className="sa-stats">
        <Stat label="عملاء الفترة" value={t.customers} icon={<UsersThree size={20} weight="duotone" />} />
        <Stat label="سيارات اتباعت" value={t.sold} tone="good" icon={<ShoppingBag size={20} weight="duotone" />} />
        <Stat label="عملاء اشتروا" hint={`${t.buyers} من ${t.customers}`} value={`${t.conversion}%`} icon={<ChartLineUp size={20} weight="duotone" />} />
        <Stat label="غير مؤهل" value={t.notQualified} tone={t.notQualified ? "warning" : undefined} icon={<XCircle size={20} weight="duotone" />} />
        <Stat label="اشتروا ومسجلين من قبل الفترة" value={t.earlierBuyers} icon={<CalendarBlank size={20} weight="duotone" />} />
      </div>
      {data.insights?.length ? (
        <Panel title="التحليل والمقترحات" sub="أهم اللي في الفترة دي، وتعمل فيه إيه">
          <ul className="sa-insights">
            {data.insights.map((item) => (
              <li key={item.title} data-tone={item.tone}>
                <b>{item.title}</b>
                <p>{item.detail}</p>
                <div><Lightning size={15} weight="fill" /><span>{item.action}</span></div>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      <div className="sa-grid2">
        {table("حسب الفرع", data.branches)}
        {table("حسب القسم", data.departments)}
        {table("حسب المصدر", data.sources)}
        <Panel title="العملاء وصلوا لفين">
          {data.statuses.length ? (
            <ul className="sa-breakdown">
              {data.statuses.map((row) => (
                <li key={row.name}>
                  <div><b>{row.name}</b><span>{row.count} عميل · {t.customers ? Math.round((row.count / t.customers) * 100) : 0}%</span></div>
                  <i className="sa-track"><u style={{ width: `${t.customers ? (row.count / t.customers) * 100 : 0}%` }} /></i>
                </li>
              ))}
            </ul>
          ) : <Empty text="مفيش بيانات في الفترة" />}
        </Panel>
      </div>
    </>
  );
}

function SettingsTab({ settings, staff, trainingCandidates, saving, onSave }: { settings: Settings; trainingCandidates: Array<{ id: string; name: string }>; staff: Staff; saving: boolean; onSave: (patch: Partial<Settings>) => void }) {
  const [limit, setLimit] = useState(String(settings.ideasDailyLimit));
  const [lookback, setLookback] = useState(String(settings.ideasLookbackDays));
  useEffect(() => { setLimit(String(settings.ideasDailyLimit)); setLookback(String(settings.ideasLookbackDays)); }, [settings.ideasDailyLimit, settings.ideasLookbackDays]);
  const commit = (key: "ideasDailyLimit" | "ideasLookbackDays", raw: string, min: number, max: number) => {
    const value = Math.trunc(Number(raw));
    if (!Number.isFinite(value) || value < min || value > max || value === settings[key]) { setLimit(String(settings.ideasDailyLimit)); setLookback(String(settings.ideasLookbackDays)); return; }
    onSave({ [key]: value });
  };
  const toggle = (label: string, checked: boolean, onClick: () => void) => (
    <button type="button" role="switch" className="sa-switch" aria-checked={checked} aria-label={label} disabled={saving} onClick={onClick}><i /></button>
  );
  const excluded = new Set(settings.excludedUserIds);
  return (
    <div className="sa-settings">
      <Panel title="التشغيل">
        <div className="sa-setting">
          <div><b>تحليل Claude (API): {settings.apiEnabled ? "شغال" : "مقفول"}</b><span>وهو شغال، Claude يقرا الإقفالات الجديدة ويصنفها بدقة أعلى، وده له تكلفة. وهو مقفول التقرير يكمل بالتصنيف العادي من غير أي تكلفة.</span></div>
          {toggle("تحليل Claude", settings.apiEnabled, () => onSave({ apiEnabled: !settings.apiEnabled }))}
        </div>
        <div className="sa-setting">
          <div><b>التنبيهات: {settings.alertsEnabled ? "شغالة" : "مقفولة"}</b><span>إقفال محتاج مراجعة، سبب إقفال جديد، إقفال عدد كبير في يوم، وملخص يومي. بتوصل لمدير النظام فقط.</span></div>
          {toggle("التنبيهات", settings.alertsEnabled, () => onSave({ alertsEnabled: !settings.alertsEnabled }))}
        </div>
        <div className="sa-setting">
          <div><b>جمع تفكير العملاء: {settings.ideasEnabled ? "شغال" : "مقفول"}</b><span>بيحلل كل عميل اتباع أو اتقفل مرة واحدة بس، ويطلع بطاقة عن اللي كان عايزه واللي وقفه. محتاج «تحليل Claude» شغال، وله تكلفة في حدود اللي تحدده تحت.</span></div>
          {toggle("جمع تفكير العملاء", settings.ideasEnabled, () => onSave({ ideasEnabled: !settings.ideasEnabled }))}
        </div>
        <div className="sa-setting">
          <div><b>الحد اليومي للأفكار</b><span>أقصى عدد عملاء بيتحللوا في اليوم (من 0 إلى 200). لو وصل له بيقف لحد بكرة.</span></div>
          <input className="sa-number" type="number" inputMode="numeric" min={0} max={200} value={limit} disabled={saving} aria-label="الحد اليومي للأفكار"
            onChange={(event) => setLimit(event.target.value)} onBlur={() => commit("ideasDailyLimit", limit, 0, 200)} />
        </div>
        <div className="sa-setting">
          <div><b>بيرجع كام يوم</b><span>بيحلل العملاء اللي اتباعوا أو اتقفلوا في آخر كام يوم (من 7 إلى 120).</span></div>
          <input className="sa-number" type="number" inputMode="numeric" min={7} max={120} value={lookback} disabled={saving} aria-label="عدد الأيام"
            onChange={(event) => setLookback(event.target.value)} onBlur={() => commit("ideasLookbackDays", lookback, 7, 120)} />
        </div>
        <div className="sa-setting">
          <div><b>تحليل المكالمات: {settings.callsEnabled ? "شغال" : "مقفول"}</b><span>Claude يقرا تفريغ المكالمة ويطلع اللي العميل عايزه واللي وقفه والمندوب فاته إيه. محتاج «تحليل Claude» شغال، وله تكلفة.</span></div>
          {toggle("تحليل المكالمات", settings.callsEnabled, () => onSave({ callsEnabled: !settings.callsEnabled }))}
        </div>
        <div className="sa-setting">
          <div><b>الحد اليومي للمكالمات</b><span>أقصى عدد مكالمات بتتحلل في اليوم (من 0 إلى 500).</span></div>
          <input key={settings.callsDailyLimit} className="sa-number" type="number" inputMode="numeric" min={0} max={500} defaultValue={settings.callsDailyLimit} disabled={saving} aria-label="الحد اليومي للمكالمات"
            onBlur={(event) => { const value = Math.trunc(Number(event.target.value)); if (event.target.value !== "" && value >= 0 && value <= 500 && value !== settings.callsDailyLimit) onSave({ callsDailyLimit: value }); else event.target.value = String(settings.callsDailyLimit); }} />
        </div>
        <div className="sa-setting">
          <div><b>اقتراحات المدير في الشات: {settings.coachEnabled ? "شغالة" : "مقفولة"}</b><span>زر «مقترحات المدير» في محادثة العميل. المندوب بيراجع الرد ويبعته بنفسه. محتاج «تحليل Claude» شغال.</span></div>
          {toggle("اقتراحات المدير", settings.coachEnabled, () => onSave({ coachEnabled: !settings.coachEnabled }))}
        </div>
      </Panel>
      <Panel title="مين بنتابعه" sub="الدوام ويوم الإجازة بيتقروا من إعدادات الحضور والانصراف. لو عايز تعدلهم عدلهم هناك. والمفتاح تقفله لأي حد استقال.">
        {staff.length ? staff.map((person) => (
          <div className="sa-setting" key={person.id}>
            <Avatar name={person.name} />
            <div><b>{person.name}</b><span>{person.branch}{excluded.has(person.id) ? " · خارج المتابعة" : ""}</span></div>
            {!excluded.has(person.id) ? <span className="sa-schedule" data-missing={!person.schedule}>{person.schedule || "مالوش جدول في الحضور (بنحسب 9–12 و3–9)"}</span> : null}
            {toggle(person.name, !excluded.has(person.id), () => onSave({
              excludedUserIds: excluded.has(person.id) ? settings.excludedUserIds.filter((id) => id !== person.id) : [...settings.excludedUserIds, person.id],
            }))}
          </div>
        )) : <Empty text="مفيش موظفين مبيعات" />}
      </Panel>
      <Panel title="خطة التدريب: مين يشوفها" sub="اللي تشغله يظهر له تاب «خطة التدريب»، ويشوف المناديب اللي في نطاقه بس. طول ما فيه حد متشغل، الخطط بتتجهز كل أسبوع لوحدها (محتاج «تحليل Claude»). القائمة فيها اللي عنده صلاحية فتح الصفحة.">
        {trainingCandidates.length ? trainingCandidates.map((person) => {
          const on = settings.trainingUserIds.includes(person.id);
          return (
            <div className="sa-setting" key={person.id}>
              <Avatar name={person.name} />
              <div><b>{person.name}</b></div>
              {toggle(`خطة التدريب: ${person.name}`, on, () => onSave({
                trainingUserIds: on ? settings.trainingUserIds.filter((id) => id !== person.id) : [...settings.trainingUserIds, person.id],
              }))}
            </div>
          );
        }) : <Empty text="مفيش يوزرات عندهم صلاحية فتح الصفحة" />}
      </Panel>
      {settings.updatedAt ? <p className="sa-foot">آخر تغيير: {formatDate(settings.updatedAt)}{settings.updatedByName ? ` — ${settings.updatedByName}` : ""}</p> : null}
    </div>
  );
}

export function CrmSalesAgentPage() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const admin = Boolean(user?.permissions?.includes("platform.superadmin") || user?.roleCodes?.some((code) => ["admin", "system_admin"].includes(code)));
  const canClosures = hasPermission(user, "crm.sales_agent.closures");
  const [trainingAllowed, setTrainingAllowed] = useState(false);
  useEffect(() => {
    void crmFetch<{ allowed: boolean }>("/api/crm/sales-agent?tab=training_access").then((result) => setTrainingAllowed(result.allowed)).catch(() => undefined);
  }, []);
  const tabs = ([
    { key: "live", label: "اللوحة الحية", icon: Broadcast, show: true },
    { key: "closures", label: "تقرير الإقفالات", icon: ClipboardText, show: canClosures },
    { key: "weekly", label: "التقرير الأسبوعي", icon: CalendarBlank, show: hasPermission(user, "crm.sales_agent.reps") },
    { key: "daily", label: "التقرير اليومي", icon: Notebook, show: admin },
    { key: "ideas", label: "تفكير العملاء", icon: Lightbulb, show: admin },
    { key: "reps", label: "المناديب", icon: UserFocus, show: hasPermission(user, "crm.sales_agent.reps") },
    { key: "managers", label: "المديرين", icon: UsersThree, show: hasPermission(user, "crm.sales_agent.managers") },
    { key: "sales", label: "تحليل المبيعات", icon: ChartLineUp, show: hasPermission(user, "crm.sales_agent.sales") },
    { key: "calls", label: "المكالمات", icon: PhoneCall, show: admin },
    { key: "training", label: "خطة التدريب", icon: Notebook, show: admin || trainingAllowed },
    { key: "ask", label: "اسأل المدير", icon: Sparkle, show: admin },
    { key: "settings", label: "الإعدادات", icon: Gear, show: admin },
  ] as const).filter((item) => item.show);

  const [tab, setTab] = useState<Tab>(() => tabs.find((item) => item.key === params.get("tab"))?.key || (params.get("tab") === "training" ? "training" : "live"));
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [week, setWeek] = useState(1);
  const [day, setDay] = useState(() => (/^\d{4}-\d{2}-\d{2}$/.test(params.get("day") || "") ? String(params.get("day")) : today()));
  const [data, setData] = useState<{ tab: Tab; value: any } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestRef = useRef(0);
  const hasPeriod = tab === "closures" || tab === "reps" || tab === "managers" || tab === "sales" || tab === "calls";

  const load = useCallback(async (silent = false) => {
    const id = ++requestRef.current;
    if (!silent) setLoading(true);
    try {
      const value = await crmFetch<any>(`/api/crm/sales-agent${queryString(hasPeriod ? { tab, from, to } : tab === "weekly" ? { tab, week: String(week) } : tab === "daily" ? { tab, day } : { tab })}`);
      if (id !== requestRef.current) return;
      setData({ tab, value });
      setError("");
    } catch (reason) {
      if (id !== requestRef.current) return;
      setError(reason instanceof Error ? reason.message : "تعذر تحميل البيانات");
    } finally {
      if (id === requestRef.current) setLoading(false);
    }
  }, [tab, from, to, week, day, hasPeriod]);

  useEffect(() => { void load(); }, [load]);
  const autoRefresh = tab === "live" || (tab === "sales" && to >= today());
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(true); }, 120_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, load]);

  async function save(patch: Partial<Settings>) {
    setBusy(true); setError("");
    requestRef.current += 1;
    try {
      const result = await crmFetch<{ settings: Settings }>("/api/crm/sales-agent", { method: "PUT", body: JSON.stringify(patch) });
      setData((previous) => ({ tab: "settings", value: { ...(previous?.tab === "settings" ? previous.value : {}), settings: result.settings } }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر حفظ الإعداد");
    } finally {
      setBusy(false);
    }
  }

  async function runPatterns() {
    setBusy(true); setError("");
    try {
      const value = await crmFetch<IdeasData>("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action: "patterns" }) });
      setData({ tab: "ideas", value });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تلخيص الأنماط");
    } finally {
      setBusy(false);
    }
  }

  async function runIdeas() {
    setBusy(true); setError("");
    try {
      const value = await crmFetch<IdeasData>("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action: "ideas" }) });
      setData({ tab: "ideas", value });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تشغيل التحليل");
    } finally {
      setBusy(false);
    }
  }
  async function runBackfill(action: BackfillAction) {
    setBusy(true); setError("");
    try {
      const value = await crmFetch<IdeasData>("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action }) });
      setData({ tab: "ideas", value });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تنفيذ العملية");
    } finally {
      setBusy(false);
    }
  }

  const backfilling = tab === "ideas" && data?.tab === "ideas" && (data.value as IdeasData).backfill?.status === "running";
  useEffect(() => {
    if (!backfilling) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(true); }, 20_000);
    return () => window.clearInterval(timer);
  }, [backfilling, load]);

  async function runReview() {
    setBusy(true); setError("");
    try {
      await crmFetch("/api/crm/sales-agent", { method: "POST", body: "{}" });
      await load(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تنفيذ المراجعة");
    } finally {
      setBusy(false);
    }
  }

  const decide: Decide = async (eventId, verdict, note) => {
    setBusy(true); setError("");
    try {
      await crmFetch("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action: "feedback", eventId, verdict, note }) });
      await load(true);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر حفظ القرار");
      return false;
    } finally {
      setBusy(false);
    }
  };

  async function ask(question: string) {
    setBusy(true); setError("");
    try {
      const value = await crmFetch<AskData>("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action: "ask", question }) });
      setData((previous) => (previous?.tab === "ask" ? { tab: "ask", value } : previous));
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر إرسال السؤال");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const current = data?.tab === tab ? data.value : null;
  return (
    <div className="crm-page sa">
      <div className="sa-head">
        <span className="sa-logo"><Brain size={26} weight="duotone" /></span>
        <div>
          <h1>مدير المبيعات الذكي</h1>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} aria-label="تحديث"><ArrowClockwise size={17} /> تحديث</button>
      </div>
      <SectionDeck items={tabs} active={tab} onSelect={(key) => setTab(key as Tab)} />
      <SwipeStage items={tabs} active={tab} onSelect={(key) => setTab(key as Tab)}>
      {hasPeriod ? (
        <div className="sa-period">
          <CalendarBlank size={18} weight="duotone" />
          <label>من<input type="date" value={from} max={to} onChange={(event) => event.target.value && setFrom(event.target.value)} /></label>
          <label>إلى<input type="date" value={to} min={from} onChange={(event) => event.target.value && setTo(event.target.value)} /></label>
        </div>
      ) : null}
      {error ? <div className="sa-error" role="alert"><WarningCircle size={18} weight="fill" /> {error}</div> : null}
      {!current ? (loading ? <div className="crm-loading-panel">جاري التحميل...</div> : null)
        : tab === "live" ? <LiveTab data={current as LiveData} onOpenClosures={canClosures ? () => setTab("closures") : null} />
        : tab === "closures" ? <ClosuresTab data={current as ClosuresData} admin={admin} running={busy} onRun={() => void runReview()} onDecide={decide} />
        : tab === "weekly" ? <WeeklyTab data={current as WeeklyData} onWeek={setWeek} />
        : tab === "ideas" ? <IdeasTab data={current as IdeasData} admin={admin} running={busy} onRun={() => void runIdeas()} onPatterns={() => void runPatterns()} onBackfill={(action) => void runBackfill(action)} />
        : tab === "daily" ? <DailyTab data={current as DailyData} onDay={setDay} />
        : tab === "calls" ? <CallsTab data={current as CallsData} onImported={() => void load(true)} />
        : tab === "training" ? <TrainingTab data={current as TrainingData} onReload={() => void load(true)} />
        : tab === "ask" ? <AskTab data={current as AskData} sending={busy} onAsk={ask} />
        : tab === "reps" ? <RepsTab data={current as RepsData} />
        : tab === "managers" ? <ManagersTab data={current as ManagersData} />
        : tab === "sales" ? <SalesTab data={current as SalesData} />
        : <SettingsTab settings={current.settings as Settings} staff={(current.staff || []) as Staff} trainingCandidates={current.trainingCandidates || []} saving={busy} onSave={(patch) => void save(patch)} />}
      {autoRefresh && current ? <p className="sa-foot"><Lightning size={14} /> {tab === "live" ? "بتتحدث لوحدها كل دقيقتين. مكالمات الجوال الشخصي والواتساب الشخصي مش ظاهرين هنا." : "الأرقام والتحليل والمقترحات بتتحدث لوحدها كل دقيقتين."}</p> : null}
      </SwipeStage>
    </div>
  );
}
