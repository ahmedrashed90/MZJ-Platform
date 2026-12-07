-- MZJ / Verified paid-campaign attribution for manual historical leads.
-- OPTIONAL MIGRATION: deploy only after backup and staging verification.
-- Does NOT alter crm.leads, crm.lead_events, crm.service_requests,
-- crm.sales_transactions, assignments, statuses, branches or existing schemas.
-- Automatic imports continue to be resolved READ-ONLY from immutable inbound events
-- whether or not this table exists.
BEGIN;
CREATE TABLE IF NOT EXISTS marketing.campaign_lead_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES crm.leads(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (provider IN ('meta','snapchat','tiktok')),
  account_id text NOT NULL DEFAULT '',
  campaign_id text NOT NULL CHECK (length(trim(campaign_id)) > 0),
  campaign_name text NOT NULL DEFAULT '',
  ad_id text NOT NULL DEFAULT '',
  external_lead_id text NOT NULL DEFAULT '',
  evidence_type text NOT NULL DEFAULT 'manual_reviewed'
    CHECK (evidence_type IN ('manual_reviewed','import_verified')),
  evidence_reference text NOT NULL DEFAULT '',
  original_occurred_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(lead_id, provider, account_id, campaign_id)
);
CREATE INDEX IF NOT EXISTS campaign_lead_evidence_provider_campaign_idx
  ON marketing.campaign_lead_evidence(provider, campaign_id, account_id);
CREATE INDEX IF NOT EXISTS campaign_lead_evidence_lead_idx
  ON marketing.campaign_lead_evidence(lead_id);
COMMIT;
