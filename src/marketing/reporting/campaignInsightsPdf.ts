import { countText, moneyText, percentText, platformText, qualityLabel, type CampaignInsightReport } from './campaignInsightsTypes';
const esc = (v:unknown) => String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
export function printCampaignInsightsPdf(report:CampaignInsightReport, reportKind:'initial'|'final', personName='') {
  const win=window.open('','_blank');
  if (!win) throw new Error('المتصفح منع نافذة الطباعة؛ اسمح بالنوافذ المنبثقة ثم حاول مجددًا');
  const isFinal=reportKind==='final';
  const planRows=report.plans.map(p=>`<tr><td>${esc(p.planNo)}</td><td>${esc(p.name)}</td><td>${esc(p.from||'—')}</td><td>${esc(p.to||'—')}</td><td>${countText(p.productCount)}</td><td>${moneyText(p.plannedBudget)}</td></tr>`).join('');
  const stats=isFinal?[
    ['المصروف الفعلي',moneyText(report.spend)],['عدد المنتجات',countText(report.products.length)],
    ['إجمالي عملاء CRM الموثقين',countText(report.crm?.leads)],['متوسط تكلفة الليد',moneyText(report.costPerLead)],
    ['التفاعل',countText(report.interactions)],['غير مؤهل',countText(report.crm?.unqualified)],
    ['مؤهل',countText(report.crm?.qualified)],['تم البيع',countText(report.crm?.sold)],
    [personName?'جودة المندوب':'جودة الحملة',`${percentText(report.quality)} (${qualityLabel(report.quality)})`],
  ]:[['الميزانية المخططة',moneyText(report.plannedBudget)],['عدد المنتجات',countText(report.products.length)],['عدد الحملات',countText(report.plans.length)]];
  const cards=stats.map(([a,b])=>`<div class="stat"><small>${esc(a)}</small><strong>${esc(b)}</strong></div>`).join('');
  const productRows=report.products.map(p=>`<tr><td>${esc(report.plans.find(x=>x.id===p.planId)?.name||'')}</td><td>${esc(p.name)}</td><td>${esc(p.fundingOn||'غير مسجل')}</td><td>${moneyText(p.plannedBudget)}</td>${isFinal?`<td>${moneyText(p.spend)}</td><td>${countText(p.leads)}</td><td>${moneyText(p.costPerLead)}</td><td>${countText(p.interactions)}</td><td>${countText(p.unqualified)}</td><td>${countText(p.qualified)}</td><td>${countText(p.sold)}</td>`:''}</tr>`).join('');
  const platformRows=(report.byPlatform||[]).map(row=>`<tr><td>${esc(platformText(row.platform))}</td><td>${countText(row.leads)}</td><td>${countText(row.unqualified)}</td><td>${countText(row.qualified)}</td><td>${countText(row.sold)}</td></tr>`).join('');
  const warnings=report.warnings.map(w=>`<p class="note">${esc(w)}</p>`).join('');
  win.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/><title>MZJ - تقارير الحملات</title><style>
  @page{size:A4 landscape;margin:12mm}*{box-sizing:border-box}body{font-family:Tajawal,Arial,sans-serif;color:#4a211c;margin:0;background:#fff}
  header{border-bottom:3px solid #4a211c;padding-bottom:12px;display:flex;justify-content:space-between;align-items:center}h1{font-size:24px;margin:0}h2{font-size:16px;margin-top:18px}
  .sub{color:#68554d;font-size:12px}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:14px 0}.stat{background:#f3e8dc;border:1px solid #ddccbf;padding:10px;border-radius:7px;break-inside:avoid}
  .stat small{display:block;color:#6b5045}.stat strong{display:block;font-size:17px;margin-top:4px}table{width:100%;border-collapse:collapse;font-size:10px;direction:rtl}
  th,td{border:1px solid #d6c9be;padding:7px;text-align:right}th{background:#4a211c;color:white}tr:nth-child(even){background:#f8f3ee}thead{display:table-header-group}tr{break-inside:avoid}
  .note{padding:7px 10px;border-right:3px solid #947259;background:#f8f2eb;font-size:10px}.foot{margin-top:14px;font-size:10px;color:#6b5045}
  @media screen {body{padding:30px}}@media print {.no-print{display:none}}</style></head><body><header><div><h1>MZJ — ${isFinal?'التقرير النهائي للحملات':'التقرير الأولي للحملات'}</h1><div class="sub">${esc(report.from)} إلى ${esc(report.to)} ${personName?' · المندوب: '+esc(personName):''}</div></div><strong>MZJ CRM / MARKETING</strong></header>
  <div class="stats">${cards}</div><h2>الحملات المختارة</h2><table><thead><tr><th>الرقم</th><th>الحملة</th><th>من</th><th>إلى</th><th>المنتجات</th><th>الميزانية المخططة</th></tr></thead><tbody>${planRows}</tbody></table>
  ${isFinal?`<h2>نتائج CRM حسب المنصة (الربط الموثّق فقط)</h2><table><thead><tr><th>المنصة</th><th>العملاء</th><th>غير مؤهل</th><th>مؤهل</th><th>تم البيع</th></tr></thead><tbody>${platformRows||'<tr><td colspan="5">لا تتوفر مطابقة موثقة</td></tr>'}</tbody></table>`:''}
  <h2>تفاصيل المنتجات</h2><table><thead><tr><th>الحملة</th><th>المنتج</th><th>تاريخ التمويل</th><th>الميزانية</th>${isFinal?'<th>المصروف</th><th>العملاء</th><th>تكلفة الليد</th><th>التفاعل</th><th>غير مؤهل</th><th>مؤهل</th><th>تم البيع</th>':''}</tr></thead><tbody>${productRows}</tbody></table>
  ${warnings}<div class="foot">تم الاستخراج في ${esc(new Date(report.generatedAt).toLocaleString('ar-SA-u-ca-gregory-nu-latn'))} · الشرطة (—) تعني عدم توفر ربط موثّق وليست صفرًا.</div>
  <script>window.addEventListener('load',()=>{window.focus();window.print()});<\/script></body></html>`);
  win.document.close();
}
