import type { CurrencyCode } from "../models/shared/money.js";
import type { PaymentMethod, PaymentStatus } from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export type PendingPaymentAudit = Omit<AuditLogInput, "entityId">;

export interface PaymentRecord {
  id: string;
  appointmentId: string;
  patientId: string;
  operatorId: string;
  amountPoisha: number;
  currency: CurrencyCode;
  method: PaymentMethod;
  status: PaymentStatus;
  tranId?: string;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
  paidAt?: Date;
  failedAt?: Date;
  refundedAmountPoisha: number;
  refundedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type GatewayPaymentOutcome =
  | "pending"
  | "paid"
  | "failed"
  | "cancelled";

export interface PaymentIdempotency {
  key: string;
  requestHash: string;
}

export interface InitiatePaymentCommand {
  appointmentId: string;
  patientId: string;
  operatorId: string;
  amountPoisha: number;
  currency: CurrencyCode;
  method: PaymentMethod;
  tranId: string;
  now: Date;
  idempotency?: PaymentIdempotency;
  audit: PendingPaymentAudit;
}

export type InitiatePaymentResult =
  | { status: "created"; payment: PaymentRecord }
  | { status: "reused"; payment: PaymentRecord }
  | { status: "idempotent-replay"; payment: PaymentRecord }
  | { status: "already-paid"; payment: PaymentRecord }
  | { status: "idempotency-conflict" };

export interface AttachStripeCheckoutSessionCommand {
  paymentId: string;
  stripeCheckoutSessionId: string;
  now: Date;
}

export interface ApplyGatewayVerificationCommand {
  paymentId: string;
  tranId: string;
  expectedAppointmentId: string;
  expectedAmountPoisha: number;
  expectedCurrency: CurrencyCode;
  outcome: GatewayPaymentOutcome;
  paidAt?: Date;
  now: Date;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
  audits: {
    paid: PendingPaymentAudit;
    failed: PendingPaymentAudit;
    cancelled: PendingPaymentAudit;
  };
}

export type ApplyGatewayVerificationResult =
  | { status: "paid"; payment: PaymentRecord }
  | { status: "already-paid"; payment: PaymentRecord }
  | { status: "failed"; payment: PaymentRecord }
  | { status: "already-failed"; payment: PaymentRecord }
  | { status: "cancelled"; payment: PaymentRecord }
  | { status: "already-cancelled"; payment: PaymentRecord }
  | { status: "pending"; payment: PaymentRecord }
  | { status: "terminal-conflict"; payment: PaymentRecord }
  | { status: "duplicate-paid-conflict"; payment: PaymentRecord }
  | { status: "not-found" }
  | { status: "mismatch" };

export interface CollectPayAtClinicCommand {
  appointmentId: string;
  patientId: string;
  operatorId: string;
  amountPoisha: number;
  currency: CurrencyCode;
  now: Date;
  audit: PendingPaymentAudit;
}

export type CollectPayAtClinicResult =
  | { status: "collected"; payment: PaymentRecord }
  | { status: "already-collected"; payment: PaymentRecord }
  | { status: "other-payment-exists"; payment: PaymentRecord };

export interface PaymentListQuery {
  /** When supplied, restricts results to payments owned by this patient. */
  patientId?: string;
  status?: PaymentStatus;
  createdFrom?: Date;
  createdToExclusive?: Date;
  skip: number;
  limit: number;
}

export interface PaymentListResult {
  items: PaymentRecord[];
  totalItems: number;
}

export interface PaymentRepository {
  findPaymentById(paymentId: string): Promise<PaymentRecord | null>;
  findPaymentByTranId(tranId: string): Promise<PaymentRecord | null>;
  findPaymentByStripeCheckoutSessionId(
    sessionId: string,
  ): Promise<PaymentRecord | null>;
  findPaymentByStripePaymentIntentId(
    paymentIntentId: string,
  ): Promise<PaymentRecord | null>;
  findPaymentsByAppointmentId(
    appointmentId: string,
  ): Promise<PaymentRecord[]>;
  listPayments(query: PaymentListQuery): Promise<PaymentListResult>;
  initiatePayment(
    command: InitiatePaymentCommand,
  ): Promise<InitiatePaymentResult>;
  attachStripeCheckoutSession(
    command: AttachStripeCheckoutSessionCommand,
  ): Promise<PaymentRecord | null>;
  collectPayAtClinicPayment(
    command: CollectPayAtClinicCommand,
  ): Promise<CollectPayAtClinicResult>;
  applyGatewayVerification(
    command: ApplyGatewayVerificationCommand,
  ): Promise<ApplyGatewayVerificationResult>;
  appendAudit(audit: AuditLogInput): Promise<void>;
}
