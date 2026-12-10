-- Reporting-only migration. Run after the previous report merges and CRM-links migrations.
-- No mutation of CRM, tracking, requests, statuses, assignments or sales.
BEGIN;
ALTER TABLE marketing.report_campaign_crm_links ALTER COLUMN merge_id DROP NOT NULL;
ALTER TABLE marketing.report_campaign_crm_links ADD COLUMN IF NOT EXISTS crm_car_name text;
ALTER TABLE marketing.report_campaign_crm_links DROP CONSTRAINT IF EXISTS report_campaign_crm_links_pkey;
ALTER TABLE marketing.report_campaign_crm_links DROP CONSTRAINT IF EXISTS report_campaign_crm_links_crm_campaign_name_check;
ALTER TABLE marketing.report_campaign_crm_links ADD CONSTRAINT report_campaign_crm_links_crm_campaign_name_check CHECK (length(crm_campaign_name) <= 2000);
CREATE UNIQUE INDEX IF NOT EXISTS report_crm_links_exact_tuple ON marketing.report_campaign_crm_links(source_key,crm_campaign_name,crm_car_name) WHERE crm_car_name IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS report_crm_links_unconfirmed_pair ON marketing.report_campaign_crm_links(source_key,crm_campaign_name) WHERE crm_car_name IS NULL;
CREATE INDEX IF NOT EXISTS report_campaign_crm_links_single_idx ON marketing.report_campaign_crm_links(provider,account_id,campaign_id) WHERE merge_id IS NULL;
-- Preserve a previously approved pair only when every eligible CRM record in it has one exact car value.
-- Ambiguous pairs are retained with NULL car_name for manual confirmation; they do not count.
WITH exact_car AS (
  SELECT b.source_key,b.crm_campaign_name,min(coalesce(l.car_name,'')) AS car
  FROM marketing.report_campaign_crm_links b
  JOIN crm.leads l ON coalesce(l.campaign_name,'')=b.crm_campaign_name
    AND b.source_key=(CASE WHEN nullif(trim(l.source_code),'') IS NOT NULL THEN 'code:'||trim(l.source_code) ELSE 'name:'||trim(coalesce(l.source_name,'')) END)
  WHERE b.crm_car_name IS NULL AND NOT l.is_deleted
    AND (coalesce(l.registered_at,l.created_at) AT TIME ZONE 'Asia/Riyadh')::date BETWEEN DATE '2026-11-01' AND (now() AT TIME ZONE 'Asia/Riyadh')::date
  GROUP BY b.source_key,b.crm_campaign_name HAVING count(DISTINCT coalesce(l.car_name,''))=1
)
UPDATE marketing.report_campaign_crm_links b SET crm_car_name=e.car FROM exact_car e
WHERE b.crm_car_name IS NULL AND b.source_key=e.source_key AND b.crm_campaign_name=e.crm_campaign_name
 AND length(e.car)<=2000
 AND NOT EXISTS (SELECT 1 FROM marketing.report_campaign_crm_links x WHERE x.source_key=b.source_key AND x.crm_campaign_name=b.crm_campaign_name AND x.crm_car_name=e.car);
COMMIT;
