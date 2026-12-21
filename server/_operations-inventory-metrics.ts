import type { getSql } from "./_db.js";

type Sql = ReturnType<typeof getSql>;

export type OperationsInventoryMetric =
  | "active_inventory"
  | "agency_inventory"
  | "actual_total"
  | "actual_available"
  | "available_for_sale"
  | "reserved"
  | "has_notes"
  | "under_delivery"
  | "delivered";

const inventoryMetrics = new Set<OperationsInventoryMetric>([
  "active_inventory",
  "agency_inventory",
  "actual_total",
  "actual_available",
  "available_for_sale",
  "reserved",
  "has_notes",
  "under_delivery",
  "delivered",
]);

export function isOperationsInventoryMetric(value: string): value is OperationsInventoryMetric {
  return inventoryMetrics.has(value as OperationsInventoryMetric);
}

/**
 * Canonical current-inventory predicates used by both the unified dashboard
 * counters and their drill-down rows. Keep the individual status buckets
 * exclusive, with aggregate metrics matching the corresponding counters.
 *
 * Query contract: the vehicle alias must be `v`; actual_available also
 * requires the joined location alias `l`.
 */
export function operationsInventoryMetricCondition(sql: Sql, metric: OperationsInventoryMetric) {
  const activeInventory = sql`
    v.is_deleted=false
    and v.archived_at is null
    and v.is_inventory_active=true
  `;

  if (metric === "agency_inventory") {
    return sql`${activeInventory} and v.status_code in ('available_for_sale','under_delivery','reserved','has_notes')`;
  }
  if (metric === "actual_total") {
    return sql`${activeInventory} and coalesce(v.status_code,'') not in ('under_delivery','delivered')`;
  }
  if (metric === "actual_available") {
    // Match the three existing inventory-card counters exactly: available and
    // reserved exclude agency, while has_notes keeps its existing scope.
    return sql`${activeInventory} and (
      v.status_code='has_notes'
      or (v.status_code in ('available_for_sale','reserved') and coalesce(l.code,'')<>'agency')
    )`;
  }
  if (metric === "available_for_sale") {
    return sql`${activeInventory} and v.status_code='available_for_sale'`;
  }
  if (metric === "reserved") {
    return sql`${activeInventory} and v.status_code='reserved'`;
  }
  if (metric === "has_notes") {
    return sql`${activeInventory} and v.status_code='has_notes'`;
  }
  if (metric === "under_delivery") {
    return sql`${activeInventory} and v.status_code='under_delivery'`;
  }
  if (metric === "delivered") {
    return sql`${activeInventory} and v.status_code='delivered'`;
  }
  return activeInventory;
}
