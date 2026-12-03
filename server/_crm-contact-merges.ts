/** Reversible logical contact consolidation: no lead, request or activity row is deleted/re-written. */
import { getSql } from './_db.js';
import { normalizePhone } from './_crm-utils.js';
let ready = false;
export async function ensureCrmContactMergeSchema() {
  if (ready) return;
  const sql=getSql();
  await sql`create table if not exists crm.contact_merge_links (
    merged_contact_id uuid primary key references crm.contacts(id) on delete restrict,
    canonical_contact_id uuid not null references crm.contacts(id) on delete restrict,
    actor_id uuid not null references core.users(id),
    note text not null default '', merged_at timestamptz not null default now(),
    check(merged_contact_id<>canonical_contact_id)
  )`;
  await sql`create index if not exists crm_contact_merge_links_canonical on crm.contact_merge_links(canonical_contact_id)`;
  await sql`create table if not exists crm.contact_phone_aliases (
    phone_normalized text primary key,
    contact_id uuid not null references crm.contacts(id) on delete restrict,
    created_at timestamptz not null default now()
  )`;
  await sql`create index if not exists crm_contact_phone_alias_contact on crm.contact_phone_aliases(contact_id)`;
  ready = true;
}
export function validCrmMergePhone(phone: unknown) {
  const normalized=normalizePhone(phone);
  return /^9665\d{8}$/.test(normalized)?normalized:'';
}
export async function findCrmContactByPhone(phone: string) {
  const sql=getSql();
  const [row]=await sql<any[]>`
    select c.id::text,c.display_name,c.primary_phone,c.primary_phone_normalized,c.created_at,c.updated_at,
      (select count(*)::int from crm.leads l where l.contact_id=c.id and l.is_deleted=false) as leads_count,
      (select count(*)::int from crm.conversations v where v.contact_id=c.id) as conversations_count,
      (select coalesce(json_agg(json_build_object('status',r.status_label,'state',r.request_state,'date',r.opened_at) order by r.opened_at desc),'[]'::json)
        from crm.service_requests r where r.contact_id=c.id) as requests,
      (select coalesce(json_agg(json_build_object('note',l.notes,'status',l.status_label,'phone',l.phone,'source',l.source_code,'date',l.updated_at) order by l.updated_at desc),'[]'::json)
        from crm.leads l where l.contact_id=c.id) as leads
    from crm.contacts c
    left join crm.contact_phone_aliases a on a.contact_id=c.id and a.phone_normalized=${phone}
    where c.primary_phone_normalized=${phone} or a.phone_normalized=${phone}
    order by (a.phone_normalized is not null) desc limit 1`;
  return row || null;
}
export async function findCrmContactById(id: string) {
  const sql=getSql();
  const [row]=await sql<any[]>`
    select c.id::text,c.display_name,c.primary_phone,c.primary_phone_normalized,c.created_at,c.updated_at,
      (select count(*)::int from crm.leads l where l.contact_id=c.id and l.is_deleted=false) as leads_count,
      (select count(*)::int from crm.conversations v where v.contact_id=c.id) as conversations_count,
      (select coalesce(json_agg(json_build_object('status',r.status_label,'state',r.request_state,'date',r.opened_at) order by r.opened_at desc),'[]'::json)
        from crm.service_requests r where r.contact_id=c.id) as requests,
      (select coalesce(json_agg(json_build_object('note',l.notes,'status',l.status_label,'phone',l.phone,'source',l.source_code,'date',l.updated_at) order by l.updated_at desc),'[]'::json)
        from crm.leads l where l.contact_id=c.id) as leads
    from crm.contacts c where c.id=${id}::uuid limit 1`;
  return row || null;
}
export async function previewCrmContactMerge(oldPhone: unknown,newPhone: unknown) {
  await ensureCrmContactMergeSchema();
  const old=validCrmMergePhone(oldPhone),updated=validCrmMergePhone(newPhone);
  if(!old||!updated||old===updated)throw new Error('أدخل رقمَي جوال سعوديين مختلفين وصحيحين');
  const [oldContact,newContact]=await Promise.all([findCrmContactByPhone(old),findCrmContactByPhone(updated)]);
  if(!oldContact||!newContact)throw new Error('يجب أن يكون الرقمان مسجلين في جهات اتصال CRM أولًا');
  const sql=getSql();
  if(oldContact.id===newContact.id){
    // Pair already merged earlier: allow re-applying the status migration + movement log only.
    const [od]=await sql<any[]>`select id::text from crm.contacts where primary_phone_normalized=${old} limit 1`;
    const [nd]=await sql<any[]>`select id::text from crm.contacts where primary_phone_normalized=${updated} limit 1`;
    const [link]=od&&nd?await sql<any[]>`select canonical_contact_id::text from crm.contact_merge_links
      where (merged_contact_id=${od.id}::uuid and canonical_contact_id=${nd.id}::uuid)
         or (merged_contact_id=${nd.id}::uuid and canonical_contact_id=${od.id}::uuid)`:[];
    if(!link)throw new Error('هذان الرقمان مرتبطان بالفعل بسجل واحد');
    const [oldDirect,newDirect]=await Promise.all([findCrmContactById(od.id),findCrmContactById(nd.id)]);
    return {oldPhone:old,newPhone:updated,oldContact:oldDirect,newContact:newDirect,reapply:true,canonicalId:link.canonical_contact_id as string};
  }
  const existing=await sql<any[]>`select merged_contact_id::text,canonical_contact_id::text from crm.contact_merge_links
    where merged_contact_id in (${oldContact.id}::uuid,${newContact.id}::uuid)
      or canonical_contact_id in (${oldContact.id}::uuid,${newContact.id}::uuid)`;
  if(existing.length)throw new Error('أحد السجلين مرتبط بعملية دمج سابقة؛ راجع ملفه الموحد قبل دمج جديد');
  return {oldPhone:old,newPhone:updated,oldContact,newContact};
}
/** The old number's customer status travels to the surviving record, and the
 *  phone/status change is written to the contact movement log (from ← to). */
async function applyMergeStatusMigration(tx:any,p:{oldContactId:string;canonicalId:string;mergedPhone:string;primary:string;oldPhone:string;newPhone:string;actorId:string;skipIfLogged?:boolean}) {
  const latestLead=(contactId:string)=>tx`select id::text,status_label,status_code,follow_up_at,current_request_id::text
    from crm.leads where contact_id=${contactId}::uuid and is_deleted=false order by coalesce(updated_at,created_at) desc limit 1`;
  const [oldLead]=await latestLead(p.oldContactId);
  const [canonLead]=await latestLead(p.canonicalId);
  const targetLead=canonLead||oldLead;
  let statusFrom='',statusTo='',finalLeadId='';
  if(canonLead&&oldLead&&p.canonicalId!==p.oldContactId){
    const from=String(canonLead.status_label||'').trim(),to=String(oldLead.status_label||'').trim();
    if(to&&from!==to){
      await tx`update crm.leads set status_label=${to},status_code=${oldLead.status_code||null},follow_up_at=${oldLead.follow_up_at||null}::timestamptz,updated_at=now()
        where id=${canonLead.id}::uuid`;
      if(canonLead.current_request_id)await tx`update crm.service_requests set status_label=${to},updated_at=now()
        where id=${canonLead.current_request_id}::uuid and request_state='open'`;
      statusFrom=from;statusTo=to;finalLeadId=canonLead.id;
    }
  }
  if(targetLead){
    let logged=false;
    if(p.skipIfLogged&&!statusTo){
      const prior=await tx`select 1 from crm.lead_events where lead_id=${targetLead.id}::uuid and event_type='field_change'
        and details->>'mergeOldPhone'=${p.oldPhone} and details->>'mergeNewPhone'=${p.newPhone} limit 1`;
      logged=prior.length>0;
    }
    if(!logged){
      const [actor]=await tx`select full_name from core.users where id=${p.actorId}::uuid`;
      const changes=[{label:'رقم الجوال',oldValue:p.mergedPhone,newValue:p.primary}];
      if(statusTo)changes.push({label:'الحالة',oldValue:statusFrom,newValue:statusTo});
      await tx`insert into crm.lead_events(lead_id,event_type,old_status,new_status,actor_id,actor_name,note,details)
        values(${targetLead.id}::uuid,'field_change',${statusTo?statusFrom:null},${statusTo||null},${p.actorId}::uuid,${actor?.full_name||null},
          ${'دمج السجلات: تغيّر رقم الجوال'+(statusTo?' والحالة':'')},
          ${tx.json({changes,mergeOldPhone:p.oldPhone,mergeNewPhone:p.newPhone,primaryPhone:p.primary} as any)})`;
    }
  }
  return {statusFrom,statusTo,finalLeadId};
}
async function closeIfFinal(finalLeadId:string,statusTo:string){
  if(!finalLeadId||!statusTo)return;
  try{const {closeCurrentServiceRequest}=await import('./_crm-lifecycle.js');await closeCurrentServiceRequest({leadId:finalLeadId,statusLabel:statusTo,reason:'دمج السجلات'});}catch{/* status not final or already closed */}
}
export async function mergeCrmContacts(oldPhone:unknown,newPhone:unknown,primaryPhone:unknown,actorId:string,note:unknown) {
  const preview:any=await previewCrmContactMerge(oldPhone,newPhone);
  if(preview.reapply){
    const canonicalContact=preview.oldContact.id===preview.canonicalId?preview.oldContact:preview.newContact;
    const primaryPhoneNow=canonicalContact.primary_phone_normalized;
    const sql0=getSql();
    const out=await sql0.begin(async tx=>{
      await tx`set local lock_timeout='3s'`;
      await tx`select 1 from crm.contacts where id=${preview.canonicalId}::uuid for update`;
      return applyMergeStatusMigration(tx,{oldContactId:preview.oldContact.id,canonicalId:preview.canonicalId,mergedPhone:preview.oldContact.id===preview.canonicalId?preview.newPhone:preview.oldPhone,primary:primaryPhoneNow,oldPhone:preview.oldPhone,newPhone:preview.newPhone,actorId,skipIfLogged:true});
    });
    await closeIfFinal(out.finalLeadId,out.statusTo);
    return {ok:true,contactId:preview.canonicalId,primaryPhone:primaryPhoneNow,phones:[preview.oldPhone,preview.newPhone],reapplied:true,statusMigrated:out.statusTo?{from:out.statusFrom,to:out.statusTo}:null};
  }
  const primary=validCrmMergePhone(primaryPhone);
  if(!primary||![preview.oldPhone,preview.newPhone].includes(primary))throw new Error('اختر رقم الجوال الصحيح من الرقمين');
  const canonical=primary===preview.oldPhone?preview.oldContact:preview.newContact;
  const merged=primary===preview.oldPhone?preview.newContact:preview.oldContact;
  const sql=getSql();
  return sql.begin(async tx=>{
    // Serialize manual merges and re-check every invariant after the locks.
    await tx`set local lock_timeout='3s'`;
    const rows=await tx<any[]>`select id::text,primary_phone_normalized from crm.contacts
      where id in (${canonical.id}::uuid,${merged.id}::uuid) order by id for update`;
    if(rows.length!==2||!rows.some(r=>r.id===canonical.id&&r.primary_phone_normalized===primary)||
       !rows.some(r=>r.id===merged.id))throw new Error('تغيرت بيانات الجوال أثناء المعاينة؛ حدّث السجلين');
    const links=await tx<any[]>`select 1 from crm.contact_merge_links
      where merged_contact_id in (${canonical.id}::uuid,${merged.id}::uuid) or canonical_contact_id in (${canonical.id}::uuid,${merged.id}::uuid) limit 1`;
    if(links.length)throw new Error('السجل مرتبط بعملية دمج أخرى');
    const conflicting = await tx<any[]>`select phone_normalized from crm.contact_phone_aliases where phone_normalized in (${preview.oldPhone},${preview.newPhone}) and contact_id not in (${canonical.id}::uuid,${merged.id}::uuid) for update`;
    if (conflicting.length) throw new Error('أحد الأرقام مرتبط بعميل آخر بالفعل؛ راجع البيانات');
    await tx`insert into crm.contact_phone_aliases(phone_normalized,contact_id) values
      (${preview.oldPhone},${canonical.id}::uuid),(${preview.newPhone},${canonical.id}::uuid)
      on conflict(phone_normalized) do update set contact_id=excluded.contact_id
      where crm.contact_phone_aliases.contact_id in (${canonical.id}::uuid,${merged.id}::uuid)`;
    await tx`insert into crm.contact_merge_links(merged_contact_id,canonical_contact_id,actor_id,note)
      values(${merged.id}::uuid,${canonical.id}::uuid,${actorId}::uuid,${String(note||'').slice(0,1000)})`;
    await tx`update crm.contacts set is_active=false,metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('mergedIntoContactId',${canonical.id}::text,'mergeReason',${String(note||'').slice(0,1000)}::text),updated_at=now()
      where id=${merged.id}::uuid`;
    await tx`update crm.contacts set updated_at=now(),metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('manuallyMergedPhones',${tx.json([preview.oldPhone,preview.newPhone])}::jsonb)
      where id=${canonical.id}::uuid`;
    const migration=await applyMergeStatusMigration(tx,{oldContactId:preview.oldContact.id,canonicalId:canonical.id,mergedPhone:merged.primary_phone_normalized||preview.oldPhone,primary,oldPhone:preview.oldPhone,newPhone:preview.newPhone,actorId});
    const {statusFrom,statusTo,finalLeadId}=migration;
    return {ok:true,contactId:canonical.id,primaryPhone:primary,phones:[preview.oldPhone,preview.newPhone],statusMigrated:statusTo?{from:statusFrom,to:statusTo}:null,_finalLeadId:finalLeadId,_finalStatus:statusTo};
  }).then(async (result:any)=>{
    const {_finalLeadId,_finalStatus,...out}=result;
    await closeIfFinal(_finalLeadId,_finalStatus);
    return out;
  });
}
