"""READ-ONLY MZJ campaign/CRM reconciliation. NO INSERT/UPDATE/DELETE.

Usage: python scripts/build-campaign-manual-audit-from-excel.py INPUT.xlsx OUTPUT.sql
The output SQL contains customer phone numbers: keep it PRIVATE and do not upload
into the public deployment repository.
"""
from __future__ import annotations
from collections import defaultdict
from pathlib import Path
import re
import sys
from openpyxl import load_workbook

CAMPAIGNS = {
    '120248650331900384': 'MZJ | MG 5 + MG GT | Cash | Nov 2026',
    '120248632366730384': 'MZJ | Hyundai Accent + Azera | Cash | Nov 2026',
    '120248469277640384': 'MZJ | Hyundai 2026 Installments | Oct 2026',
    '120248453456370384': 'MZJ | SUV Duo | X-Trail vs UNI-K | Oct 2026',
}
SHEETS = ('Meta Tucson ', 'Meta Elentra', 'Meta-MG5', 'Meta')
DIGITS = str.maketrans('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')

def plain(x):
    return str(x).strip() if x is not None else ''

def phone(x):
    value = plain(x).translate(DIGITS)
    value = re.sub(r'^(p:|tel:)\s*','',value,flags=re.I)
    if re.fullmatch(r'\d+(?:\.\d+)?[eE][+\-]?\d+',value):
        return ''
    value = re.sub(r'[^\d+]','',value).removeprefix('+')
    if value.startswith('00'): value=value[2:]
    if re.fullmatch(r'9665\d{8}',value): return value
    if re.fullmatch(r'05\d{8}',value): return '966'+value[1:]
    if re.fullmatch(r'5\d{8}',value): return '966'+value
    return ''

def escape_sql(x):
    return "'" + plain(x).replace("'", "''") + "'"

def collect(path):
    wb=load_workbook(path,read_only=True,data_only=True)
    records={}
    skipped=defaultdict(int)
    for sheet_name in SHEETS:
        if sheet_name not in wb.sheetnames: continue
        ws=wb[sheet_name]
        ws.reset_dimensions()
        for idx, row in enumerate(ws.iter_rows(values_only=True),1):
            cells=[plain(x) for x in row]
            if len(cells)<15 or not any(cells): continue
            campaign_id=cells[6].removeprefix('c:')
            if campaign_id not in CAMPAIGNS: continue
            number=phone(cells[13])
            if not number:
                skipped[sheet_name]+=1
                continue
            external=plain(cells[0])
            if external.startswith('Test:') or number.startswith('999') or plain(cells[12]).startswith('<test'):
                skipped[sheet_name]+=1
                continue
            key=(campaign_id,number)
            value=(campaign_id,CAMPAIGNS[campaign_id],number,external, sheet_name)
            existing=records.get(key)
            if existing is None or (not existing[3] and external):
                records[key]=value
    return records,skipped

def generate(path, target):
    entries, skipped = collect(path)
    values=',\n    '.join('('+','.join(escape_sql(x) for x in v)+')' for v in entries.values())
    if not values:
        raise SystemExit('No matching campaigns found in Excel. No output created.')
    sql = '''-- MZJ VERIFIED CAMPAIGN PHONE RECONCILIATION -- SELECT ONLY
-- Personal data: this file contains actual phone numbers. KEEP PRIVATE.
-- This does not assign customers to campaigns or change CRM status, lead, request,
-- sale, owner, branch, department, source or vehicle in any way.
-- The sheet can show multiple campaigns per phone; manual review is mandatory.
-- For each campaign, classify each unique phone by current CRM matching identity.
WITH input_data(campaign_id,campaign_name,phone_norm,external_lead_id,source_sheet) AS (
  VALUES
    '''+values+'''
), matches AS (
  SELECT s.*, l.id AS crm_lead_id
  FROM input_data s
  LEFT JOIN crm.leads l
    ON l.is_deleted=false
   AND right(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'[^0-9]','','g'),9)
       = right(s.phone_norm,9)
), per_phone AS (
  SELECT campaign_id,campaign_name,phone_norm,
         COUNT(DISTINCT crm_lead_id) AS matching_crm_customers,
         MIN(crm_lead_id::text) AS unique_crm_lead_id
  FROM matches
  GROUP BY campaign_id,campaign_name,phone_norm
), final AS (
  SELECT p.*,
    CASE WHEN matching_crm_customers=0 THEN 'not_in_crm'
         WHEN matching_crm_customers>1 THEN 'ambiguous_multiple_crm_leads'
         WHEN EXISTS (
           SELECT 1 FROM crm.lead_events e
           JOIN integrations.inbound_events i
             ON i.event_key=e.details->>'eventId'
            AND i.source=e.details->>'routeSource'
           WHERE e.lead_id::text=p.unique_crm_lead_id
             AND e.event_type='lead_import_received'
             AND (i.payload->>'sourceCode' IN ('meta_lead','facebook_lead','instagram_lead')
                  OR i.payload->>'source_code' IN ('meta_lead','facebook_lead','instagram_lead'))
             AND regexp_replace(coalesce(
                   nullif(i.payload->>'campaignId',''),
                   nullif(i.payload->'raw'->>'campaign_id',''),
                   nullif(i.payload->'raw'->>'campaignId',''),
                   nullif(i.payload->'rawSheetRow'->>'campaign_id',''),
                   nullif(i.payload->'rawSheetRow'->>'campaignId',''),
                   ''), '^c:', '', 'i') = p.campaign_id
         ) THEN 'already_linked_by_original_import'
         ELSE 'exists_in_crm_needs_manual_review'
    END AS review_status
  FROM per_phone p
)
SELECT campaign_id AS "رقم الحملة",campaign_name AS "الحملة",
       COUNT(*) AS "عملاء فريدون في الشيت",
       COUNT(*) FILTER (WHERE review_status='already_linked_by_original_import')
         AS "مرتبطون بالفعل من الاستيراد",
       COUNT(*) FILTER (WHERE review_status='exists_in_crm_needs_manual_review')
         AS "موجودون يحتاجون مراجعة الرابط",
       COUNT(*) FILTER (WHERE review_status='not_in_crm')
         AS "غير موجودين في CRM",
       COUNT(*) FILTER (WHERE review_status='ambiguous_multiple_crm_leads')
         AS "رقم مشترك يحتاج تدقيق"
FROM final
GROUP BY campaign_id,campaign_name
ORDER BY campaign_name;
'''
    assert not re.search(r'\b(insert|update|delete|alter|truncate|create)\s+(into|table|crm\.|marketing\.)', sql, re.I)
    target=Path(target)
    target.write_text(sql,encoding='utf-8')
    print('Wrote read-only SQL:',target, 'unique campaign+phone:',len(entries))
    from collections import Counter
    print('Campaign totals:',dict(Counter(k[0] for k in entries)))
    print('Skipped invalid/test:',dict(skipped))

if __name__=='__main__':
    if len(sys.argv)!=3:
        raise SystemExit('Usage: python build-campaign-manual-audit-from-excel.py INPUT.xlsx OUTPUT.sql')
    generate(sys.argv[1],sys.argv[2])
