-- MANUAL ONE-TIME REPAIR ONLY. Review the read-only preview first and back up production.
-- If exact historical updated_at values are available from a pre-migration backup,
-- prefer those values instead of this approximate activity-based restoration.
-- No migration is replayed. No status, request, owner, branch or message is changed.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TEMP TABLE mzj_lead_order_repair_plan ON COMMIT DROP AS
WITH affected AS MATERIALIZED (
    SELECT DISTINCT ON (l.id)
        l.id AS lead_id, l.contact_id, r.id AS request_id,
        l.customer_name, l.phone, l.status_label, l.service_key,
        l.created_at, l.last_message_at, l.last_incoming_message_at,
        l.dashboard_message_read_at,
        sm.applied_at AS migration_at
    FROM core.schema_migrations sm
    JOIN crm.service_requests r ON r.closed_at = sm.applied_at
    JOIN crm.leads l ON l.id = r.lead_id AND l.contact_id = r.contact_id
    WHERE sm.version = 'crm-final-sales-request-lifecycle-20261129'
      AND r.metadata->>'finalStatusPolicyReconciled' = 'true'
      AND r.request_state = 'closed'
      AND r.service_key IN ('cash', 'finance')
      AND r.status_label IN ('تم البيع', 'غير مؤهل')
      AND r.closure_reason = r.status_label
      AND l.status_label = r.status_label
      AND l.service_key = r.service_key
      AND l.updated_at = sm.applied_at
      AND l.is_deleted = false
      AND l.current_request_id IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM crm.service_requests later
          WHERE later.contact_id = l.contact_id
            AND later.id <> r.id
            AND (later.request_state = 'open' OR later.opened_at >= sm.applied_at)
      )
    ORDER BY l.id, r.opened_at DESC, r.id
),
-- Activity timestamps are evidence, not a guaranteed pre-migration snapshot.
evidence AS (
    SELECT a.lead_id, e.at, e.source
    FROM affected a
    CROSS JOIN LATERAL (VALUES
        (a.last_message_at, 'lead_last_message'),
        (a.last_incoming_message_at, 'lead_last_incoming'),
        (a.dashboard_message_read_at, 'dashboard_read')
    ) e(at, source)
    UNION ALL
    SELECT a.lead_id, e.created_at, 'lead_event'
    FROM affected a JOIN crm.lead_events e ON e.lead_id = a.lead_id
    UNION ALL
    SELECT a.lead_id, e.created_at, 'status_history'
    FROM affected a JOIN crm.status_history e ON e.lead_id = a.lead_id
    UNION ALL
    SELECT a.lead_id, e.created_at, 'ownership_event'
    FROM affected a JOIN crm.ownership_events e ON e.lead_id = a.lead_id
    UNION ALL
    SELECT a.lead_id, m.created_at, 'message'
    FROM affected a
    JOIN crm.conversations c ON c.lead_id = a.lead_id
    JOIN crm.messages m ON m.conversation_id = c.id
    UNION ALL
    SELECT a.lead_id, r.opened_at, 'request_opened'
    FROM affected a JOIN crm.service_requests r ON r.lead_id = a.lead_id
    UNION ALL
    SELECT a.lead_id,
        CASE WHEN raw.value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)$'
             THEN raw.value::timestamptz END,
        raw.source
    FROM affected a
    JOIN audit.activity_log log ON log.entity_id = a.lead_id::text
        AND log.system_code = 'crm' AND log.entity_type = 'lead'
        AND log.created_at < a.migration_at
    CROSS JOIN LATERAL (VALUES
        (log.after_data->>'updated_at', 'audit_after_snapshot'),
        (log.before_data->>'updated_at', 'audit_before_snapshot')
    ) raw(value, source)
),
latest AS (
    SELECT DISTINCT ON (a.lead_id)
        a.lead_id, e.at AS recovery_at, e.source AS evidence_source
    FROM affected a JOIN evidence e ON e.lead_id = a.lead_id
    WHERE e.at >= a.created_at AND e.at < a.migration_at
    ORDER BY a.lead_id, e.at DESC,
        CASE WHEN e.source LIKE 'audit_%' THEN 0 ELSE 1 END, e.source
),
plan AS (
    SELECT a.*, latest.recovery_at, latest.evidence_source
    FROM affected a LEFT JOIN latest USING (lead_id)
)
SELECT * FROM plan;

-- Repeat identity, state, timestamp, and newer-request guards at write time.
-- A genuine customer update after the faulty migration must never be overwritten.
CREATE TEMP TABLE mzj_lead_order_repair_result (
    lead_id uuid PRIMARY KEY,
    request_id uuid NOT NULL,
    previous_updated_at timestamptz NOT NULL,
    proposed_updated_at timestamptz NOT NULL,
    restored_updated_at timestamptz NOT NULL,
    evidence_source text NOT NULL,
    CHECK (restored_updated_at = proposed_updated_at)
) ON COMMIT DROP;

WITH repaired AS (
    UPDATE crm.leads l
    SET updated_at = p.recovery_at
    FROM mzj_lead_order_repair_plan p
    WHERE l.id = p.lead_id
      AND l.contact_id = p.contact_id
      AND l.is_deleted = false
      AND l.current_request_id IS NULL
      AND l.status_label = p.status_label
      AND l.service_key = p.service_key
      AND l.updated_at = p.migration_at
      AND p.recovery_at IS NOT NULL
      AND p.recovery_at >= l.created_at
      AND p.recovery_at < p.migration_at
      AND EXISTS (
          SELECT 1 FROM crm.service_requests r
          WHERE r.id = p.request_id AND r.lead_id = l.id
            AND r.contact_id = l.contact_id
            AND r.request_state = 'closed'
            AND r.status_label = l.status_label
            AND r.closed_at = p.migration_at
            AND r.metadata->>'finalStatusPolicyReconciled' = 'true'
      )
      AND NOT EXISTS (
          SELECT 1 FROM crm.service_requests later
          WHERE later.contact_id = l.contact_id
            AND later.id <> p.request_id
            AND (later.request_state = 'open' OR later.opened_at >= p.migration_at)
      )
    RETURNING l.id AS lead_id, p.request_id,
        p.migration_at AS previous_updated_at, p.recovery_at AS proposed_updated_at,
        l.updated_at AS restored_updated_at, p.evidence_source
)
-- The CHECK on the temporary result table aborts the entire transaction if a
-- production trigger changes the requested timestamp.
INSERT INTO mzj_lead_order_repair_result
SELECT * FROM repaired;

-- Durable before/after evidence in the existing audit table, no permanent new tables.
INSERT INTO audit.activity_log(system_code, action, entity_type, entity_id, before_data, after_data)
SELECT 'crm', 'lead_order_timestamp_repair_20261129', 'lead', lead_id::text,
       jsonb_build_object('updated_at', previous_updated_at, 'request_id', request_id),
       jsonb_build_object('updated_at', restored_updated_at, 'evidence_source', evidence_source,
                          'recovery_method', 'approximate_from_recorded_activity')
FROM mzj_lead_order_repair_result;

SELECT (SELECT count(*) FROM mzj_lead_order_repair_plan) AS affected_before_repair,
       (SELECT count(*) FROM mzj_lead_order_repair_result) AS restored_from_evidence,
       (SELECT count(*) FROM mzj_lead_order_repair_plan WHERE recovery_at IS NULL) AS skipped_no_evidence,
       (SELECT count(*) FROM mzj_lead_order_repair_plan WHERE recovery_at IS NOT NULL)
           - (SELECT count(*) FROM mzj_lead_order_repair_result) AS skipped_changed_since_preview;
COMMIT;
