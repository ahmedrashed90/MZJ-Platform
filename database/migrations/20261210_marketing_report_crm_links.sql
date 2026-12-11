-- Reporting-only legacy aliases. No CRM writes or historical attribution backfill.
BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS report_campaign_merge_member_identity
  ON marketing.report_campaign_merge_members(merge_id,provider,account_id,campaign_id);
CREATE TABLE IF NOT EXISTS marketing.report_campaign_crm_links (
  merge_id uuid NOT NULL,
  provider text NOT NULL,
  account_id text NOT NULL,
  campaign_id text NOT NULL,
  source_key text NOT NULL CHECK (length(source_key) BETWEEN 6 AND 300),
  crm_campaign_name text NOT NULL CHECK (length(crm_campaign_name) BETWEEN 1 AND 2000),
  created_by uuid NOT NULL REFERENCES core.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(source_key,crm_campaign_name),
  FOREIGN KEY(merge_id,provider,account_id,campaign_id)
    REFERENCES marketing.report_campaign_merge_members(merge_id,provider,account_id,campaign_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS report_campaign_crm_links_merge_idx ON marketing.report_campaign_crm_links(merge_id);
COMMIT;
