-- Forward attribution sync metadata only. No alteration or mutation of customer data.
BEGIN;
CREATE SCHEMA IF NOT EXISTS marketing;
CREATE TABLE IF NOT EXISTS marketing.ad_tracking_sync_state (
  provider text PRIMARY KEY CHECK(provider IN ('meta','tiktok','snapchat','google')),
  connection_key text NOT NULL DEFAULT '',
  overview jsonb,
  overview_day date,
  overview_at timestamptz,
  last_attempt_at timestamptz,
  catalog_at timestamptz,
  catalog_status text NOT NULL DEFAULT 'pending',
  campaign_count integer NOT NULL DEFAULT 0,
  group_count integer NOT NULL DEFAULT 0,
  ad_count integer NOT NULL DEFAULT 0,
  error_count integer NOT NULL DEFAULT 0
);
COMMIT;
