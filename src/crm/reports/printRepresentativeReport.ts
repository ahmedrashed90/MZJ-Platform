/** Print the exact rendered report (no filter or duplicate data). */
import reportCss from './representativeCampaignReport.css?inline';
export function printRepresentativeReport(node:HTMLElement,agent:string){
  const popup=window.open('','_blank');if(!popup)throw new Error('اسمح بفتح النوافذ المنبثقة لتصدير التقرير.');
  const doc=popup.document;doc.documentElement.lang='ar';doc.documentElement.dir='rtl';doc.title=`تقرير المندوب - ${agent}`;
  // Carry the application's existing font definitions into the print window.
  for(const style of document.querySelectorAll('style,link[rel="stylesheet"]')){
    const clone=style.cloneNode(true) as HTMLElement;
    if(style instanceof HTMLLinkElement)clone.setAttribute('href',style.href);
    doc.head.appendChild(clone);
  }
  const style=doc.createElement('style');style.textContent=reportCss+'\n@page{size:A4 landscape;margin:12mm}body{margin:0;background:white;color:#4a211c;font-family:Tajawal,Arial,sans-serif}.rc-report{padding:0;border:0;margin:0}.rc-result{margin:0}.rc-table-wrap{overflow:visible}.rc-table{min-width:0}.rc-totals{grid-template-columns:repeat(4,minmax(0,1fr))}.rc-result-header,.rc-totals,.rc-campaign-names{break-inside:avoid}.rc-table thead{display:table-header-group}.rc-table tr{break-inside:avoid}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}';doc.head.appendChild(style);
  const wrapper=doc.createElement('main');wrapper.className='rc-report';wrapper.appendChild(node.cloneNode(true));doc.body.appendChild(wrapper);
  void (async()=>{try{await doc.fonts.ready;}finally{popup.focus();popup.print();}})();
}
