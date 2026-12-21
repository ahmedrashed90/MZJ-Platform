/** Print the exact rendered report (no filter or duplicate data). */
import reportCss from './representativeCampaignReport.css?inline';

const printCss = `
@page{size:A4 landscape;margin:12mm}
html,body{margin:0;padding:0;background:white;color:#4a211c;font-family:Tajawal,Arial,sans-serif}
.rc-report{padding:0;border:0;margin:0;background:white;box-shadow:none;border-radius:0;font-family:Tajawal,Arial,sans-serif}
.rc-result{margin:0}
.rc-print-page + .rc-print-page{break-before:page;page-break-before:always}
.rc-print-context{display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid #e2d4c7;padding:0 0 10px;margin-bottom:12px;font-size:12px;color:#806d62}
.rc-print-context strong{font-size:15px;color:#4a211c;overflow-wrap:anywhere}
.rc-campaign-detail{margin:0;overflow:visible;break-inside:auto}
.rc-campaign-detail-header{break-after:avoid;page-break-after:avoid}
.rc-campaign-detail .rc-table-wrap,.rc-table-wrap{overflow:visible;max-height:none}
.rc-table{min-width:0;width:100%}
.rc-result-header{padding:12px 18px}
.rc-customer-summaries{grid-template-columns:minmax(0,1fr);gap:8px;margin-top:12px;break-inside:avoid;page-break-inside:avoid}
.rc-customer-summary{break-inside:avoid;page-break-inside:avoid}
.rc-result .rc-customer-summary h4{padding:5px 12px}
.rc-customer-summary dl{grid-template-columns:repeat(4,minmax(0,1fr))}
.rc-customer-summary dl>div:nth-child(n){padding:6px 12px;border-bottom:0;border-inline-end:1px solid var(--rc-line)}
.rc-customer-summary dl>div:last-child{border-inline-end:0}
.rc-print-summary .rc-note{margin-top:8px;line-height:1.5}
.rc-result-scores{display:flex;flex-direction:row;width:auto}
.rc-result-scores .rc-quality{width:auto;min-width:0;border-top:0;border-right:1px solid #815b50;padding-top:0}
.rc-hero,.rc-result-header,.rc-customer-summaries,.rc-print-context{break-inside:avoid;page-break-inside:avoid}
.rc-hero .rc-customer-summary h4{padding:6px 18px 0}.rc-hero .rc-customer-summary dl>div:nth-child(n){padding:6px 18px;border-inline-end:1px solid rgba(201,162,75,.35)}
.rc-table thead{display:table-header-group}
.rc-table tfoot{display:table-row-group}
.rc-table tr{break-inside:avoid;page-break-inside:avoid}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
`;

export function printRepresentativeReport(node:HTMLElement,agent:string){
  const popup=window.open('','_blank');
  if(!popup)throw new Error('اسمح بفتح النوافذ المنبثقة لتصدير التقرير.');
  const doc=popup.document;
  doc.documentElement.lang='ar';doc.documentElement.dir='rtl';doc.title=`تقرير المندوب - ${agent}`;
  // Carry the application's existing font definitions into the print window.
  for(const style of document.querySelectorAll('style,link[rel="stylesheet"]')){
    const clone=style.cloneNode(true) as HTMLElement;
    if(style instanceof HTMLLinkElement)clone.setAttribute('href',style.href);
    doc.head.appendChild(clone);
  }
  const style=doc.createElement('style');style.textContent=reportCss+'\n'+printCss;doc.head.appendChild(style);
  const wrapper=doc.createElement('main');wrapper.className='rc-report';
  const report=doc.importNode(node,true);report.classList.add('rc-result');
  const summary=doc.createElement('section');summary.className='rc-print-page rc-print-summary';
  const pages:HTMLElement[]=[];
  const dateRange=report.querySelector('.rc-result-header p')?.textContent||'';
  // Keep the summary on its own page.
  // Every campaign begins a new page, without clipping a long table.
  for(const child of Array.from(report.children)){
    if(child.classList.contains('rc-campaign-detail')){
      const page=doc.createElement('section');page.className='rc-print-page';
      const context=doc.createElement('header');context.className='rc-print-context';
      const name=doc.createElement('strong');name.textContent=`تقرير المندوب - ${agent}`;
      const period=doc.createElement('span');period.dir='ltr';period.textContent=dateRange;
      context.append(name,period);page.append(context,child);pages.push(page);
    }else if(child.tagName==='H4'&&child.textContent?.trim()==='تفاصيل الحملات'){
      child.remove();
    }else{
      summary.append(child);
    }
  }
  report.append(summary,...pages);wrapper.append(report);doc.body.append(wrapper);
  void (async()=>{try{await doc.fonts.ready;}finally{popup.focus();popup.print();}})();
}
