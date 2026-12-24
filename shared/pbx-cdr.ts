/**
 * قراءة سجل المكالمات (CDR) المنزّل من سنترال Grandstream وتحويله لمكالمات على مستوى التحويلة.
 * ملف نقي: بيستخدمه المتصفح (تقليل الملف قبل الرفع) والسيرفر (التصنيف).
 */

/** أعمدة السجل اللي بنحتاجها فقط، بالترتيب ده في الصف المختصر. */
export const CDR_COLUMNS = ["Session", "Unique ID", "Caller Number", "Callee Number", "Start Time", "Talk Time", "Call Status", "Action Type", "Dest Channel Extension"] as const;
export type CdrRow = string[];

export type PbxCall = {
  callKey: string;
  /** "" لمكالمة داخلة ماردش عليها حد، و OTHER_EXTENSION لكلام تم مع تحويلة مش مربوطة. */
  extension: string;
  direction: "in" | "out" | "missed";
  answered: boolean;
  /** ISO بتوقيت الرياض. */
  startedAt: string;
  talkSeconds: number;
  /** بصيغة 9665XXXXXXXX. */
  phone: string;
};

/** كلام تم من تحويلة مش متابعة: بيتحفظ بس علشان العميل ما يظهرش «محتاج إعادة اتصال» وهو اتكلم مع زميل. */
export const OTHER_EXTENSION = "*";

function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') { field += '"'; i += 1; }
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field); field = "";
      if (row.length > 1 || row[0]) rows.push(row);
      row = [];
    } else field += char;
  }
  row.push(field);
  if (row.length > 1 || row[0]) rows.push(row);
  return rows;
}

/**
 * رد cdrapi من السنترال (JSON) بنفس أعمدة ملف CSV: كل عنصر في cdr_root مكالمة،
 * وأطرافها جوه main_cdr و sub_cdr_N (أو العنصر نفسه لو طرف واحد).
 */
export function rowsFromCdrApi(root: unknown): CdrRow[] {
  const rows: CdrRow[] = [];
  const text = (value: unknown) => String(value ?? "").trim();
  const walk = (node: any, key: string) => {
    if (!node || typeof node !== "object") return;
    if (node.start !== undefined && node.src !== undefined) {
      rows.push([key || text(node.session) || text(node.uniqueid), text(node.uniqueid), text(node.src), text(node.dst), text(node.start), text(node.billsec), text(node.disposition), text(node.action_type), text(node.dstchannel_ext)]);
      return;
    }
    for (const child of Object.values(node)) walk(child, key);
  };
  for (const call of Array.isArray(root) ? root : []) walk(call, text((call as any)?.cdr));
  return rows;
}

export function readCdrCsv(text: string): CdrRow[] {
  const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/, ""));
  const indexes = CDR_COLUMNS.map((name) => (header || []).findIndex((cell) => cell.trim() === name));
  const missing = CDR_COLUMNS.filter((_, i) => indexes[i] < 0);
  if (missing.length) throw new Error(`الملف مش سجل مكالمات من السنترال. أعمدة ناقصة: ${missing.join("، ")}`);
  return rows.map((row) => indexes.map((index) => (row[index] || "").trim()));
}

/** دفعات للرفع من غير ما صفوف نفس المكالمة تتقسم. */
export function batchCdrRows(rows: CdrRow[], size = 4000): CdrRow[][] {
  const calls = new Map<string, CdrRow[]>();
  for (const row of rows) {
    const key = row[0] || row[1];
    const list = calls.get(key);
    if (list) list.push(row); else calls.set(key, [row]);
  }
  const batches: CdrRow[][] = [];
  let batch: CdrRow[] = [];
  for (const list of calls.values()) {
    if (batch.length && batch.length + list.length > size) { batches.push(batch); batch = []; }
    batch.push(...list);
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/** رقم خارجي بصيغة موحدة، أو "" لو داخلي أو ناقص. */
export function customerPhone(value: string) {
  let phone = String(value || "").replace(/\D/g, "");
  if (phone.startsWith("00")) phone = phone.slice(2);
  if (/^05\d{8}$/.test(phone)) phone = `966${phone.slice(1)}`;
  else if (/^5\d{8}$/.test(phone)) phone = `966${phone}`;
  return /^\d{9,15}$/.test(phone) ? phone : "";
}

export function classifyCdr(rows: CdrRow[], extensions: Iterable<string>): PbxCall[] {
  const linked = new Set(extensions);
  const calls = new Map<string, CdrRow[]>();
  for (const row of rows) {
    const key = row[0] || row[1];
    if (!key) continue;
    const list = calls.get(key);
    if (list) list.push(row); else calls.set(key, [row]);
  }
  const result: PbxCall[] = [];
  for (const [callKey, legs] of calls) {
    // أول صف في المكالمة هو الأساسي: منه المتصل ووقت البداية.
    const first = legs.reduce((a, b) => (b[4] < a[4] ? b : a));
    const time = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(first[4]);
    if (!time) continue;
    const startedAt = `${time[1]}T${time[2]}+03:00`;
    const caller = first[2];
    const talk = (row: CdrRow) => Math.max(0, Math.trunc(Number(row[5])) || 0);
    const answered = (row: CdrRow) => row[6] === "ANSWERED" && talk(row) > 0;
    const callerPhone = customerPhone(caller);

    if (!callerPhone) {
      // صادرة: المتصل تحويلة والطرف التاني رقم خارجي.
      if (!/^\d{2,6}$/.test(caller)) continue;
      const outgoing = legs.filter((row) => row[2] === caller && customerPhone(row[3]));
      if (!outgoing.length) continue;
      const talkSeconds = Math.max(0, ...outgoing.filter(answered).map(talk));
      if (!linked.has(caller) && !talkSeconds) continue;
      result.push({ callKey, extension: linked.has(caller) ? caller : OTHER_EXTENSION, direction: "out", answered: talkSeconds > 0, startedAt, talkSeconds, phone: customerPhone(outgoing[0][3]) });
      continue;
    }

    // داخلة من عميل: نعرف مين رد من صف التحويلة نفسها (مش القائمة الصوتية ولا المجموعة ولا البريد الصوتي).
    const humans = legs.filter((row) => answered(row) && row[7] !== "VM" && /^\d{2,6}$/.test(row[3]) && (!row[8] || row[8] === row[3]) && !/^IVR/.test(row[7]) && !isPbxService(row, legs));
    if (!humans.length) {
      result.push({ callKey, extension: "", direction: "missed", answered: false, startedAt, talkSeconds: 0, phone: callerPhone });
      continue;
    }
    const answeredBy = [...new Set(humans.map((row) => row[3]))];
    if (!answeredBy.some((extension) => linked.has(extension))) {
      result.push({ callKey, extension: OTHER_EXTENSION, direction: "in", answered: true, startedAt, talkSeconds: Math.max(...humans.map(talk)), phone: callerPhone });
      continue;
    }
    for (const extension of answeredBy) {
      if (!linked.has(extension)) continue;
      const talkSeconds = Math.max(...humans.filter((row) => row[3] === extension).map(talk));
      result.push({ callKey, extension, direction: "in", answered: true, startedAt, talkSeconds, phone: callerPhone });
    }
  }
  return result;
}

/** صف رقمه رقم خدمة في السنترال (قائمة صوتية أو مجموعة رنين)، مش موظف. */
function isPbxService(row: CdrRow, legs: CdrRow[]) {
  return legs.some((leg) => leg[7] === `IVR[${row[3]}]` || leg[7] === `RINGGROUP[${row[3]}]` || leg[7] === `QUEUE[${row[3]}]`);
}

/**
 * التسجيل الرسمي من 1 يناير 2027. قبله «وضع تجربة»: مكالمات ديسمبر تتحفظ، والشاشات بتعرض من
 * يوم التشغيل (PBX_SHOW_START)، ومن أول يناير بتعرض من 1 يناير لوحدها من غير رفع جديد.
 */
export const PBX_CALLS_START = "2027-01-01T00:00:00+03:00";
/** المكالمات من الوقت ده وبعده هي اللي بتتسجل ليد؛ القديمة اتسجلت للتجربة بس. */
export const PBX_LEADS_START = "2026-12-22T19:00:00+03:00";
export const PBX_TEST_START = "2026-12-01T00:00:00+03:00";
/** بداية كل الأرقام اللي بتظهر في وضع التجربة: يوم التشغيل من أوله. الأقدم محفوظ ومش بيتحسب. */
export const PBX_SHOW_START = "2026-12-22T00:00:00+03:00";
export const pbxTestMode = (now = Date.now()) => now < Date.parse(PBX_CALLS_START);
export const pbxVisibleFrom = (now = Date.now()) => (pbxTestMode(now) ? PBX_SHOW_START : PBX_CALLS_START);
