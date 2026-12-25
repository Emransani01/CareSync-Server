import { Types } from "mongoose";

import type {
  ApplyGatewayVerificationCommand,
  ApplyGatewayVerificationResult,
  AttachStripeCheckoutSessionCommand,
  CollectPayAtClinicCommand,
  CollectPayAtClinicResult,
  InitiatePaymentCommand,
  InitiatePaymentResult,
  PaymentListQuery,
  PaymentListResult,
  PaymentRecord,
  PaymentRepository,
} from "../../src/payments/paymentRepository.js";
import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type { InMemorySchedulingRepository } from "./inMemorySchedulingRepository.js";

const PAID_STATUSES = ["paid", "partially_refunded", "refunded"] as const;

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function clonePayment(record: PaymentRecord): PaymentRecord {
  return {
    ...record,
    ...(record.paidAt ? { paidAt: new Date(record.paidAt) } : {}),
    ...(record.failedAt ? { failedAt: new Date(record.failedAt) } : {}),
    ...(record.refundedAt ? { refundedAt: new Date(record.refundedAt) } : {}),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

interface StoredIdempotency {
  key: string;
  requestHash: string;
  resourceId: string;
}

export class InMemoryPaymentRepository implements PaymentRepository {
  public readonly payments: PaymentRecord[] = [];
  public failNextAuditAppend = false;
  private readonly idempotency = new Map<string, StoredIdempotency>();
  private readonly scheduling: InMemorySchedulingRepository;
  private readonly now: () => Date;

  constructor(
    scheduling: InMemorySchedulingRepository,
    now: () => Date = () => new Date(),
  ) {
    this.scheduling = scheduling;
    this.now = now;
  }

  private idempotencyId(patientId: string, key: string): string {
    return `payment.initiate:${patientId}:${key}`;
  }

  private pushAudit(audit: AuditLogInput): void {
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic payment audit append failure.");
    }
    this.scheduling.audits.push({ ...audit });
  }

  async findPaymentById(paymentId: string): Promise<PaymentRecord | null> {
    const payment = this.payments.find((entry) => entry.id === paymentId);
    return payment ? clonePayment(payment) : null;
  }

  async findPaymentByTranId(tranId: string): Promise<PaymentRecord | null> {
    const payment = this.payments.find((entry) => entry.tranId === tranId);
    return payment ? clonePayment(payment) : null;
  }

  async findPaymentByStripeCheckoutSessionId(
    sessionId: string,
  ): Promise<PaymentRecord | null> {
    const payment = this.payments.find(
      (entry) => entry.stripeCheckoutSessionId === sessionId,
    );
    return payment ? clonePayment(payment) : null;
  }

  async findPaymentByStripePaymentIntentId(
    paymentIntentId: string,
  ): Promise<PaymentRecord | null> {
    const payment = this.payments.find(
      (entry) => entry.stripePaymentIntentId === paymentIntentId,
    );
    return payment ? clonePayment(payment) : null;
  }

  async findPaymentsByAppointmentId(
    appointmentId: string,
  ): Promise<PaymentRecord[]> {
    return this.payments
      .filter((entry) => entry.appointmentId === appointmentId)
      .sort(
        (left, right) =>
          left.createdAt.getTime() - right.createdAt.getTime() ||
          left.id.localeCompare(right.id),
      )
      .map(clonePayment);
  }

  async listPayments(query: PaymentListQuery): Promise<PaymentListResult> {
    const filtered = this.payments.filter((payment) => {
      if (query.patientId !== undefined && payment.patientId !== query.patientId) {
        return false;
      }
      if (query.status !== undefined && payment.status !== query.status) {
        return false;
      }
      if (
        query.createdFrom !== undefined &&
        payment.createdAt.getTime() < query.createdFrom.getTime()
      ) {
        return false;
      }
      if (
        query.createdToExclusive !== undefined &&
        payment.createdAt.getTime() >= query.createdToExclusive.getTime()
      ) {
        return false;
      }
      return true;
    });
    filtered.sort(
      (left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() ||
        right.id.localeCompare(left.id),
    );
    return {
      items: filtered
        .slice(query.skip, query.skip + query.limit)
        .map(clonePayment),
      totalItems: filtered.length,
    };
  }

  async initiatePayment(
    command: InitiatePaymentCommand,
  ): Promise<InitiatePaymentResult> {
    if (command.idempotency) {
      const existing = this.idempotency.get(
        this.idempotencyId(command.patientId, command.idempotency.key),
      );
      if (existing) {
        if (existing.requestHash !== command.idempotency.requestHash) {
          return { status: "idempotency-conflict" };
        }
        const replay = this.payments.find(
          (entry) => entry.id === existing.resourceId,
        );
        if (replay) {
          return { status: "idempotent-replay", payment: clonePayment(replay) };
        }
        return { status: "idempotency-conflict" };
      }
    }

    const existingPending = this.payments.find(
      (entry) =>
        entry.appointmentId === command.appointmentId &&
        entry.status === "pending",
    );
    if (existingPending) {
      if (command.idempotency) {
        this.idempotency.set(
          this.idempotencyId(command.patientId, command.idempotency.key),
          {
            key: command.idempotency.key,
            requestHash: command.idempotency.requestHash,
            resourceId: existingPending.id,
          },
        );
      }
      return { status: "reused", payment: clonePayment(existingPending) };
    }

    const existingPaid = this.payments.find(
      (entry) =>
        entry.appointmentId === command.appointmentId &&
        (PAID_STATUSES as readonly string[]).includes(entry.status),
    );
    if (existingPaid) {
      return { status: "already-paid", payment: clonePayment(existingPaid) };
    }

    const timestamp = this.now();
    const payment: PaymentRecord = {
      id: newId(),
      appointmentId: command.appointmentId,
      patientId: command.patientId,
      operatorId: command.operatorId,
      amountPoisha: command.amountPoisha,
      currency: command.currency,
      method: command.method,
      status: "pending",
      tranId: command.tranId,
      refundedAmountPoisha: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.pushAudit({ ...command.audit, entityId: payment.id });
    this.payments.push(payment);
    if (command.idempotency) {
      this.idempotency.set(
        this.idempotencyId(command.patientId, command.idempotency.key),
        {
          key: command.idempotency.key,
          requestHash: command.idempotency.requestHash,
          resourceId: payment.id,
        },
      );
    }
    return { status: "created", payment: clonePayment(payment) };
  }

  async attachStripeCheckoutSession(
    command: AttachStripeCheckoutSessionCommand,
  ): Promise<PaymentRecord | null> {
    const payment = this.payments.find(
      (entry) => entry.id === command.paymentId,
    );
    if (!payment) {
      return null;
    }
    if (
      payment.stripeCheckoutSessionId === undefined &&
      payment.status === "pending"
    ) {
      payment.stripeCheckoutSessionId = command.stripeCheckoutSessionId;
      payment.updatedAt = new Date(command.now);
    }
    return clonePayment(payment);
  }

  async applyGatewayVerification(
    command: ApplyGatewayVerificationCommand,
  ): Promise<ApplyGatewayVerificationResult> {
    const payment = this.payments.find(
      (entry) =>
        entry.id === command.paymentId && entry.tranId === command.tranId,
    );
    if (!payment) {
      return { status: "not-found" };
    }
    if (
      payment.appointmentId !== command.expectedAppointmentId ||
      payment.amountPoisha !== command.expectedAmountPoisha ||
      payment.currency !== command.expectedCurrency
    ) {
      return { status: "mismatch" };
    }
    if (
      command.stripeCheckoutSessionId !== undefined &&
      payment.stripeCheckoutSessionId !== undefined &&
      payment.stripeCheckoutSessionId !== command.stripeCheckoutSessionId
    ) {
      return { status: "mismatch" };
    }
    if (
      command.stripePaymentIntentId !== undefined &&
      payment.stripePaymentIntentId !== undefined &&
      payment.stripePaymentIntentId !== command.stripePaymentIntentId
    ) {
      return { status: "mismatch" };
    }
    let stripeIdentityChanged = false;
    if (
      command.stripeCheckoutSessionId !== undefined &&
      payment.stripeCheckoutSessionId === undefined
    ) {
      payment.stripeCheckoutSessionId = command.stripeCheckoutSessionId;
      stripeIdentityChanged = true;
    }
    if (
      command.stripePaymentIntentId !== undefined &&
      payment.stripePaymentIntentId === undefined
    ) {
      payment.stripePaymentIntentId = command.stripePaymentIntentId;
      stripeIdentityChanged = true;
    }
    if (stripeIdentityChanged) {
      payment.updatedAt = new Date(command.now);
    }

    if (command.outcome === "pending") {
      return { status: "pending", payment: clonePayment(payment) };
    }

    if (command.outcome === "paid") {
      if ((PAID_STATUSES as readonly string[]).includes(payment.status)) {
        return { status: "already-paid", payment: clonePayment(payment) };
      }
      if (payment.status === "failed" || payment.status === "cancelled") {
        return { status: "terminal-conflict", payment: clonePayment(payment) };
      }
      const otherPaid = this.payments.some(
        (entry) =>
          entry.appointmentId === payment.appointmentId &&
          entry.id !== payment.id &&
          (PAID_STATUSES as readonly string[]).includes(entry.status),
      );
      if (otherPaid) {
        return {
          status: "duplicate-paid-conflict",
          payment: clonePayment(payment),
        };
      }
      payment.status = "paid";
      payment.paidAt = new Date(command.paidAt ?? command.now);
      payment.updatedAt = new Date(command.now);
      this.pushAudit({ ...command.audits.paid, entityId: payment.id });
      return { status: "paid", payment: clonePayment(payment) };
    }

    if (command.outcome === "failed") {
      if (payment.status === "failed") {
        return { status: "already-failed", payment: clonePayment(payment) };
      }
      if (payment.status !== "pending") {
        return { status: "terminal-conflict", payment: clonePayment(payment) };
      }
      payment.status = "failed";
      payment.failedAt = new Date(command.now);
      payment.updatedAt = new Date(command.now);
      this.pushAudit({ ...command.audits.failed, entityId: payment.id });
      return { status: "failed", payment: clonePayment(payment) };
    }

    if (payment.status === "cancelled") {
      return { status: "already-cancelled", payment: clonePayment(payment) };
    }
    if (payment.status !== "pending") {
      return { status: "terminal-conflict", payment: clonePayment(payment) };
    }
    payment.status = "cancelled";
    payment.updatedAt = new Date(command.now);
    this.pushAudit({ ...command.audits.cancelled, entityId: payment.id });
    return { status: "cancelled", payment: clonePayment(payment) };
  }

  async collectPayAtClinicPayment(
    command: CollectPayAtClinicCommand,
  ): Promise<CollectPayAtClinicResult> {
    const existingPaid = this.payments.find(
      (entry) =>
        entry.appointmentId === command.appointmentId &&
        (PAID_STATUSES as readonly string[]).includes(entry.status),
    );
    if (existingPaid) {
      return existingPaid.method === "pay_at_clinic"
        ? { status: "already-collected", payment: clonePayment(existingPaid) }
        : { status: "other-payment-exists", payment: clonePayment(existingPaid) };
    }
    const timestamp = new Date(command.now);
    const payment: PaymentRecord = {
      id: newId(),
      appointmentId: command.appointmentId,
      patientId: command.patientId,
      operatorId: command.operatorId,
      amountPoisha: command.amountPoisha,
      currency: command.currency,
      method: "pay_at_clinic",
      status: "paid",
      paidAt: timestamp,
      refundedAmountPoisha: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.pushAudit({ ...command.audit, entityId: payment.id });
    this.payments.push(payment);
    return { status: "collected", payment: clonePayment(payment) };
  }

  async appendAudit(audit: AuditLogInput): Promise<void> {
    this.pushAudit(audit);
  }
}
