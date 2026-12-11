-- Report grouping only; no changes to plans, provider campaigns, CRM or attribution.
BEGIN;
CREATE TABLE IF NOT EXISTS marketing.report_campaign_merges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 500),
  created_by uuid NOT NULL REFERENCES core.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS marketing.report_campaign_merge_members (
  merge_id uuid NOT NULL REFERENCES marketing.report_campaign_merges(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK(provider IN ('meta','tiktok','snapchat','google')),
  account_id text NOT NULL CHECK(length(account_id)>0),
  campaign_id text NOT NULL CHECK(length(campaign_id)>0),
  is_primary boolean NOT NULL DEFAULT false,
  PRIMARY KEY(merge_id,provider),
  UNIQUE(provider,account_id,campaign_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS report_campaign_merge_one_primary ON marketing.report_campaign_merge_members(merge_id) WHERE is_primary;
COMMIT;
