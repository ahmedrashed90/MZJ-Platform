-- READ ONLY: preview the proposed ordering repair. No records are changed.
-- The proposed value is the latest available pre-migration activity, not necessarily
-- the exact previous crm.leads.updated_at. Use a pre-migration backup for exact recovery.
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
SELECT lead_id, customer_name, phone, status_label, migration_at AS current_updated_at,
       recovery_at AS proposed_updated_at, evidence_source,
       CASE WHEN recovery_at IS NULL THEN 'no_evidence_skip'
            ELSE 'approximate_from_recorded_activity' END AS recovery_method,
       count(*) OVER () AS total_affected,
       count(recovery_at) OVER () AS total_with_evidence
FROM plan
ORDER BY migration_at DESC, recovery_at DESC NULLS LAST, lead_id;
