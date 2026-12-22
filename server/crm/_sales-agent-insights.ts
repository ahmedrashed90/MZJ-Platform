/**
 * قراءة أرقام المبيعات: أهم الملاحظات في الفترة ومقترح عملي لكل واحدة.
 * دالة نقية بدون قاعدة بيانات وبدون API.
 */
import { CATEGORIES, type Category } from "./_sales-agent-classify.js";

export type SalesGroup = { name: string; customers: number; buyers: number; sold: number; notQualified: number; conversion: number };
export type SalesInsight = { tone: "good" | "warning" | "danger"; title: string; detail: string; action: string };

type Input = {
  totals: SalesGroup; previous: { sold: number; from: string; to: string };
  branches: SalesGroup[]; sources: SalesGroup[]; statuses: Array<{ name: string; count: number }>;
  closures: Array<{ category: Category }> | null;
};

const MIN_SAMPLE = 20;

export function previousPeriod(from: string, to: string) {
  const day = 86_400_000;
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  if (from.endsWith("-01") && from.slice(0, 7) === to.slice(0, 7)) {
    // من أول الشهر: نفس الأيام من الشهر السابق.
    const [year, month] = from.split("-").map(Number);
    const last = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
    const lastOfCurrent = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const toDay = Number(to.slice(8)) === lastOfCurrent ? last : Math.min(Number(to.slice(8)), last);
    return { from: iso(Date.UTC(year, month - 2, 1)), to: iso(Date.UTC(year, month - 2, toDay)) };
  }
  return { from: iso(start - (end - start) - day), to: iso(start - day) };
}

function percent(part: number, total: number) {
  return total ? Math.round((part / total) * 100) : 0;
}

export function buildSalesInsights(input: Input): SalesInsight[] {
  const { totals, previous } = input;
  const out: SalesInsight[] = [];
  const diff = totals.sold - previous.sold;
  if (previous.sold && diff) {
    out.push({
      tone: diff > 0 ? "good" : "danger",
      title: diff > 0 ? `المبيعات زادت ${percent(diff, previous.sold)}%` : `المبيعات نزلت ${percent(-diff, previous.sold)}%`,
      detail: `${totals.sold} سيارة في الفترة دي، مقابل ${previous.sold} من ${previous.from} إلى ${previous.to}.`,
      action: diff > 0 ? "شوف أنهي فرع أو مندوب جابت منه الزيادة، وكرر اللي عمله مع الباقيين." : "قبل ما تزود إعلانات، راجع المؤجلين والمتابعات المتأخرة. دول عملاء مدفوع تمنهم أصلاً.",
    });
  }

  const branches = input.branches.filter((row) => row.customers >= MIN_SAMPLE).sort((a, b) => b.conversion - a.conversion);
  if (branches.length >= 2) {
    const best = branches[0];
    const worst = branches[branches.length - 1];
    const extra = Math.floor(worst.customers * best.conversion / 100) - worst.buyers;
    if (extra >= 1) out.push({
      tone: "warning",
      title: `${worst.name} أقل فرع في تحويل العملاء لمشترين`,
      detail: `اشترى عنده ${worst.buyers} من ${worst.customers} عميل (${worst.conversion}%)، وفي ${best.name} ${best.buyers} من ${best.customers} (${best.conversion}%). لو كان بنفس نسبة ${best.name} كان هيزيد حوالي ${extra} مشتري.`,
      action: `خلي مدير ${worst.name} يقعد يوم مع فريق ${best.name} ويشوف بيتعاملوا إزاي من أول رسالة لحد البيع. وراجع هل نوعية العملاء اللي بتروح للفرعين واحدة.`,
    });
  }

  const dead = input.sources.filter((row) => row.customers >= MIN_SAMPLE && row.buyers === 0).sort((a, b) => b.customers - a.customers);
  if (dead.length) {
    const count = dead.reduce((sum, row) => sum + row.customers, 0);
    out.push({
      tone: "danger",
      title: `${count} عميل من مصادر ما طلعش منها ولا مشتري`,
      detail: `${dead.map((row) => `${row.name} (${row.customers})`).join("، ")}. ده ${percent(count, totals.customers)}% من عملاء الفترة.`,
      action: `افتح 10 عملاء من ${dead[0].name} وشوف: هل هما ناس عايزة تشتري؟ لو لأ، المشكلة في استهداف الإعلان وده كلام مع التسويق. لو آه، المشكلة في المتابعة. وانتبه إن عميل آخر الفترة ممكن لسه ما لحقش يشتري.`,
    });
  }

  // المصادر التي يُسجل فيها العميل وقت البيع نسبتها 100% ولا تصلح للمقارنة.
  const sources = input.sources.filter((row) => row.customers >= MIN_SAMPLE && row.buyers > 0 && row.buyers < row.customers).sort((a, b) => b.conversion - a.conversion);
  if (sources.length) {
    const best = sources[0];
    out.push({
      tone: "good",
      title: `أحسن مصدر بعدد عملاء يتقاس عليه: ${best.name}`,
      detail: `اشترى منه ${best.buyers} من ${best.customers} عميل (${best.conversion}%).`,
      action: "اديله أولوية في سرعة الرد، واسأل التسويق إيه الإعلان اللي بيجيب العملاء دول.",
    });
  }

  if (totals.customers >= MIN_SAMPLE && percent(totals.notQualified, totals.customers) >= 40) {
    let detail = `${totals.notQualified} من ${totals.customers} عميل (${percent(totals.notQualified, totals.customers)}%) اتقفلوا «غير مؤهل».`;
    let action = "راجع أسباب الإقفال في تقرير الإقفالات وابدأ بأكتر سبب بيتكرر.";
    if (input.closures?.length) {
      const counts = new Map<Category, number>();
      for (const item of input.closures) counts.set(item.category, (counts.get(item.category) || 0) + 1);
      const [top, total] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      detail += ` أكتر سبب في الإقفالات اللي اتراجعت: ${CATEGORIES[top]} (${total} من ${input.closures.length}).`;
      const actions: Partial<Record<Category, string>> = {
        finance: "قبل أي إقفال تمويل، المندوب يعرض حاجة من تلاتة: سيارة أرخص، دفعة أولى أكبر، أو كفيل وجهة تمويل تانية.",
        unavailable: "قبل أي إقفال «عدم توفر»، المندوب يسأل الفروع التانية ويعرض أقرب سيارة موجودة.",
        not_customer: "ده غالباً من الإعلان أو الفورم. زود سؤال تأهيل في الفورم، وابعت الأرقام للتسويق.",
        no_reason: "امنع الإقفال من غير سبب: كل «غير مؤهل» لازم معاه ملاحظة.",
        unreachable: "حدد عدد محاولات قبل الإقفال، مثلاً 3 اتصالات في أوقات مختلفة على يومين.",
        used: "جهز رد ثابت لطالب المستعمل: أرخص سيارة جديدة وقسطها.",
      };
      action = actions[top] || action;
    }
    out.push({ tone: "warning", title: "أغلب العملاء بيخرجوا قبل البيع", detail, action });
  }

  const delayed = input.statuses.find((row) => row.name === "مؤجل")?.count || 0;
  if (delayed >= 10) out.push({
    tone: "warning",
    title: `${delayed} عميل مؤجل`,
    detail: `لا اشتروا ولا رفضوا، و${percent(delayed, totals.customers)}% من عملاء الفترة. دي أقرب مبيعات ممكنة من غير ولا ريال إعلان زيادة.`,
    action: "كل مندوب يطلع المؤجلين عنده ويكلمهم الأسبوع ده، ويطلع من كل مكالمة بميعاد زيارة أو سبب رفض.",
  });
  return out;
}
