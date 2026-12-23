import type { CurrencyCode } from "../models/shared/money.js";
import type { RefundStatus } from "../models/shared/enums.js";
import {
  toMoneyDto,
  type MoneyPresentationDto,
} from "../scheduling/schedulingDtos.js";
import type { RefundRecord } from "./refundRepository.js";

export interface RefundDto {
  id: string;
  paymentId: string;
  appointmentId: string;
  patientId: string;
  operatorId: string;
  amountPoisha: number;
  amount: MoneyPresentationDto;
  currency: CurrencyCode;
  reason?: string;
  idempotencyKey: string;
  status: RefundStatus;
  gatewayRefundId?: string;
  requestedBy?: string;
  processedBy?: string;
  processedAt?: string;
  completedAt?: string;
  failedAt?: string;
  lastReconciledAt?: string;
  providerFailureCode?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export function toRefundDto(record: RefundRecord): RefundDto {
  return {
    id: record.id,
    paymentId: record.paymentId,
    appointmentId: record.appointmentId,
    patientId: record.patientId,
    operatorId: record.operatorId,
    amountPoisha: record.amountPoisha,
    amount: toMoneyDto(record.amountPoisha),
    currency: record.currency,
    ...(record.reason !== undefined ? { reason: record.reason } : {}),
    idempotencyKey: record.idempotencyKey,
    status: record.status,
    ...(record.gatewayRefundId !== undefined
      ? { gatewayRefundId: record.gatewayRefundId }
      : {}),
    ...(record.requestedBy !== undefined
      ? { requestedBy: record.requestedBy }
      : {}),
    ...(record.processedBy !== undefined
      ? { processedBy: record.processedBy }
      : {}),
    ...(record.processedAt
      ? { processedAt: record.processedAt.toISOString() }
      : {}),
    ...(record.completedAt
      ? { completedAt: record.completedAt.toISOString() }
      : {}),
    ...(record.failedAt ? { failedAt: record.failedAt.toISOString() } : {}),
    ...(record.lastReconciledAt
      ? { lastReconciledAt: record.lastReconciledAt.toISOString() }
      : {}),
    ...(record.providerFailureCode !== undefined
      ? { providerFailureCode: record.providerFailureCode }
      : {}),
    ...(record.notes !== undefined ? { notes: record.notes } : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
