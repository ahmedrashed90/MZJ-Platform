-- MZJ Marketing | Campaign ad -> approved idea link (opt-in, additive).
-- Run ONLY after reviewing this migration and taking a verified DB backup.
-- Does not read/write CRM, customer requests, sales, assignments or platform ads.
-- The same TikTok/Instagram post may legitimately be used by several ads.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='12s';
CREATE TABLE IF NOT EXISTS marketing.campaign_ad_idea_links (
  platform text NOT NULL CHECK (platform IN ('meta','tiktok','snapchat')),
  account_id text NOT NULL,
  campaign_id text NOT NULL,
  ad_id text NOT NULL,
  variant_ad_ids jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(variant_ad_ids)='array'),
  item_id uuid NOT NULL REFERENCES marketing.work_items(id),
  linked_by uuid REFERENCES core.users(id) ON DELETE SET NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (platform,account_id,campaign_id,ad_id),
  CHECK (length(account_id) BETWEEN 1 AND 180 AND length(campaign_id) BETWEEN 1 AND 180 AND length(ad_id) BETWEEN 1 AND 180)
);
CREATE INDEX IF NOT EXISTS campaign_ad_idea_links_item_idx
  ON marketing.campaign_ad_idea_links(item_id);
COMMIT;
