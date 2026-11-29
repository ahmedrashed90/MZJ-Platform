// Department reclassification may replace an active request only after one
// of these two outcomes. A new request starts with its own status.
export const SERVICE_TRANSFER_FINAL_STATUSES = ["تم البيع", "غير مؤهل"] as const;
export const SERVICE_TRANSFER_BLOCKED_MESSAGE = "لا يمكن تحويل العميل إلى قسم آخر قبل أن تصبح حالة طلبه الحالي تم البيع أو غير مؤهل";

export function canTransferServiceRequest(status: unknown): boolean {
  const value = String(status ?? "").trim();
  return SERVICE_TRANSFER_FINAL_STATUSES.some((allowed) => allowed === value);
}
