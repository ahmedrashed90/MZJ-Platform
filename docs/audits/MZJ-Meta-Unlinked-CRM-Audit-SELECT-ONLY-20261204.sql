-- MZJ / META CAMPAIGN EVIDENCE AUDIT (READ ONLY)
-- Scope: successful inbound import events since 2026-11-01.
-- IMPORTANT: These are event-evidence diagnostics, NOT automatically the exact
-- "unlinked" count displayed by the application. The app additionally validates
-- provider campaign catalogue, account ID, and name ambiguity.
-- No INSERT, UPDATE, DELETE, CREATE, ALTER or customer/status/sales changes.
-- Run each SELECT separately in Neon SQL Editor to view its result independently.

-- QUERY 1. One row per source platform. Evidence completeness by UNIQUE CRM customer.
WITH imported AS (
  SELECT e.lead_id, i.event_key, e.created_at,
    COALESCE(NULLIF(i.payload->>'sourceCode',''),
             NULLIF(i.payload->>'source_code',''),
             NULLIF(e.details->>'sourceCode',''),'') AS import_source,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'campaignId',''),
      NULLIF(i.payload->>'campaign_id',''),
      NULLIF(i.payload->'raw'->>'campaignId',''),
      NULLIF(i.payload->'raw'->>'campaign_id',''),
      NULLIF(i.payload->'rawSheetRow'->>'campaignId',''),
      NULLIF(i.payload->'rawSheetRow'->>'campaign_id',''),
      '')), '') AS original_campaign_id,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'originalCampaignName',''),
      NULLIF(i.payload->'raw'->>'campaignName',''),
      NULLIF(i.payload->'raw'->>'campaign_name',''),
      NULLIF(i.payload->>'sheetCampaignName',''),
      '')), '') AS original_campaign_name,
    COALESCE(NULLIF(i.payload->>'sheetSource',''),
             NULLIF(i.payload->>'sheet_source',''),'unknown') AS sheet_source
  FROM crm.lead_events e
  JOIN integrations.inbound_events i
    ON i.event_key=e.details->>'eventId'
   AND i.source=e.details->>'routeSource'
  JOIN crm.leads l ON l.id=e.lead_id
  WHERE e.event_type='lead_import_received'
    AND e.created_at >= TIMESTAMPTZ '2026-11-01 00:00:00+03'
    AND l.is_deleted=false
), meta_events AS (
  SELECT *,NULLIF(REGEXP_REPLACE(original_campaign_id,'^c:','','i'),'') AS campaign_id
  FROM imported
  WHERE import_source IN ('meta_lead','facebook_lead','instagram_lead')
), per_customer AS (
  SELECT lead_id,
    BOOL_OR(campaign_id IS NOT NULL) AS has_campaign_id,
    BOOL_OR(original_campaign_name IS NOT NULL) AS has_campaign_name,
    COUNT(*) AS imported_events,
    COUNT(DISTINCT campaign_id) AS distinct_campaign_ids,
    COUNT(DISTINCT sheet_source) AS distinct_sheets
  FROM meta_events GROUP BY lead_id
)
SELECT
  COUNT(*) AS "CRM customers with Meta events",
  COUNT(*) FILTER (WHERE has_campaign_id) AS "Customers with original campaign ID",
  COUNT(*) FILTER (WHERE NOT has_campaign_id AND has_campaign_name)
    AS "Customers with campaign name only (needs verification)",
  COUNT(*) FILTER (WHERE NOT has_campaign_id AND NOT has_campaign_name)
    AS "Customers with no campaign evidence",
  COUNT(*) FILTER (WHERE distinct_campaign_ids > 1)
    AS "Customers linked to multiple campaign IDs",
  COUNT(*) FILTER (WHERE distinct_sheets > 1)
    AS "Customers appearing in multiple sheets",
  COALESCE(SUM(imported_events),0) AS "Total import events"
FROM per_customer;

-- QUERY 2. Customer IDs for human review (no phones or CRM status changes).
WITH meta_events AS (
  SELECT e.lead_id::text AS crm_lead_id,
    COALESCE(NULLIF(i.payload->>'sourceCode',''),
             NULLIF(i.payload->>'source_code',''),
             NULLIF(e.details->>'sourceCode',''),'') AS import_source,
    NULLIF(REGEXP_REPLACE(BTRIM(COALESCE(
      NULLIF(i.payload->>'campaignId',''),
      NULLIF(i.payload->>'campaign_id',''),
      NULLIF(i.payload->'raw'->>'campaignId',''),
      NULLIF(i.payload->'raw'->>'campaign_id',''),
      NULLIF(i.payload->'rawSheetRow'->>'campaignId',''),
      NULLIF(i.payload->'rawSheetRow'->>'campaign_id',''),
      '')), '^c:', '', 'i'),'') AS original_campaign_id,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'originalCampaignName',''),
      NULLIF(i.payload->'raw'->>'campaignName',''),
      NULLIF(i.payload->'raw'->>'campaign_name',''),
      NULLIF(i.payload->>'sheetCampaignName',''),
      '')), '') AS original_campaign_name,
    COALESCE(NULLIF(i.payload->>'sheetSource',''),
             NULLIF(i.payload->>'sheet_source',''),'unknown') AS sheet_source,
    e.created_at AS import_recorded_at
  FROM crm.lead_events e
  JOIN integrations.inbound_events i
    ON i.event_key=e.details->>'eventId'
   AND i.source=e.details->>'routeSource'
  JOIN crm.leads l ON l.id=e.lead_id
  WHERE e.event_type='lead_import_received'
    AND e.created_at >= TIMESTAMPTZ '2026-11-01 00:00:00+03'
    AND l.is_deleted=false
), summarized AS (
  SELECT crm_lead_id, COUNT(*) AS events,
    COUNT(DISTINCT original_campaign_id) AS campaign_ids,
    STRING_AGG(DISTINCT original_campaign_id, ', ') AS original_campaign_ids,
    STRING_AGG(DISTINCT original_campaign_name, ' | ') AS imported_names,
    STRING_AGG(DISTINCT sheet_source, ', ') AS sheets,
    MIN(import_recorded_at) AS first_import,
    MAX(import_recorded_at) AS last_import
  FROM meta_events
  WHERE import_source IN ('meta_lead','facebook_lead','instagram_lead')
  GROUP BY crm_lead_id
)
SELECT *,CASE
  WHEN campaign_ids=0 AND imported_names IS NULL THEN 'no_campaign_id_or_name'
  WHEN campaign_ids=0 THEN 'name_only_requires_exact_provider_verification'
  WHEN campaign_ids>1 THEN 'multiple_original_campaigns_preserve_history'
  ELSE 'id_exists_verify_account_and_catalog'
END AS evidence_status
FROM summarized
ORDER BY campaign_ids,first_import DESC;
