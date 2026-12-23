import type { CurrencyCode } from "../models/shared/money.js";
import type { RefundStatus } from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export type PendingRefundAudit = Omit<AuditLogInput, "entityId">;

export interface RefundRecord {
  id: string;
  paymentId: string;
  appointmentId: string;
  patientId: string;
  operatorId: string;
  amountPoisha: number;
  currency: CurrencyCode;
  reason?: string;
  idempotencyKey: string;
  status: RefundStatus;
  gatewayRefundId?: string;
  requestedBy?: string;
  processedBy?: string;
  processedAt?: Date;
  completedAt?: Date;
  failedAt?: Date;
  lastReconciledAt?: Date;
  providerFailureCode?: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateRefundCommand {
  paymentId: string;
  amountPoisha: number;
  reason?: string;
  notes?: string;
  idempotencyKey: string;
  requestedBy: string;
  now: Date;
  audit: PendingRefundAudit;
}

export type CreateRefundResult =
  | { status: "created"; refund: RefundRecord }
  | { status: "idempotent-replay"; refund: RefundRecord }
  | { status: "idempotency-conflict" }
  | { status: "payment-not-found" }
  | { status: "payment-not-refundable" }
  | { status: "amount-exceeds-remaining" }
  | { status: "invalid-amount" };

export type RefundFinalizeOutcome = "completed" | "failed" | "processing";

export interface FinalizeRefundCommand {
  refundId: string;
  outcome: RefundFinalizeOutcome;
  gatewayRefundId?: string;
  failureCode?: string;
  /** Set when the outcome came from provider reconciliation/replay. */
  reconciledAt?: Date;
  processedBy: string;
  now: Date;
  audits: {
    completed: PendingRefundAudit;
    failed: PendingRefundAudit;
    processing: PendingRefundAudit;
  };
}

export type FinalizeRefundResult =
  | { status: "completed"; refund: RefundRecord }
  | { status: "already-completed"; refund: RefundRecord }
  | { status: "failed"; refund: RefundRecord }
  | { status: "already-failed"; refund: RefundRecord }
  | { status: "processing"; refund: RefundRecord }
  | { status: "already-processing"; refund: RefundRecord }
  | { status: "terminal-conflict"; refund: RefundRecord }
  | { status: "limit-conflict"; refund: RefundRecord }
  | { status: "not-found" };

export interface RefundRepository {
  findRefundById(refundId: string): Promise<RefundRecord | null>;
  findRefundByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<RefundRecord | null>;
  findRefundsByPaymentId(paymentId: string): Promise<RefundRecord[]>;
  createRefund(command: CreateRefundCommand): Promise<CreateRefundResult>;
  finalizeRefund(
    command: FinalizeRefundCommand,
  ): Promise<FinalizeRefundResult>;
  appendAudit(audit: AuditLogInput): Promise<void>;
}
