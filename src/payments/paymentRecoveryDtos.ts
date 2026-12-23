import type { PaymentRecoveryRecord } from "./paymentRecoveryRepository.js";

export interface PaymentRecoveryDto {
  id: string;
  reason: PaymentRecoveryRecord["reason"];
  status: PaymentRecoveryRecord["status"];
  paymentId?: string;
  appointmentId?: string;
  tranId?: string;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
  amountPoisha?: number;
  currency?: string;
  details?: string;
  resolutionNote?: string;
  resolvedBy?: string;
  resolvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export function toPaymentRecoveryDto(
  record: PaymentRecoveryRecord,
): PaymentRecoveryDto {
  return {
    id: record.id,
    reason: record.reason,
    status: record.status,
    ...(record.paymentId !== undefined
      ? { paymentId: record.paymentId }
      : {}),
    ...(record.appointmentId !== undefined
      ? { appointmentId: record.appointmentId }
      : {}),
    ...(record.tranId !== undefined ? { tranId: record.tranId } : {}),
    ...(record.stripeCheckoutSessionId !== undefined
      ? { stripeCheckoutSessionId: record.stripeCheckoutSessionId }
      : {}),
    ...(record.stripePaymentIntentId !== undefined
      ? { stripePaymentIntentId: record.stripePaymentIntentId }
      : {}),
    ...(record.amountPoisha !== undefined
      ? { amountPoisha: record.amountPoisha }
      : {}),
    ...(record.currency !== undefined ? { currency: record.currency } : {}),
    ...(record.details !== undefined ? { details: record.details } : {}),
    ...(record.resolutionNote !== undefined
      ? { resolutionNote: record.resolutionNote }
      : {}),
    ...(record.resolvedBy !== undefined
      ? { resolvedBy: record.resolvedBy }
      : {}),
    ...(record.resolvedAt !== undefined
      ? { resolvedAt: record.resolvedAt }
      : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
