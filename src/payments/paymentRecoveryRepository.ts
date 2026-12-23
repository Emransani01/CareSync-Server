import type {
  PaymentRecoveryReason,
  PaymentRecoveryStatus,
} from "../models/PaymentRecovery.model.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export interface PaymentRecoveryRecord {
  id: string;
  dedupeKey: string;
  reason: PaymentRecoveryReason;
  status: PaymentRecoveryStatus;
  paymentId?: string;
  appointmentId?: string;
  patientId?: string;
  operatorId?: string;
  provider: string;
  providerEventId?: string;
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

export interface CreatePaymentRecoveryCommand {
  dedupeKey: string;
  reason: PaymentRecoveryReason;
  paymentId?: string;
  appointmentId?: string;
  patientId?: string;
  operatorId?: string;
  provider: string;
  providerEventId?: string;
  tranId?: string;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
  amountPoisha?: number;
  currency?: string;
  details?: string;
  /** entityId is filled with the generated recovery id by the repository. */
  audit: Omit<AuditLogInput, "entityId">;
}

export interface ListPaymentRecoveriesQuery {
  status?: PaymentRecoveryStatus;
  reason?: PaymentRecoveryReason;
  paymentId?: string;
  skip: number;
  limit: number;
}

export interface PaginatedPaymentRecoveries {
  items: PaymentRecoveryRecord[];
  totalItems: number;
}

export interface ResolvePaymentRecoveryCommand {
  recoveryId: string;
  nextStatus: "resolved" | "ignored";
  note?: string;
  resolvedBy: string;
  now: Date;
  audit: AuditLogInput;
}

/**
 * Persistence boundary for durable payment-recovery records. Creation is
 * idempotent by `dedupeKey`; resolution is a conditional open -> terminal
 * transition. Mutations append their audit entry atomically.
 */
export interface PaymentRecoveryRepository {
  createOrGet(
    command: CreatePaymentRecoveryCommand,
  ): Promise<PaymentRecoveryRecord>;
  findById(recoveryId: string): Promise<PaymentRecoveryRecord | null>;
  list(
    query: ListPaymentRecoveriesQuery,
  ): Promise<PaginatedPaymentRecoveries>;
  resolve(
    command: ResolvePaymentRecoveryCommand,
  ): Promise<PaymentRecoveryRecord | null>;
  /** Metadata-only audit append for read/administrative access. */
  appendAudit(audit: AuditLogInput): Promise<void>;
}
