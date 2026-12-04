-- MZJ / TIKTOK IMPORT EVIDENCE AUDIT (READ ONLY)
-- Inspect original TikTok lead IDs and availability of ad/campaign identity.
-- Event import date >= 2026-11-01. Not the same as platform lead creation date.
-- No customer creation, status changes, dedup writes, or attribution guesses.
-- Run each SELECT separately in Neon SQL Editor.

-- QUERY 1. Evidence completeness by original sheet (dedupe counts on CRM lead ID).
WITH tiktok_events AS (
  SELECT e.lead_id::text AS crm_lead_id, e.created_at AS import_recorded_at,
    COALESCE(NULLIF(i.payload->>'sheetSource',''),
             NULLIF(i.payload->>'sheet_source',''),'unknown') AS sheet_source,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'campaignId',''),
      NULLIF(i.payload->>'campaign_id',''),
      NULLIF(i.payload->'raw'->>'campaignId',''),
      NULLIF(i.payload->'raw'->>'campaign_id',''),
      NULLIF(i.payload->'rawSheetRow'->>'campaignId',''),
      '')), '') AS campaign_id,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'adId',''),
      NULLIF(i.payload->>'ad_id',''),
      NULLIF(i.payload->'raw'->>'adId',''),
      NULLIF(i.payload->'raw'->>'ad_id',''),
      '')), '') AS ad_id,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'externalLeadId',''),
      NULLIF(i.payload->>'external_lead_id',''),
      NULLIF(i.payload->'raw'->>'TikTok Lead ID',''),
      NULLIF(i.payload->'rawSheetRow'->>'TikTok Lead ID',''),
      NULLIF(i.payload->'raw'->>'leadId',''),
      '')), '') AS original_lead_id,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'leadCreatedAt',''),
      NULLIF(i.payload->>'lead_created_at',''),
      NULLIF(i.payload->'raw'->>'Lead creation time',''),
      NULLIF(i.payload->'rawSheetRow'->>'Lead creation time',''),
      '')), '') AS original_created_at
  FROM crm.lead_events e
  JOIN integrations.inbound_events i
    ON i.event_key=e.details->>'eventId'
   AND i.source=e.details->>'routeSource'
  JOIN crm.leads l ON l.id=e.lead_id
  WHERE e.event_type='lead_import_received'
    AND e.created_at >= TIMESTAMPTZ '2026-11-01 00:00:00+03'
    AND l.is_deleted=false
    AND COALESCE(NULLIF(i.payload->>'sourceCode',''),
                 NULLIF(i.payload->>'source_code',''),
                 NULLIF(e.details->>'sourceCode',''),'')='tiktok_lead'
)
SELECT sheet_source,
  COUNT(*) AS import_events,
  COUNT(DISTINCT crm_lead_id) AS distinct_crm_customers,
  COUNT(DISTINCT crm_lead_id) FILTER (WHERE original_lead_id IS NOT NULL)
    AS customers_with_original_tiktok_lead_id,
  COUNT(DISTINCT crm_lead_id) FILTER (WHERE campaign_id IS NOT NULL)
    AS customers_with_campaign_id,
  COUNT(DISTINCT crm_lead_id) FILTER (WHERE ad_id IS NOT NULL)
    AS customers_with_ad_id,
  COUNT(DISTINCT crm_lead_id) FILTER (WHERE original_created_at IS NOT NULL)
    AS customers_with_original_lead_date,
  MIN(import_recorded_at) AS first_import,
  MAX(import_recorded_at) AS last_import
FROM tiktok_events
GROUP BY sheet_source
ORDER BY distinct_crm_customers DESC;

-- QUERY 2. Exact lead-level evidence for matching with a verified TikTok export/API.
-- Names, customer phone numbers, current statuses, cars and assignments are excluded.
WITH tiktok_events AS (
  SELECT e.lead_id::text AS crm_lead_id,
    i.event_key AS import_event_key,
    COALESCE(NULLIF(i.payload->>'sheetSource',''),
             NULLIF(i.payload->>'sheet_source',''),'unknown') AS sheet_source,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'externalLeadId',''),
      NULLIF(i.payload->>'external_lead_id',''),
      NULLIF(i.payload->'raw'->>'TikTok Lead ID',''),
      NULLIF(i.payload->'rawSheetRow'->>'TikTok Lead ID',''),
      '')), '') AS original_tiktok_lead_id,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'campaignId',''),
      NULLIF(i.payload->>'campaign_id',''),
      NULLIF(i.payload->'raw'->>'campaignId',''),
      NULLIF(i.payload->'raw'->>'campaign_id',''),
      '')), '') AS campaign_id,
    NULLIF(BTRIM(COALESCE(
      NULLIF(i.payload->>'adId',''),
      NULLIF(i.payload->>'ad_id',''),
      NULLIF(i.payload->'raw'->>'adId',''),
      NULLIF(i.payload->'raw'->>'ad_id',''),
      '')), '') AS ad_id,
    e.created_at AS crm_import_time
  FROM crm.lead_events e
  JOIN integrations.inbound_events i
    ON i.event_key=e.details->>'eventId'
   AND i.source=e.details->>'routeSource'
  JOIN crm.leads l ON l.id=e.lead_id
  WHERE e.event_type='lead_import_received'
    AND e.created_at >= TIMESTAMPTZ '2026-11-01 00:00:00+03'
    AND l.is_deleted=false
    AND COALESCE(NULLIF(i.payload->>'sourceCode',''),
                 NULLIF(i.payload->>'source_code',''),
                 NULLIF(e.details->>'sourceCode',''),'')='tiktok_lead'
)
SELECT crm_lead_id,original_tiktok_lead_id,sheet_source,
       campaign_id,ad_id,import_event_key,crm_import_time,
       CASE WHEN campaign_id IS NULL THEN 'missing_campaign_id_needs_provider_evidence'
            ELSE 'campaign_id_present_verify_account'
       END AS review_status
FROM tiktok_events
ORDER BY crm_import_time DESC;
