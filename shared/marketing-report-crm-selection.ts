import { legacyAliasKey, type LegacyCrmLink, type LegacyCrmOption } from './marketing-report-crm-links.js';

/** Bulk selection is a UI operation over exact, existing CRM tuples, not a wildcard alias. */
export type CrmLinkMode = 'campaign' | 'car' | 'exact';
export const crmLinkId = (l: Pick<LegacyCrmLink, 'sourceKey'|'campaignName'|'carName'>) => legacyAliasKey(l.sourceKey,l.campaignName,l.carName);
export const crmPairId = (l: Pick<LegacyCrmLink,'sourceKey'|'campaignName'>) => JSON.stringify([l.sourceKey,l.campaignName]);
export const crmFieldName = (value: string, empty: string) => value.trim() || empty;
export type CrmChoiceGroup = { id:string; label:string; detail:string; options:LegacyCrmOption[]; available:LegacyCrmOption[]; saved:number; occupied:number; customers:number; canReview:boolean };
export function crmChoiceGroups(options:LegacyCrmOption[],links:LegacyCrmLink[],source:string,mode:CrmLinkMode):CrmChoiceGroup[] {
  const selected=new Set(links.map(crmLinkId));
  const pending=new Set(links.filter(l=>l.carName===null).map(crmPairId));
  const groups=new Map<string,CrmChoiceGroup>();
  for(const o of options){
    if(o.sourceKey!==source)continue;
    const campaign=crmFieldName(o.campaignName,'بدون اسم حملة'),car=crmFieldName(o.carName,'بدون اسم سيارة');
    const id=mode==='campaign'?JSON.stringify([mode,o.campaignName]):mode==='car'?JSON.stringify([mode,o.carName]):crmLinkId(o);
    let g=groups.get(id);
    if(!g){g={id,label:mode==='car'?car:campaign,detail:mode==='exact'?car:'',options:[],available:[],saved:0,occupied:0,customers:0,canReview:false};groups.set(id,g);}
    g.options.push(o);
    if(o.occupied){g.occupied++;continue;}
    if(pending.has(crmPairId(o)))g.canReview=true;
    if(selected.has(crmLinkId(o))){g.saved++;continue;}
    g.available.push(o);g.customers+=o.customers;
  }
  return [...groups.values()].sort((a,b)=>a.label.localeCompare(b.label,'ar')||a.detail.localeCompare(b.detail,'ar'));
}
export function crmSelectionPreview(groups:CrmChoiceGroup[],chosen:ReadonlySet<string>,links:LegacyCrmLink[]){
  const additions=new Map<string,LegacyCrmOption>();
  const pairs=new Set<string>();
  const selected=new Set(links.map(crmLinkId));
  for(const g of groups){if(!chosen.has(g.id))continue;
    for(const o of g.available)additions.set(crmLinkId(o),o);
    for(const o of g.options)if(!o.occupied&&(selected.has(crmLinkId(o))||additions.has(crmLinkId(o))))pairs.add(crmPairId(o));
  }
  const pending=links.filter(l=>l.carName===null&&pairs.has(crmPairId(l)));
  const options=[...additions.values()];
  return {options,pending,customers:options.reduce((n,o)=>n+o.customers,0),totalCustomers:options.reduce((n,o)=>n+o.totalCustomers,0)};
}
export function applyCrmSelection(links:LegacyCrmLink[],preview:ReturnType<typeof crmSelectionPreview>,confirmPending:boolean):LegacyCrmLink[]{
  const resolved=new Set(confirmPending?preview.pending.map(crmLinkId):[]);
  const result=links.filter(l=>!resolved.has(crmLinkId(l)));
  const existing=new Set(result.map(crmLinkId));
  for(const o of preview.options){const id=crmLinkId(o);if(o.occupied||existing.has(id))continue;existing.add(id);result.push({campaignKey:'',sourceKey:o.sourceKey,campaignName:o.campaignName,carName:o.carName});}
  return result;
}
export type CrmSavedGroup={id:string;sourceKey:string;sourceName:string;carName:string;links:LegacyCrmLink[];customers:number;unavailable:number};
export function crmSavedGroups(links:LegacyCrmLink[],options:LegacyCrmOption[]):CrmSavedGroup[]{
  const byId=new Map(options.map(o=>[crmLinkId(o),o]));
  const names=new Map(options.map(o=>[o.sourceKey,o.sourceName||o.sourceKey]));
  const groups=new Map<string,CrmSavedGroup>();
  for(const l of links){if(l.carName===null)continue;
    const id=JSON.stringify([l.sourceKey,l.carName]);let g=groups.get(id);
    if(!g){g={id,sourceKey:l.sourceKey,sourceName:names.get(l.sourceKey)||l.sourceKey,carName:l.carName,links:[],customers:0,unavailable:0};groups.set(id,g);}
    g.links.push(l);const o=byId.get(crmLinkId(l));if(o)g.customers+=o.customers;else g.unavailable++;
  }
  return [...groups.values()].sort((a,b)=>a.sourceName.localeCompare(b.sourceName,'ar')||a.carName.localeCompare(b.carName,'ar'));
}
