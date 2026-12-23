import type { PaymentStatus } from "../models/shared/enums.js";

/**
 * Payment statuses that represent settled money. Refunded states remain
 * "paid" for settlement purposes because the original charge succeeded.
 */
export const PAID_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  "paid",
  "partially_refunded",
  "refunded",
];

/**
 * Assignment-facing Paid/Unpaid projection. It is derived from the persisted
 * lifecycle status and never replaces it: `pending`, `failed`, and `cancelled`
 * are all reported as unpaid.
 */
export type PaymentSettlementStatus = "paid" | "unpaid";

export function isPaidPaymentStatus(status: PaymentStatus): boolean {
  return PAID_PAYMENT_STATUSES.includes(status);
}

export function toSettlementStatus(
  status: PaymentStatus,
): PaymentSettlementStatus {
  return isPaidPaymentStatus(status) ? "paid" : "unpaid";
}
