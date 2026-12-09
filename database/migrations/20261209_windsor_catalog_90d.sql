-- Separate discovery status on existing marketing sync-state only.
-- No CRM records, tracking events, activation, or reporting data are changed.
BEGIN;
ALTER TABLE marketing.ad_tracking_sync_state
  ADD COLUMN IF NOT EXISTS wide_connection_key text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS wide_last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS wide_catalog_at timestamptz,
  ADD COLUMN IF NOT EXISTS wide_catalog_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS wide_campaign_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wide_group_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wide_ad_count integer NOT NULL DEFAULT 0;
COMMIT;
