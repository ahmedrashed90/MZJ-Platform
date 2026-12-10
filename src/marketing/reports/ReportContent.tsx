import type { ReportBase, ReportDetail, ReportMetricResult, ReportSummary } from '../../../shared/marketing-unified-report';
import { buildUnifiedReport, qualityLevel, reportPlatformLabels } from '../../../shared/marketing-unified-report';

const number = (value: number | null, digits = 0) => value === null ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const money = (value: number | null) => value === null ? '—' : `${number(value, 2)} ر.س`;
const compact = (value: string, limit = 76) => value.length <= limit ? value : `${value.slice(0, limit).trimEnd()}…`;

function CustomerCount({value}:{value:ReportSummary}){return <span>{number(value.customers)}</span>;}

/** These are the eight summary fields in the approved report example, in the same order. */
function Summary({ value }: { value: ReportSummary }) {
  return <div className="mr-summary">
    <div className="mr-stat mr-spend"><span>قيمة الحملة الفعلية</span><strong>{money(value.spend)}</strong></div>
    <div className="mr-stat"><span>عدد المنتجات</span><strong>{number(value.products)}</strong></div>
    <div className="mr-stat"><span>إجمالي عدد العملاء</span><strong><CustomerCount value={value}/></strong></div>
    <div className="mr-stat"><span>متوسط تكلفة الليد</span><strong>{money(value.cpl)}</strong></div>
    <div className="mr-stat"><span>التفاعل</span><strong>{number(value.interactions)}</strong></div>
    <div className="mr-stat"><span>عدد العملاء - غير مؤهل</span><strong>{number(value.unqualified)}</strong></div>
    <div className="mr-stat"><span>عدد العملاء - مؤهل</span><strong>{number(value.qualified)}</strong></div>
    <div className="mr-stat mr-sold"><span>عدد العملاء - تم البيع</span><strong>{number(value.sold)}</strong></div>
  </div>;
}

function NameCell({ row, kind }: { row: ReportDetail; kind: 'group' | 'ad' }) {
  const product = row.productNames.join('، ');
  const limit = kind === 'ad' ? 36 : 76;
  const long = row.name.length > limit || product.length > limit;
  return <div className="mr-name">
    {kind === 'ad' && product && <strong className="mr-product mr-compact" title={product} dir="auto">{compact(product, limit)}</strong>}
    {long ? <details className="mr-full-name"><summary title={row.name}><span className="mr-compact" dir="auto">{compact(row.name, limit)}</span><span className="mr-name-action">عرض الاسم</span></summary><div className="mr-name-expanded"><p dir="auto">{row.name}</p>{kind === 'ad' && product && <p dir="auto">{product}</p>}</div></details> : <span className="mr-compact" dir="auto" title={row.name}>{row.name}</span>}
    {kind === 'ad' && <small className="mr-group-name mr-compact" title={row.groupName} dir="auto">{compact(row.groupName, 36)}</small>}
    {kind === 'ad' && !product && !row.name.includes('بدون إعلان') && <small>لا يوجد منتج مرتبط</small>}
  </div>;
}

/** No extra campaign table: platform summary, ad groups, ad/product rows. */
function DetailTable({ rows, kind }: { rows: ReportDetail[]; kind: 'group' | 'ad' }) {
  const title = kind === 'group' ? 'المجموعة الإعلانية' : 'الإعلان / المنتج';
  return <details className="mr-detail mr-detail-collapsible" open={kind==='group'}>
    <summary><span>{title}</span><small>{rows.length} صف</small><span className="mr-detail-caret" aria-hidden="true">⌄</span></summary>
    <div className="mr-table-wrap" role="region" aria-label={title} tabIndex={0}>
      <table className="mr-table">
        <colgroup><col className="mr-name-col"/>{Array.from({ length: 7 }, (_, index) => <col key={index}/>)}</colgroup>
        <thead><tr><th scope="col">{title}</th><th scope="col">قيمة الصرف الفعلية</th><th scope="col">عدد العملاء</th><th scope="col">تكلفة الليد</th><th scope="col">التفاعل</th><th scope="col">عدد العملاء - غير مؤهل</th><th scope="col">عدد العملاء - مؤهل</th><th scope="col">عدد العملاء - تم البيع</th></tr></thead>
        <tbody>{rows.length ? rows.map(row => <tr key={row.key}>
          <td><NameCell row={row} kind={kind}/></td><td className="mr-money">{money(row.spend)}</td><td><CustomerCount value={row}/></td><td>{money(row.cpl)}</td><td>{number(row.interactions)}</td><td>{number(row.unqualified)}</td><td>{number(row.qualified)}</td><td className="mr-sold-number">{number(row.sold)}</td>
        </tr>) : <tr><td className="mr-no-data" colSpan={8}>لا توجد تفاصيل موثقة.</td></tr>}</tbody>
      </table>
    </div>
  </details>;
}

export function ReportContent({ base, metrics, loading }: { base: ReportBase; metrics: ReportMetricResult[]; loading: boolean }) {
  const report = buildUnifiedReport(base, metrics);
  const quality = report.total.quality;
  return <div className="mr-report">
    <section className="mr-total">
      <header className="mr-total-header"><div><small>تقرير الحملة</small><h2 dir="auto">{base.plan.name}</h2><small>فترة التمويل: {base.plan.from} — {base.plan.to}</small></div><div className="mr-quality"><span>نسبة جودة الحملة</span><strong>{quality === null ? '—' : `${number(quality, 1)}%`}</strong><small>{qualityLevel(quality)}</small></div></header>
      <div className="mr-total-body"><h3>الإجمالي</h3><Summary value={report.total}/><p className="mr-formula">نسبة جودة الحملة = تم البيع ÷ إجمالي عدد العملاء × 100 · جيد: 30% فأكثر · متوسط: 20% إلى أقل من 30% · ضعيف: 10% إلى أقل من 20%</p></div>
    </section>
    {report.sections.map(section => <section className="mr-platform" data-platform={section.platform} key={section.platform}>
      <header className="mr-platform-header"><h2>{reportPlatformLabels[section.platform] || section.platform.replace(/^crm:(?:code|name):/, '')}</h2><div className="mr-original-names">{section.campaigns.map(c => <span key={c.key} dir="auto" title={c.name}>{c.name}</span>)}</div></header>
      <div className="mr-platform-body"><h3>تقرير المنصة</h3><Summary value={section.summary}/><DetailTable rows={section.groups} kind="group"/><DetailTable rows={section.ads} kind="ad"/>
        {section.unlinked.length > 0 && <details className="mr-note"><summary>منتجات غير مرتبطة بإعلان ({section.unlinked.length})</summary><p>{section.unlinked.join('، ')}</p></details>}
      </div>
    </section>)}
    <details className="mr-note mr-coverage" open={!loading && report.missingMetrics > 0}>
      <summary>مصادر البيانات واكتمال التقرير{!loading && report.missingMetrics > 0 ? ` · ${report.missingMetrics} حملة ببيانات ناقصة` : ''}</summary>
      <p>الفترة المحسوبة تلقائيًا: {base.from} — {base.to}. أرقام العملاء وحالاتهم من قاعدة بيانات CRM: التتبع الجديد بالمعرفات والربط اليدوي للأسماء القديمة في الحملات المدمجة (من نوفمبر 2026، مع أولوية التتبع الموثق). متوسط تكلفة الليد = قيمة الصرف الفعلية ÷ إجمالي عدد العملاء المحسوبين. المؤهل يشمل كل الحالات باستثناء غير مؤهل وتم البيع (للتقرير فقط). علامة — تعني بيانات غير متاحة. التفاعل حسب مقياس كل منصة؛ في سناب شات هو Swipe Ups، وليس مجموع النقرات والمشاهدات.</p>
      {report.warnings.map(warning => <p key={warning}>{warning}</p>)}
    </details>
  </div>;
}

export function printMarketingReport(node: HTMLElement, title: string) {
  const popup = window.open('', '_blank');
  if (!popup) throw new Error('اسمح بفتح النوافذ المنبثقة لتصدير التقرير.');
  const doc = popup.document;
  doc.documentElement.lang = 'ar'; doc.documentElement.dir = 'rtl'; doc.title = title;
  const style = doc.createElement('style');
  style.textContent = '@page{size:A3 landscape;margin:10mm}body{font:12px Arial,sans-serif;color:#4a211c}h2,h3,h4,p{margin:6px 0}.mr-total,.mr-platform{margin-bottom:16px}.mr-total-header,.mr-platform-header{background:#f3e8dc;padding:10px;display:flex;justify-content:space-between;gap:12px}.mr-quality{display:grid;text-align:center}.mr-quality strong{font-size:22px}.mr-summary{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:4px}.mr-stat{border:1px solid #d9c8bc;padding:7px;break-inside:avoid}.mr-stat span,.mr-stat strong,.mr-stat small,.mr-name small,.mr-product{display:block}.mr-stat span,.mr-stat small{font-size:10px}.mr-stat strong{font-size:14px;margin-top:5px}.mr-sold-number,.mr-sold strong{color:#235d42}.mr-detail{margin-top:12px}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:10px}.mr-name-col{width:28%}th,td{padding:6px;border-bottom:1px solid #bfae9f;text-align:center;overflow-wrap:anywhere}th{background:#f3e8dc}th:first-child,td:first-child{text-align:right}thead{display:table-header-group}tr{break-inside:avoid}.mr-full-name summary{display:none}.mr-name-expanded p{font-size:9px}.mr-note{font-size:10px}.mr-original-names span{display:block}.mr-formula{font-size:10px;color:#775e53}';
  style.textContent += '.mr-detail>summary{font-weight:700;margin:8px 0}.mr-detail>summary small,.mr-detail-caret{display:none}.mr-platform-header, .mr-table th{background:var(--mr-platform-tint,#f3e8dc);color:var(--mr-platform-ink,#4a211c)}.mr-platform-header{border-top:3px solid var(--mr-platform-ink,#4a211c)}[data-platform=facebook]{--mr-platform-ink:#1455a3;--mr-platform-tint:#e9f1fc}[data-platform=instagram]{--mr-platform-ink:#a32967;--mr-platform-tint:#f9eaf2}[data-platform=meta]{--mr-platform-ink:#1a5599;--mr-platform-tint:#e7f0fa}[data-platform=tiktok]{--mr-platform-ink:#176d6d;--mr-platform-tint:#e4f4f3}[data-platform=snapchat]{--mr-platform-ink:#746000;--mr-platform-tint:#fff5cc}[data-platform=google],[data-platform=google_mixed]{--mr-platform-ink:#286444;--mr-platform-tint:#e8f4eb}[data-platform=youtube]{--mr-platform-ink:#a52626;--mr-platform-tint:#fce8e8}';
  doc.head.append(style);
  const copy = doc.importNode(node, true);
  copy.querySelectorAll('details').forEach(d => d.open = true);
  doc.body.append(copy); popup.focus(); popup.print();
}
