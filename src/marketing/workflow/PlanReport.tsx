import { Fragment, useState } from 'react';
import { Modal } from '../../components/Modal';
import { Empty, WorkAlert } from './components';
import { showDate, useWorkQuery } from './api';
import { PublicationTiming, planStatusName } from './PlanDetail';
import { PlanExecutorDates } from './PlanExecutorDates';
import { PlanStatusBadges, planDisplayState } from './PlanStatus';
import { parseReviewNote } from '../../../shared/marketing-review-note-format';
import { CampaignOverview, agendaPublicationSummary, agendaReportLinesByPlatform, campaignLinesByPlatform } from './campaignOverview';
import { agendaPublicationRange, exportCampaignSummaryPdf, exportPlanSummaryPdf, inclusivePlanDays, planApprovalLabel } from './campaignPdfExport';
import type { WorkPlanLine, WorkProduct } from '../../../shared/marketing-workflow';
import { ProductReference } from './ProductReference';
import { PublishMediaPreview } from './PublishMediaPreview';
import { AgendaIdeaDateEditor } from './AgendaIdeaDateEditor';
import { PlanProductsSection, planProductReadiness, type PlanProductsData } from './StrategyProductsTable';
import type { CampaignPlatformGoals } from '../../../shared/marketing-campaign-goals';
import { publishTypeFullLabel } from '../../../shared/marketing-publish-kinds';


type ReportPlan = {
  id: string; plan_no: string; name: string; kind: 'agenda' | 'campaign';
  created_at: string; creator_name?: string; review_status: string; status: string; review_note?: string;
  readiness: number; canRescheduleIdeas?: boolean; platform_goals?: CampaignPlatformGoals[] | null; funding_from?: string | null; funding_to?: string | null; agenda_from?: string | null; agenda_to?: string | null;
};
type ReportHistory = {
  action: string; note: string; actor_name: string; created_at: string; category_name: string;
};
type ReportData = { plan: ReportPlan; lines: WorkPlanLine[]; history: ReportHistory[]; platforms?: Array<{ name: string; code?: string }> };

/** Publication report for an approved agenda or campaign. The plan report is
 * read-only except for the separately permission-gated agenda idea-date editor. */
function ReportProductPreview({line,onClose}:{line:WorkPlanLine;onClose:()=>void}){
  const query=useWorkQuery<{product:WorkProduct}>('product',{id:line.product_id});
  return <Modal open title="معاينة المنتج" onClose={onClose} level={2} className="mkw-report-product-preview">
    <div className="mkw" dir="rtl">
      <div className="mkw-report-product-ids"><span>رقم التاسك <b dir="ltr">{line.task_no||'—'}</b></span><span>رقم المطلوب <b dir="ltr">{line.requirement_number||'—'}</b></span></div>
      <WorkAlert>{query.error}</WorkAlert>
      {query.data?<PublishMediaPreview product={query.data.product} formatId={line.post_type_id} postTypeName={line.post_type_name}/>:query.loading?<Empty>جاري تحميل المنتج...</Empty>:!query.error?<Empty>لا توجد معاينة متاحة</Empty>:null}
    </div>
  </Modal>;
}

export function PlanReport({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged?: () => void }) {
  const query = useWorkQuery<ReportData>('plan', { id });
  // «بيانات المنتجات» for every agenda/campaign, strategy or marketing.
  const products = useWorkQuery<PlanProductsData>('plan_products', { planId: id });
  const [pdfError, setPdfError] = useState('');
  const [previewLine,setPreviewLine]=useState<WorkPlanLine|null>(null);
  const plan = query.data?.plan;
  const lines = query.data?.lines || [];
  const displayLines = plan?.kind === 'campaign' ? campaignLinesByPlatform(lines) : agendaReportLinesByPlatform(lines);
  const published = lines.filter(line => line.published_ready).length;
  const isCampaign = plan?.kind === 'campaign';
  const approval = ['publishing', 'published'].includes(plan?.review_status || '')
    ? query.data?.history.find(entry => entry.action === 'approved') : null;
  const agendaSummary = plan && !isCampaign ? agendaPublicationSummary(lines, query.data?.platforms || []) : null;
  const agendaRange = agendaSummary ? agendaPublicationRange(lines, plan?.agenda_from, plan?.agenda_to) : null;
  const agendaDuration = agendaRange ? inclusivePlanDays(agendaRange.from, agendaRange.to) : null;
  // Match the printable campaign summary, including its legacy start-date fallback.
  const campaignStart = plan?.funding_from || lines.map(line => String(line.scheduled_on || '').slice(0, 10)).filter(Boolean).sort()[0] || null;
  const campaignDuration = isCampaign ? inclusivePlanDays(campaignStart, plan?.funding_to) : undefined;
  const publishState = plan ? planStatusName(planDisplayState(plan.review_status, published, lines.length)) : ''; 

  return <Modal open title={`التقرير${plan ? ` — ${plan.name}` : ''}`} onClose={onClose} className="mkw-fullscreen mkw-plan-report-modal">
    <div className="mkw mkw-plan-report">
      <WorkAlert>{query.error || pdfError}</WorkAlert>
      {!plan ? <Empty>{query.loading ? 'جاري تحميل التقرير...' : query.error || 'لا توجد بيانات'}</Empty> : <>
        <div className="mkw-section-title mkw-plan-report-heading">
          <div><span className="mkw-code">{plan.plan_no}</span><strong>{isCampaign ? 'حملة' : 'أجندة'} · {plan.name}</strong></div>
          <div className="mkw-plan-report-badges">
            <button type="button" className="secondary mkw-campaign-export-pdf" title="اختر حفظ كـ PDF من نافذة الطباعة" disabled={products.loading && !products.data} onClick={() => {
              try {
                setPdfError('');
                const options = { planName: plan.name, planNo: plan.plan_no, creatorName: plan.creator_name,
                  createdAt: plan.created_at, fundingFrom: plan.funding_from, fundingTo: plan.funding_to,
                  lines, platformGoals:plan.platform_goals, publishState, approvedByName: approval?.actor_name, approvedAt: approval?.created_at,
                  readinessByProduct: planProductReadiness(products.data?.rows) };
                if (isCampaign) exportCampaignSummaryPdf(options);
                else exportPlanSummaryPdf({ ...options, kind: 'agenda', agendaFrom: plan.agenda_from,
                  agendaTo: plan.agenda_to, platforms: query.data?.platforms || [] });
              } catch (error) { setPdfError(error instanceof Error ? error.message : 'تعذر تجهيز ملف PDF'); }
            }}>{isCampaign ? 'تصدير PDF — ملخص الحملة' : 'تصدير PDF — ملخص الأجندة'}</button>
            <span className="mkw-plan-report-readonly">تفاصيل المنشورات للعرض فقط</span><PlanStatusBadges kind={plan.kind} reviewStatus={plan.review_status} publishedCount={published} totalCount={lines.length}/></div>
        </div>
        {!isCampaign && ['publishing', 'published'].includes(plan.review_status) && (
          plan.canRescheduleIdeas
            ? <AgendaIdeaDateEditor planId={id} onChanged={() => {
                void query.reload();
                void products.reload();
                onChanged?.();
              }}/>
            : <button type="button" className="secondary" disabled
                title="تعديل المواعيد متاح لمنشئ الأجندة أو المراجع المصرح له بصلاحية تعديل الأجندة">
                تعديل مواعيد نشر أفكار الأجندة — لا توجد صلاحية
              </button>
        )}
        <div className="mkw-summary mkw-plan-report-summary">
          <div><small>منشئ {isCampaign ? 'الحملة' : 'الأجندة'}</small><strong>{plan.creator_name?.trim() || '—'}</strong></div>
          <div><small>تاريخ إنشاء الأجندة أو الحملة</small><strong>{showDate(plan.created_at)}</strong></div>
          <div><small>عدد المنشورات</small><strong>{lines.length}</strong></div>
          <div><small>حالة النشر</small><strong>{planStatusName(planDisplayState(plan.review_status, published, lines.length))}</strong></div>
          <div><small>المنشورات المنشورة</small><strong>{published} من {lines.length}</strong></div>
          <div><small>الاعتماد — المستخدم والتاريخ والساعة</small><strong>{planApprovalLabel(approval?.actor_name, approval?.created_at)}</strong></div>
        </div>
        {isCampaign && <CampaignOverview lines={lines} fundingFrom={plan.funding_from} fundingTo={plan.funding_to} platformGoals={plan.platform_goals} durationDays={campaignDuration}/>}
        {!isCampaign && <section className="mkw-agenda-window-overview mkw-summary" aria-label="فترة نشر الأجندة">
          <div><small>تاريخ نشر الأجندة من</small><strong>{showDate(agendaRange?.from)}</strong></div>
          <div><small>تاريخ نشر الأجندة إلى</small><strong>{showDate(agendaRange?.to)}</strong></div>
          <div><small>المدة</small><strong>{agendaDuration == null ? 'غير محددة' : `${agendaDuration} يوم`}</strong></div>
        </section>}
        {agendaSummary && <section className="mkw-campaign-overview mkw-agenda-report-overview" aria-label="ملخص الأجندة">
          <div className="mkw-campaign-overview-section">
            <h3>المنصات وعدد المنشورات</h3>
            <div className="mkw-table-wrap mkw-agenda-platform-table"><table>
              <thead><tr><th scope="col">المنصة</th><th scope="col">عدد المنشورات</th></tr></thead>
              <tbody>{agendaSummary.platforms.length
                ? agendaSummary.platforms.map(platform => <tr key={platform.name}><td>{platform.name}</td><td>{platform.count}</td></tr>)
                : <tr><td colSpan={2}>لا توجد منصات</td></tr>}
              </tbody>
            </table></div>
          </div>
          <div className="mkw-campaign-unique-grid">
            <div><h3>المطلوبات المختلفة ({agendaSummary.requirements.length})</h3>
              <div className="mkw-campaign-unique-list">{agendaSummary.requirements.length
                ? agendaSummary.requirements.map(requirement => <div key={requirement}>{requirement}</div>)
                : <div>لا توجد بيانات</div>}</div>
            </div>
            <div><h3>الأفكار المختلفة ({agendaSummary.ideas.length})</h3>
              <div className="mkw-campaign-unique-list">{agendaSummary.ideas.length
                ? agendaSummary.ideas.map(idea => <div key={idea}>{idea}</div>)
                : <div>لا توجد بيانات</div>}</div>
            </div>
          </div>
        </section>}
        <div className="mkw-plan-progress"><span>جاهزية النشر: {plan.readiness}% · {published} من {lines.length} روابط نشر</span><progress max={100} value={plan.readiness}/></div>
        {plan.review_status === 'revision' && !!plan.review_note && <section className="mkw-plan-review-note"><strong>مطلوب تعديل</strong><p>{plan.review_note}</p></section>}
        {!!query.data?.history.length && <details className="mkw-plan-history"><summary>سجل المراجعات والملاحظات السابقة ({query.data.history.length})</summary>
          {query.data.history.map((entry, index) => <article key={index}>
            <strong>{planStatusName(entry.action === 'approved' ? 'publishing' : entry.action === 'revision' ? 'revision' : 'submitted')} — {entry.actor_name}</strong>
            <small>{showDate(entry.created_at, true)}</small>
            {entry.category_name && <small>نوع الملاحظة: {entry.category_name}</small>}
            {entry.note && <div className="mkw-review-document">{parseReviewNote(entry.note).map((block, i) => <p key={i}>{block.text}</p>)}</div>}
          </article>)}
        </details>}
        <PlanExecutorDates planId={id} defaultOpen={plan.review_status === 'revision'} onChanged={onChanged}/>
        <PlanProductsSection data={products.data} loading={products.loading} error={products.error}/>
        <section className="mkw-plan-report-list" aria-label="تفاصيل المنشورات">
          <h3>تفاصيل النشر حسب المنصة ونوع المنشور ({lines.length})</h3>
          <div className="mkw-table-wrap mkw-plan-report-table"><table>
            <thead><tr>
              <th scope="col">تاريخ النشر المخطط</th>
              <th scope="col">المنتج</th>
              <th scope="col">الفكرة (فكرة المطلوب)</th>
              <th scope="col">المنصة</th>
              <th scope="col">نوع النشر</th>
              <th scope="col">الميزانية (ر.س)</th>
              <th scope="col">الكابشن</th>
              <th scope="col">الهاشتاج</th>
              <th scope="col">الالتزام بالموعد</th>
              <th scope="col">الحالة</th>
              <th scope="col">رابط المنشور</th>
            </tr></thead>
            <tbody>{displayLines.map((line, index) => <Fragment key={line.id}>{(index === 0 || displayLines[index - 1]?.platform_name !== line.platform_name) &&
              <tr className="mkw-platform-row-heading" key={`platform-${index}`}><th scope="rowgroup" colSpan={11}>{line.platform_name || 'منصة غير محددة'}</th></tr>}
              <tr key={line.id}>
              <td>{showDate(line.scheduled_on)}{line.strategy_funding_on && <small className="mkw-muted" style={{ display: 'block' }}>تاريخ التمويل: {showDate(line.strategy_funding_on)}</small>}</td>
              <td className="mkw-plan-report-product">{isCampaign&&['publishing','published'].includes(plan.review_status)?<button type="button" className="mkw-report-product-link" onClick={()=>setPreviewLine(line)}>{line.idea_name||'—'}</button>:<ProductReference title={line.idea_name} details={line}/>}</td>
              <td className="mkw-plan-idea-cell">{line.product_idea || '—'}</td>
              <td>{line.platform_name || '—'}</td>
              <td>{(line.post_type_name ? publishTypeFullLabel(line.post_type_name, line.media_kind) : '—')}</td>
              <td className="mkw-budget-value">{isCampaign || Number(line.budget_amount || 0) !== 0
                ? Number(line.budget_amount || 0).toLocaleString('ar-SA-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                : <span className="mkw-muted">—</span>}</td>
              <td><div className="mkw-plan-report-copy" title={line.caption || 'لم يتم تجهيز الكابشن'}>{line.caption || 'لم يتم تجهيز الكابشن'}</div></td>
              <td><div className="mkw-plan-report-copy" title={line.hashtags || 'لم يتم تجهيز الهاشتاج'}>{line.hashtags || 'لم يتم تجهيز الهاشتاج'}</div></td>
              <td><PublicationTiming line={line}/></td>
              <td>{line.published_ready ? 'تم النشر' : planStatusName(plan.status)}</td>
              <td>{line.effective_post_url
                ? <a className="mkw-plan-report-link" href={line.effective_post_url} target="_blank" rel="noopener noreferrer">فتح المنشور</a>
                : <span className="mkw-muted">لم يُنشر بعد</span>}</td>
            </tr></Fragment>)}</tbody>
          </table></div>
        </section>
      </>}
      {previewLine&&<ReportProductPreview line={previewLine} onClose={()=>setPreviewLine(null)}/>}
    </div>
  </Modal>;
}
