import fs from "node:fs";
import vm from "node:vm";

const read = (path) => fs.readFileSync(path, "utf8");
const metrics = read("server/_operations-inventory-metrics.ts");
const dashboard = read("server/_dashboard-data.ts");
const operations = read("server/operations/index.ts");
const dashboardPage = read("src/pages/DashboardPage.tsx");

const checks = [];
function expect(label, condition) {
  const ok = Boolean(condition);
  checks.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}`);
}

expect(
  "One canonical inventory metric source is shared by dashboard counters and popup rows",
  dashboard.includes('from "./_operations-inventory-metrics.js"')
    && operations.includes('from "../_operations-inventory-metrics.js"')
    && dashboard.includes('operationsInventoryMetricCondition(sql, "actual_total")')
    && operations.includes("operationsInventoryMetricCondition(sql, metricKey)"),
);
expect(
  "Every dashboard vehicle number is based on active non-archived inventory",
  metrics.includes("v.is_deleted=false")
    && metrics.includes("v.archived_at is null")
    && metrics.includes("v.is_inventory_active=true"),
);
expect(
  "Actual total follows the approved rule and excludes only under-delivery and delivered",
  metrics.includes("coalesce(v.status_code,'') not in ('under_delivery','delivered')"),
);
expect(
  "Status cards are exclusive and match the exact inventory status filters",
  [
    "v.status_code='available_for_sale'",
    "v.status_code='reserved'",
    "v.status_code='has_notes'",
    "v.status_code='under_delivery'",
    "v.status_code='delivered'",
  ].every((value) => metrics.includes(value))
    && !metrics.includes("v.has_notes=true"),
);
expect(
  "Agency total uses the four-status agency predicate shared with vehicle drill-down",
  dashboard.includes('operationsInventoryMetricCondition(sql, "agency_inventory")} and l.code=\'agency\'')
    && metrics.includes('if (metric === "agency_inventory")'),
);
expect(
  "Location cards use the canonical predicate for every displayed stock metric",
  ["actual_total", "under_delivery", "available_for_sale", "reserved", "delivered", "has_notes"]
    .every((metric) => dashboard.includes(`operationsInventoryMetricCondition(sql, "${metric}")`)),
);
expect(
  "Vehicle popup does not keep a second handwritten calculation tree",
  operations.includes('const metricKey = isOperationsInventoryMetric(metric) ? metric : "active_inventory"')
    && !operations.includes('metric === "actual_total"'),
);

const inventoryCard = dashboardPage.slice(
  dashboardPage.indexOf('draggableOperationWidget("inventory",'),
  dashboardPage.indexOf('(operations?.locations ?? ['),
);
const labels = [...inventoryCard.matchAll(/<OperationMetric label="([^"]+)"/g)].map((match) => match[1]);
expect(
  "Actual available replaces reserved in the total inventory card and reserved moves to the end",
  JSON.stringify(labels) === JSON.stringify(["الوكالة", "المتاح الفعلي", "المتاح للبيع", "بها ملاحظات", "مباع تحت التسليم", "حجز"]),
);
const expression = dashboardPage.match(/const dashboardActualAvailable = ([\s\S]*?);/)?.[1];
function calculateActualAvailable(operations) {
  return expression === undefined ? undefined : vm.runInNewContext(expression, { operations });
}
expect(
  "Actual available is reserved plus available for sale plus notes, not agency or under-delivery totals",
  calculateActualAvailable({ inventory: { reserved: 33, availableForSale: 87, hasNotes: 0, agency: 151, underDelivery: 50 } }) === 120
    && calculateActualAvailable({ inventory: { reserved: 5, availableForSale: 11, hasNotes: 7, agency: 20, underDelivery: 30 } }) === 23,
);
expect(
  "Actual available preserves zero and does not show a false total when any counter is missing",
  calculateActualAvailable({ inventory: { reserved: 0, availableForSale: 0, hasNotes: 0 } }) === 0
    && calculateActualAvailable(undefined) === null
    && ["reserved", "availableForSale", "hasNotes"].every((key) => calculateActualAvailable({ inventory: { reserved: 5, availableForSale: 11, hasNotes: 7, [key]: null } }) === null),
);
expect(
  "Actual available opens its own metric using the existing counter scopes and protected dashboard route",
  inventoryCard.includes('label="المتاح الفعلي" value={dashboardActualAvailable}')
    && inventoryCard.includes('metric: "actual_available", metricName: "المتاح الفعلي"')
    && metrics.includes('if (metric === "actual_available")')
    && metrics.includes("v.status_code='has_notes'")
    && metrics.includes("v.status_code in ('available_for_sale','reserved') and coalesce(l.code,'')<>'agency'")
    && operations.includes("and ${scope}")
    && operations.includes("and ${statusScope}"),
);

const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\nOperations dashboard card calculation checks failed: ${failed.length}/${checks.length}`);
  process.exit(1);
}
console.log(`\nOperations dashboard card calculation checks passed: ${checks.length}/${checks.length}`);
