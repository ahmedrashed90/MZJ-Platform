import fs from "node:fs";

const lifecycle = fs.readFileSync(new URL("../server/_crm-lifecycle.ts", import.meta.url), "utf8");
const processor = fs.readFileSync(new URL("../server/_integration-processor.ts", import.meta.url), "utf8");
const worker = fs.readFileSync(new URL("../mersal-worker/src/index.js", import.meta.url), "utf8");

const requiredLifecycle = [
  "existingServiceKey === serviceKey",
  "if (existing && (input.marketingFormImportRouting || existingServiceKey !== serviceKey))",
  "canStartNewServiceRequest(previous, input.eventOccurredAt)",
  'previous.request_state !== "closed"',
  '["تم البيع", "غير مؤهل"].includes(clean(previous.status_label))',
  'eventAt > closedAt',
  'previousRequestId: previous?.id || null',
  "withDatabaseAdvisoryLock(`mzj:crm:service-classification:",
  "source_code=coalesce(nullif(source_code,''),${sourceCode})",
  "sql.begin(async (tx) => {",
];
for (const token of requiredLifecycle) {
  if (!lifecycle.includes(token)) throw new Error(`Missing lifecycle protection: ${token}`);
}
if (lifecycle.includes("closure_reason='العميل اختار قسمًا آخر'")) throw new Error('Inbound classification can still close an active request');

const requiredProcessor = [
  "forceServiceReclassification",
  "force_service_reclassification",
  'clean(value).toLowerCase() === "service_selection"',
  "knownService && selectionAccepted && (!openRequest || explicitServiceSelection)",
  'classificationMethod: explicitServiceSelection ? "customer_service_selection" : "source_mapping"',
];
for (const token of requiredProcessor) {
  if (!processor.includes(token)) throw new Error(`Missing integration reclassification token: ${token}`);
}

const requiredWorker = [
  'mzj-mersal-postgres-v1.12.8-default-finance-fallback',
  "trustedServiceClassification: Boolean(serviceSelection)",
  "forceServiceReclassification: Boolean(serviceSelection)",
  "financeDetailsRequired: serviceSelection?.key === \"finance\"",
];
for (const token of requiredWorker) {
  if (!worker.includes(token)) throw new Error(`Missing worker reclassification token: ${token}`);
}
if (worker.includes('serviceSelection && serviceSelection.key !== "finance"')) {
  throw new Error("Finance is still excluded from trusted service selection");
}
console.log("CRM service reclassification v1.15.6 check passed");
