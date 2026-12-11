/** Provider identities only. No reporting metrics or customer data. */
export type CatalogCampaign = { accountId:string; id:string; name:string; objective:string };
export type CatalogGroup = { campaignId:string; groupId:string; groupName:string };
export type CatalogAd = CatalogGroup & { adId:string; name:string; creativeId?:string; destinationUrl?:string };
export type CatalogItem = {campaign:CatalogCampaign; groups:CatalogGroup[]; ads:CatalogAd[]};
export const catalogId=(value:unknown)=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,180}$/.test(value)&&!/^\d+e\d+$/i.test(value)?value:'';
export type AccountCatalog = {items:CatalogItem[]; incomplete:boolean};
export function catalogHierarchy(campaigns:CatalogCampaign[], groups:CatalogGroup[], ads:CatalogAd[]):AccountCatalog {
  const byCampaign=new Map<string,CatalogItem>();
  const groupParents=new Map<string,Set<string>>(), adParents=new Map<string,Set<string>>();
  let incomplete=false;
  for(const c of campaigns) if(catalogId(c.id)&&catalogId(c.accountId)) byCampaign.set(c.id,{campaign:c,groups:[],ads:[]});
  const addParent=(map:Map<string,Set<string>>,id:string,parent:string)=>{if(!id||!parent)return;let set=map.get(id);if(!set){set=new Set();map.set(id,set);}set.add(parent);};
  for(const g of [...groups,...ads])addParent(groupParents,g.groupId,g.campaignId);
  for(const a of ads)addParent(adParents,a.adId,JSON.stringify([a.campaignId,a.groupId]));
  const groupIndex=new Map<string,CatalogGroup>();
  for(const g of [...groups,...ads]){
    if(!catalogId(g.groupId)||!byCampaign.has(g.campaignId)||groupParents.get(g.groupId)?.size!==1){incomplete=true;continue;}
    const previous=groupIndex.get(g.groupId);
    if(!previous||(!previous.groupName&&g.groupName))groupIndex.set(g.groupId,{campaignId:g.campaignId,groupId:g.groupId,groupName:g.groupName});
  }
  for(const g of groupIndex.values())byCampaign.get(g.campaignId)!.groups.push(g);
  const adIndex=new Map<string,CatalogAd>();
  for(const a of ads){const g=groupIndex.get(a.groupId);
    if(!catalogId(a.adId)||!g||g.campaignId!==a.campaignId||adParents.get(a.adId)?.size!==1){incomplete=true;continue;}
    if(!adIndex.has(a.adId))adIndex.set(a.adId,{...a,groupName:g.groupName||a.groupName});
  }
  for(const a of adIndex.values())byCampaign.get(a.campaignId)!.ads.push(a);
  return {items:[...byCampaign.values()],incomplete};
}

/** Rotate deterministic starting position each half-hour so large accounts do not starve later accounts. */
export function rotateCatalogWork<T>(items:T[],id:(item:T)=>string,now=Date.now()):T[]{
  const ordered=[...items].sort((a,b)=>id(a).localeCompare(id(b)));if(!ordered.length)return ordered;
  const start=Math.floor(now/1_800_000)%ordered.length;return [...ordered.slice(start),...ordered.slice(0,start)];
}
