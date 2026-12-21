-- schema-26: link one actual provider ad/creative to its exact MZJ campaign post.
-- Additive to schema-25; no legacy campaign/post rows are deleted.
-- Run on the intended MZJ database only after backup.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '12s';
ALTER TABLE marketing.strategy_campaign_links ADD COLUMN IF NOT EXISTS ad_id text;
ALTER TABLE marketing.strategy_campaign_links ADD COLUMN IF NOT EXISTS ad_name text;
ALTER TABLE marketing.strategy_campaign_links ADD COLUMN IF NOT EXISTS creative_id text;
CREATE UNIQUE INDEX IF NOT EXISTS strategy_campaign_links_one_post_per_ad_idx
 ON marketing.strategy_campaign_links(platform,account_id,campaign_id,ad_id)
 WHERE ad_id IS NOT NULL;
INSERT INTO marketing.workflow_migrations(code) VALUES ('schema-26') ON CONFLICT DO NOTHING;
COMMIT;
