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

/**
 * Returns the captured amount that has not yet been refunded. Non-settled
 * payments (pending, failed, cancelled) never contribute to this balance.
 */
export function getOutstandingCapturedAmountPoisha(payment: {
  status: PaymentStatus;
  amountPoisha: number;
  refundedAmountPoisha?: number;
}): number {
  if (!isPaidPaymentStatus(payment.status) || payment.status === "refunded") {
    return 0;
  }
  const refunded = Math.max(0, payment.refundedAmountPoisha ?? 0);
  return Math.max(0, payment.amountPoisha - refunded);
}

/** True when cancelling would leave captured patient money unrefunded. */
export function hasOutstandingCapturedBalance(payment: {
  status: PaymentStatus;
  amountPoisha: number;
  refundedAmountPoisha?: number;
}): boolean {
  return getOutstandingCapturedAmountPoisha(payment) > 0;
}
