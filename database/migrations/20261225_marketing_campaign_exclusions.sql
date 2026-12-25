-- Old ad campaigns / ad accounts hidden from Direct Publish, campaign linking and report merging.
-- campaign_id = '' means the whole ad account. Nothing on the ad platforms or in CRM is changed.
BEGIN;
CREATE TABLE IF NOT EXISTS marketing.campaign_exclusions (
  provider text NOT NULL,
  account_id text NOT NULL,
  campaign_id text NOT NULL DEFAULT '',
  campaign_name text NOT NULL DEFAULT '',
  account_name text NOT NULL DEFAULT '',
  excluded_by uuid,
  excluded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, account_id, campaign_id)
);
COMMIT;
