import type {
  CurrencyCode,
} from "../models/shared/money.js";
import type {
  PaymentMethod,
  PaymentStatus,
} from "../models/shared/enums.js";
import {
  toMoneyDto,
  type MoneyPresentationDto,
} from "../scheduling/schedulingDtos.js";
import type { PaymentRecord } from "./paymentRepository.js";
import {
  toSettlementStatus,
  type PaymentSettlementStatus,
} from "./paymentStates.js";

export interface PaymentDto {
  id: string;
  appointmentId: string;
  /** Booking reference; always the related appointment identifier. */
  bookingReference: string;
  patientId: string;
  operatorId: string;
  amountPoisha: number;
  amount: MoneyPresentationDto;
  currency: CurrencyCode;
  method: PaymentMethod;
  status: PaymentStatus;
  /** Assignment-facing Paid/Unpaid projection of `status`. */
  settlementStatus: PaymentSettlementStatus;
  tranId?: string;
  /** Gateway transaction identifier (`tranId`), or null when none exists. */
  transactionId: string | null;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
  paidAt?: string;
  failedAt?: string;
  refundedAmountPoisha: number;
  refundedAmount: MoneyPresentationDto;
  refundedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export function toPaymentDto(record: PaymentRecord): PaymentDto {
  return {
    id: record.id,
    appointmentId: record.appointmentId,
    bookingReference: record.appointmentId,
    patientId: record.patientId,
    operatorId: record.operatorId,
    amountPoisha: record.amountPoisha,
    amount: toMoneyDto(record.amountPoisha),
    currency: record.currency,
    method: record.method,
    status: record.status,
    settlementStatus: toSettlementStatus(record.status),
    ...(record.tranId !== undefined ? { tranId: record.tranId } : {}),
    transactionId: record.tranId ?? null,
    ...(record.stripeCheckoutSessionId !== undefined
      ? { stripeCheckoutSessionId: record.stripeCheckoutSessionId }
      : {}),
    ...(record.stripePaymentIntentId !== undefined
      ? { stripePaymentIntentId: record.stripePaymentIntentId }
      : {}),
    ...(record.paidAt ? { paidAt: record.paidAt.toISOString() } : {}),
    ...(record.failedAt ? { failedAt: record.failedAt.toISOString() } : {}),
    refundedAmountPoisha: record.refundedAmountPoisha,
    refundedAmount: toMoneyDto(record.refundedAmountPoisha),
    ...(record.refundedAt
      ? { refundedAt: record.refundedAt.toISOString() }
      : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export type AdminTransactionDto = PaymentDto;

/**
 * Admin transaction audit DTO. It reuses the safe payment presentation fields,
 * which already include the explicit transaction and booking identifiers. It
 * never includes provider secrets, card data, or raw gateway payloads.
 */
export function toAdminTransactionDto(
  record: PaymentRecord,
): AdminTransactionDto {
  return toPaymentDto(record);
}

export interface PaymentInitiationDto {
  payment: PaymentDto;
  checkout?: {
    provider: string;
    redirectUrl: string;
    sessionId?: string;
  };
  reused: boolean;
}
