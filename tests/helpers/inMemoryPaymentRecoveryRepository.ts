import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type {
  CreatePaymentRecoveryCommand,
  ListPaymentRecoveriesQuery,
  PaymentRecoveryRecord,
  PaymentRecoveryRepository,
  ResolvePaymentRecoveryCommand,
} from "../../src/payments/paymentRecoveryRepository.js";

function cloneRecord(record: PaymentRecoveryRecord): PaymentRecoveryRecord {
  return {
    ...record,
    ...(record.resolvedAt
      ? { resolvedAt: new Date(record.resolvedAt) }
      : {}),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

/**
 * In-memory payment recovery persistence for unit and HTTP tests.
 * Idempotent by dedupeKey and conditional on the open status, mirroring the
 * Mongoose implementation without a database.
 */
export class InMemoryPaymentRecoveryRepository
  implements PaymentRecoveryRepository
{
  public readonly records: PaymentRecoveryRecord[] = [];
  public readonly audits: AuditLogInput[] = [];
  public failNextCreate = false;

  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  async createOrGet(
    command: CreatePaymentRecoveryCommand,
  ): Promise<PaymentRecoveryRecord> {
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error("Synthetic recovery persistence failure");
    }
    const existing = this.records.find(
      (record) => record.dedupeKey === command.dedupeKey,
    );
    if (existing) {
      return cloneRecord(existing);
    }
    const timestamp = this.now();
    const record: PaymentRecoveryRecord = {
      id: new Types.ObjectId().toHexString(),
      dedupeKey: command.dedupeKey,
      reason: command.reason,
      status: "open",
      ...(command.paymentId !== undefined
        ? { paymentId: command.paymentId }
        : {}),
      ...(command.appointmentId !== undefined
        ? { appointmentId: command.appointmentId }
        : {}),
      ...(command.patientId !== undefined
        ? { patientId: command.patientId }
        : {}),
      ...(command.operatorId !== undefined
        ? { operatorId: command.operatorId }
        : {}),
      provider: command.provider,
      ...(command.providerEventId !== undefined
        ? { providerEventId: command.providerEventId }
        : {}),
      ...(command.tranId !== undefined ? { tranId: command.tranId } : {}),
      ...(command.stripeCheckoutSessionId !== undefined
        ? { stripeCheckoutSessionId: command.stripeCheckoutSessionId }
        : {}),
      ...(command.stripePaymentIntentId !== undefined
        ? { stripePaymentIntentId: command.stripePaymentIntentId }
        : {}),
      ...(command.amountPoisha !== undefined
        ? { amountPoisha: command.amountPoisha }
        : {}),
      ...(command.currency !== undefined
        ? { currency: command.currency }
        : {}),
      ...(command.details !== undefined
        ? { details: command.details }
        : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.records.push(record);
    this.audits.push({ ...command.audit, entityId: record.id });
    return cloneRecord(record);
  }

  async appendAudit(audit: AuditLogInput): Promise<void> {
    this.audits.push({ ...audit });
  }

  async findById(recoveryId: string): Promise<PaymentRecoveryRecord | null> {
    const record = this.records.find((item) => item.id === recoveryId);
    return record ? cloneRecord(record) : null;
  }

  async list(query: ListPaymentRecoveriesQuery) {
    const filtered = this.records
      .filter((record) => {
        if (query.status !== undefined && record.status !== query.status) {
          return false;
        }
        if (query.reason !== undefined && record.reason !== query.reason) {
          return false;
        }
        if (
          query.paymentId !== undefined &&
          record.paymentId !== query.paymentId
        ) {
          return false;
        }
        return true;
      })
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      );
    return {
      items: filtered
        .slice(query.skip, query.skip + query.limit)
        .map(cloneRecord),
      totalItems: filtered.length,
    };
  }

  async resolve(
    command: ResolvePaymentRecoveryCommand,
  ): Promise<PaymentRecoveryRecord | null> {
    const record = this.records.find(
      (item) => item.id === command.recoveryId && item.status === "open",
    );
    if (!record) {
      return null;
    }
    record.status = command.nextStatus;
    if (command.note !== undefined) {
      record.resolutionNote = command.note;
    }
    record.resolvedBy = command.resolvedBy;
    record.resolvedAt = command.now;
    record.updatedAt = this.now();
    this.audits.push({ ...command.audit });
    return cloneRecord(record);
  }
}
