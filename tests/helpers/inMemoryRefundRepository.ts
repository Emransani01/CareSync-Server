import { Types } from "mongoose";

import type {
  CreateRefundCommand,
  CreateRefundResult,
  FinalizeRefundCommand,
  FinalizeRefundResult,
  RefundRecord,
  RefundRepository,
} from "../../src/refunds/refundRepository.js";
import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type { InMemoryPaymentRepository } from "./inMemoryPaymentRepository.js";
import type { InMemorySchedulingRepository } from "./inMemorySchedulingRepository.js";

const RESERVED_STATUSES = ["pending", "processing"] as const;

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneRefund(record: RefundRecord): RefundRecord {
  return {
    ...record,
    ...(record.processedAt ? { processedAt: new Date(record.processedAt) } : {}),
    ...(record.completedAt ? { completedAt: new Date(record.completedAt) } : {}),
    ...(record.failedAt ? { failedAt: new Date(record.failedAt) } : {}),
    ...(record.lastReconciledAt
      ? { lastReconciledAt: new Date(record.lastReconciledAt) }
      : {}),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

export class InMemoryRefundRepository implements RefundRepository {
  public readonly refunds: RefundRecord[] = [];
  public failNextAuditAppend = false;
  private readonly payments: InMemoryPaymentRepository;
  private readonly scheduling: InMemorySchedulingRepository;
  private readonly now: () => Date;

  constructor(
    payments: InMemoryPaymentRepository,
    scheduling: InMemorySchedulingRepository,
    now: () => Date = () => new Date(),
  ) {
    this.payments = payments;
    this.scheduling = scheduling;
    this.now = now;
  }

  private pushAudit(audit: AuditLogInput): void {
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic refund audit append failure.");
    }
    this.scheduling.audits.push({ ...audit });
  }

  async findRefundById(refundId: string): Promise<RefundRecord | null> {
    const refund = this.refunds.find((entry) => entry.id === refundId);
    return refund ? cloneRefund(refund) : null;
  }

  async findRefundByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<RefundRecord | null> {
    const refund = this.refunds.find(
      (entry) => entry.idempotencyKey === idempotencyKey,
    );
    return refund ? cloneRefund(refund) : null;
  }

  async findRefundsByPaymentId(paymentId: string): Promise<RefundRecord[]> {
    return this.refunds
      .filter((entry) => entry.paymentId === paymentId)
      .sort(
        (left, right) =>
          left.createdAt.getTime() - right.createdAt.getTime() ||
          left.id.localeCompare(right.id),
      )
      .map(cloneRefund);
  }

  async createRefund(
    command: CreateRefundCommand,
  ): Promise<CreateRefundResult> {
    if (!Number.isSafeInteger(command.amountPoisha) || command.amountPoisha <= 0) {
      return { status: "invalid-amount" };
    }
    const existing = this.refunds.find(
      (entry) => entry.idempotencyKey === command.idempotencyKey,
    );
    if (existing) {
      if (
        existing.paymentId !== command.paymentId ||
        existing.amountPoisha !== command.amountPoisha
      ) {
        return { status: "idempotency-conflict" };
      }
      return { status: "idempotent-replay", refund: cloneRefund(existing) };
    }

    const payment = this.payments.payments.find(
      (entry) => entry.id === command.paymentId,
    );
    if (!payment) {
      return { status: "payment-not-found" };
    }
    if (payment.status !== "paid" && payment.status !== "partially_refunded") {
      return { status: "payment-not-refundable" };
    }
    if (payment.currency !== "BDT") {
      return { status: "payment-not-refundable" };
    }
    const reserved = this.refunds
      .filter(
        (entry) =>
          entry.paymentId === payment.id &&
          (RESERVED_STATUSES as readonly string[]).includes(entry.status),
      )
      .reduce((total, entry) => total + entry.amountPoisha, 0);
    const available =
      payment.amountPoisha - payment.refundedAmountPoisha - reserved;
    if (command.amountPoisha > available) {
      return { status: "amount-exceeds-remaining" };
    }

    const timestamp = this.now();
    const refund: RefundRecord = {
      id: newId(),
      paymentId: payment.id,
      appointmentId: payment.appointmentId,
      patientId: payment.patientId,
      operatorId: payment.operatorId,
      amountPoisha: command.amountPoisha,
      currency: payment.currency,
      ...(command.reason !== undefined ? { reason: command.reason } : {}),
      idempotencyKey: command.idempotencyKey,
      status: "pending",
      requestedBy: command.requestedBy,
      ...(command.notes !== undefined ? { notes: command.notes } : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.pushAudit({ ...command.audit, entityId: refund.id });
    this.refunds.push(refund);
    return { status: "created", refund: cloneRefund(refund) };
  }

  async finalizeRefund(
    command: FinalizeRefundCommand,
  ): Promise<FinalizeRefundResult> {
    const refund = this.refunds.find((entry) => entry.id === command.refundId);
    if (!refund) {
      return { status: "not-found" };
    }

    if (command.outcome === "processing") {
      if (refund.status === "processing") {
        if (command.reconciledAt !== undefined) {
          refund.lastReconciledAt = new Date(command.reconciledAt);
        }
        return { status: "already-processing", refund: cloneRefund(refund) };
      }
      if (refund.status !== "pending") {
        return { status: "terminal-conflict", refund: cloneRefund(refund) };
      }
      this.pushAudit({ ...command.audits.processing, entityId: refund.id });
      refund.status = "processing";
      refund.processedBy = command.processedBy;
      refund.processedAt = new Date(command.now);
      if (command.gatewayRefundId !== undefined) {
        refund.gatewayRefundId = command.gatewayRefundId;
      }
      if (command.reconciledAt !== undefined) {
        refund.lastReconciledAt = new Date(command.reconciledAt);
      }
      refund.updatedAt = new Date(command.now);
      return { status: "processing", refund: cloneRefund(refund) };
    }

    if (command.outcome === "failed") {
      if (refund.status === "failed") {
        return { status: "already-failed", refund: cloneRefund(refund) };
      }
      if (refund.status !== "pending" && refund.status !== "processing") {
        return { status: "terminal-conflict", refund: cloneRefund(refund) };
      }
      this.pushAudit({ ...command.audits.failed, entityId: refund.id });
      refund.status = "failed";
      refund.processedBy = command.processedBy;
      refund.processedAt = new Date(command.now);
      refund.failedAt = new Date(command.now);
      refund.providerFailureCode = command.failureCode ?? "provider_failed";
      if (command.gatewayRefundId !== undefined) {
        refund.gatewayRefundId = command.gatewayRefundId;
      }
      if (command.reconciledAt !== undefined) {
        refund.lastReconciledAt = new Date(command.reconciledAt);
      }
      refund.updatedAt = new Date(command.now);
      return { status: "failed", refund: cloneRefund(refund) };
    }

    if (refund.status === "completed") {
      return { status: "already-completed", refund: cloneRefund(refund) };
    }
    if (refund.status === "failed" || refund.status === "cancelled") {
      return { status: "terminal-conflict", refund: cloneRefund(refund) };
    }

    const payment = this.payments.payments.find(
      (entry) => entry.id === refund.paymentId,
    );
    if (
      !payment ||
      (payment.status !== "paid" && payment.status !== "partially_refunded")
    ) {
      return { status: "limit-conflict", refund: cloneRefund(refund) };
    }
    const nextRefundedAmount =
      payment.refundedAmountPoisha + refund.amountPoisha;
    if (nextRefundedAmount > payment.amountPoisha) {
      return { status: "limit-conflict", refund: cloneRefund(refund) };
    }

    this.pushAudit({ ...command.audits.completed, entityId: refund.id });
    this.pushAudit({
      actorType: "user",
      actorId: command.processedBy,
      actorRole: "admin",
      action: "payment.refunded",
      entityType: "Payment",
      entityId: payment.id,
      redactedSummary: `Payment refunded; refundId=${refund.id}, amountPoisha=${refund.amountPoisha}, cumulativeRefundedPoisha=${nextRefundedAmount}`,
    });

    payment.refundedAmountPoisha = nextRefundedAmount;
    payment.refundedAt = new Date(command.now);
    payment.status =
      nextRefundedAmount === payment.amountPoisha
        ? "refunded"
        : "partially_refunded";
    payment.updatedAt = new Date(command.now);

    refund.status = "completed";
    refund.processedBy = command.processedBy;
    refund.processedAt = new Date(command.now);
    refund.completedAt = new Date(command.now);
    if (command.gatewayRefundId !== undefined) {
      refund.gatewayRefundId = command.gatewayRefundId;
    }
    if (command.reconciledAt !== undefined) {
      refund.lastReconciledAt = new Date(command.reconciledAt);
    }
    refund.updatedAt = new Date(command.now);
    return { status: "completed", refund: cloneRefund(refund) };
  }

  async appendAudit(audit: AuditLogInput): Promise<void> {
    this.pushAudit(audit);
  }
}
