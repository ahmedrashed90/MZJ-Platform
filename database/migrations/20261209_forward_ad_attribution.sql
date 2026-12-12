-- MZJ forward-only advertising attribution. No UPDATE/DELETE/INSERT into CRM tables.
-- Run on the primary database before deploying the application. Activation is separate.
BEGIN;
CREATE SCHEMA IF NOT EXISTS marketing;
CREATE TABLE IF NOT EXISTS marketing.ad_tracking_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  activated_at timestamptz
);
INSERT INTO marketing.ad_tracking_config(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS marketing.ad_tracking_catalog (
  provider text NOT NULL CHECK(provider IN ('meta','tiktok','snapchat','google')),
  account_id text NOT NULL,
  campaign_id text NOT NULL,
  campaign_name text NOT NULL DEFAULT '',
  group_id text NOT NULL DEFAULT '',
  group_name text NOT NULL DEFAULT '',
  ad_id text NOT NULL DEFAULT '',
  ad_name text NOT NULL DEFAULT '',
  creative_id text NOT NULL DEFAULT '',
  objective text NOT NULL DEFAULT '',
  destination_url text NOT NULL DEFAULT '',
  destination_ref text NOT NULL DEFAULT '',
  refreshed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(provider,account_id,campaign_id,group_id,ad_id)
);
CREATE INDEX IF NOT EXISTS ad_tracking_catalog_ad ON marketing.ad_tracking_catalog(provider,ad_id);
CREATE INDEX IF NOT EXISTS ad_tracking_catalog_ref ON marketing.ad_tracking_catalog(destination_ref) WHERE destination_ref<>'';
CREATE TABLE IF NOT EXISTS marketing.ad_tracking_form_links (
  ref uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id uuid NOT NULL,
  form_slug text NOT NULL,
  provider text NOT NULL CHECK(provider IN ('meta','tiktok','snapchat','google')),
  label text NOT NULL DEFAULT '',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  manual_account_id text NOT NULL DEFAULT '',
  manual_campaign_id text NOT NULL DEFAULT '',
  manual_group_id text NOT NULL DEFAULT '',
  manual_ad_id text NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS marketing.ad_tracking_form_destinations (
  ref text NOT NULL,
  provider text NOT NULL,
  account_id text NOT NULL,
  campaign_id text NOT NULL,
  group_id text NOT NULL,
  ad_id text NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(ref,provider,account_id,campaign_id,group_id,ad_id)
);
CREATE TABLE IF NOT EXISTS marketing.ad_tracking_events (
  route_source text NOT NULL,
  event_key text NOT NULL,
  provider text NOT NULL CHECK(provider IN ('meta','tiktok','snapchat','google')),
  source_code text NOT NULL,
  intake text NOT NULL CHECK(intake IN ('sheet','mzj_form')),
  external_lead_id text NOT NULL DEFAULT '',
  account_id text NOT NULL DEFAULT '',
  campaign_id text NOT NULL DEFAULT '',
  campaign_name text NOT NULL DEFAULT '',
  group_id text NOT NULL DEFAULT '',
  group_name text NOT NULL DEFAULT '',
  ad_id text NOT NULL DEFAULT '',
  ad_name text NOT NULL DEFAULT '',
  form_id text NOT NULL DEFAULT '',
  form_name text NOT NULL DEFAULT '',
  tracking_ref text NOT NULL DEFAULT '',
  occurred_at timestamptz NOT NULL,
  lead_id uuid NOT NULL,
  request_id uuid,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(route_source,event_key)
);
-- One registration per provider-native ID, independent of sheet URL or row order.
CREATE UNIQUE INDEX IF NOT EXISTS ad_tracking_native_lead_unique ON marketing.ad_tracking_events(provider,external_lead_id) WHERE external_lead_id<>'' AND intake='sheet';
-- Exactly one acquisition source per newly opened request. Later submissions remain visible but do not claim that sale.
CREATE UNIQUE INDEX IF NOT EXISTS ad_tracking_request_unique ON marketing.ad_tracking_events(request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ad_tracking_events_provider_date ON marketing.ad_tracking_events(provider,occurred_at);
CREATE INDEX IF NOT EXISTS ad_tracking_events_lead ON marketing.ad_tracking_events(lead_id);
-- Nullable columns, no historical form data rewrite or replay.
ALTER TABLE marketing.form_visits ADD COLUMN IF NOT EXISTS tracking_ref text;
ALTER TABLE marketing.form_leads ADD COLUMN IF NOT EXISTS tracking_ref text;
-- Exact identity only; ambiguous relationships never resolve to a guessed advertisement.
CREATE OR REPLACE VIEW marketing.ad_tracking_resolved AS
SELECT e.*,coalesce(c.n,0) AS match_count,
  CASE WHEN c.n=1 THEN c.account_id ELSE '' END AS verified_account_id,
  CASE WHEN c.n=1 THEN c.campaign_id ELSE '' END AS verified_campaign_id,
  CASE WHEN c.n=1 THEN c.campaign_name ELSE '' END AS verified_campaign_name,
  CASE WHEN c.n=1 THEN c.group_id ELSE '' END AS verified_group_id,
  CASE WHEN c.n=1 THEN c.group_name ELSE '' END AS verified_group_name,
  CASE WHEN c.n=1 THEN c.ad_id ELSE '' END AS verified_ad_id,
  CASE WHEN c.n=1 THEN c.ad_name ELSE '' END AS verified_ad_name,
  CASE WHEN c.n=1 THEN c.creative_id ELSE '' END AS verified_creative_id,
  CASE WHEN c.n>1 THEN 'ambiguous' WHEN c.n=1 AND c.ad_id<>'' THEN 'ad'
       WHEN c.n=1 AND c.group_id<>'' THEN 'group' WHEN c.n=1 THEN 'campaign' ELSE 'unresolved' END AS attribution_status
FROM marketing.ad_tracking_events e
LEFT JOIN marketing.ad_tracking_form_links f ON f.ref::text=e.tracking_ref AND f.provider=e.provider AND f.form_id::text=e.form_id
LEFT JOIN LATERAL (
  SELECT count(*)::int AS n,min(a.account_id) AS account_id,min(a.campaign_id) AS campaign_id,
    min(a.campaign_name) AS campaign_name,min(a.group_id) AS group_id,min(a.group_name) AS group_name,
    min(a.ad_id) AS ad_id,min(a.ad_name) AS ad_name,min(a.creative_id) AS creative_id
  FROM marketing.ad_tracking_catalog a
  WHERE a.provider=e.provider AND (
    (e.intake='mzj_form' AND f.ref IS NOT NULL AND a.ad_id<>'' AND (
      EXISTS(SELECT 1 FROM marketing.ad_tracking_form_destinations d WHERE d.ref=f.ref::text AND (d.provider,d.account_id,d.campaign_id,d.group_id,d.ad_id)=(a.provider,a.account_id,a.campaign_id,a.group_id,a.ad_id)) OR (f.manual_ad_id<>'' AND a.account_id=f.manual_account_id AND a.campaign_id=f.manual_campaign_id AND a.group_id=f.manual_group_id AND a.ad_id=f.manual_ad_id)
    )) OR
    (e.intake='sheet' AND (e.account_id='' OR a.account_id=e.account_id)
      AND (e.campaign_id='' OR a.campaign_id=e.campaign_id)
      AND (e.group_id='' OR a.group_id=e.group_id)
      AND ((e.ad_id<>'' AND a.ad_id=e.ad_id) OR
        (e.ad_id='' AND e.group_id<>'' AND a.ad_id='' AND a.group_id=e.group_id) OR
        (e.ad_id='' AND e.group_id='' AND e.campaign_id<>'' AND a.group_id='' AND a.ad_id='')))
  )
) c ON true;
COMMIT;
