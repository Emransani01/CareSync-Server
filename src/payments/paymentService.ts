import { randomBytes } from "node:crypto";

import { buildAuditSummary, hashRequestPayload } from "../audit/auditRedaction.js";
import type { AppointmentService } from "../appointments/appointmentService.js";
import type { AppointmentDto } from "../appointments/appointmentDtos.js";
import { appointmentHoldExpired } from "../appointments/appointmentErrors.js";
import type {
  AppointmentRecord,
  AppointmentRepository,
} from "../appointments/appointmentRepository.js";
import {
  CURRENCY_CODE,
  isValidPoisha,
} from "../models/shared/money.js";
import {
  isOnlinePaymentMethod,
} from "../models/shared/enums.js";
import {
  notifySafely,
  type NotificationSink,
} from "../notifications/notificationSink.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";
import { AppError } from "../utils/appError.js";
import { logger } from "../utils/logger.js";
import { parseWithZod } from "../utils/validation.js";
import { buildPaginationMetadata, computeSkip } from "../utils/pagination.js";
import { objectIdSchema } from "../validation/auth.schemas.js";
import {
  adminTransactionListQuerySchema,
  patientPaymentListQuerySchema,
  paymentInitiateSchema,
} from "../validation/payment.schemas.js";
import { zonedDayRange } from "../scheduling/time.js";
import {
  paymentAlreadyCompleted,
  paymentGatewayUnavailable,
  paymentIdempotencyConflict,
  paymentNotEligible,
  paymentNotFound,
  paymentVerificationFailed,
  paymentWebhookSignatureInvalid,
} from "./paymentErrors.js";
import { paymentNotReconcilable } from "./paymentRecoveryErrors.js";
import type { PaymentRecoveryRepository } from "./paymentRecoveryRepository.js";
import {
  toAdminTransactionDto,
  toPaymentDto,
  type AdminTransactionDto,
  type PaymentDto,
  type PaymentInitiationDto,
} from "./paymentDtos.js";
import {
  PaymentGatewayError,
  type GatewayRetrieveResult,
  type GatewayVerificationResult,
  type PaymentGateway,
} from "./paymentGateway.js";
import type { PaymentRecoveryReason } from "../models/PaymentRecovery.model.js";
import { isPaidPaymentStatus } from "./paymentStates.js";
import type {
  PaymentRecord,
  PaymentRepository,
} from "./paymentRepository.js";

export interface PaymentServiceDependencies {
  repository: PaymentRepository;
  appointmentRepository: Pick<AppointmentRepository, "findAppointmentById">;
  appointmentService: Pick<AppointmentService, "confirmAfterPayment">;
  gateway: PaymentGateway;
  recoveries: PaymentRecoveryRepository;
  notifier?: NotificationSink;
  now?: () => Date;
}

export type PaymentActorRole = "patient" | "operator";

export type ProviderCallbackOutcome =
  | "confirmed"
  | "paid_booking_not_confirmed"
  | "paid"
  | "failed"
  | "already-failed"
  | "cancelled"
  | "already-cancelled"
  | "pending"
  | "ignored_terminal_state"
  | "duplicate_paid_attempt";

export interface ProviderCallbackResult {
  payment: PaymentDto;
  appointment: AppointmentDto | null;
  outcome: ProviderCallbackOutcome;
  confirmationReason?: string;
  /** Durable recovery record opened for an unresolved financial discrepancy. */
  recoveryId?: string;
}

export type PaymentReconciliationOutcome =
  | "reconciled_paid"
  | "reconciled_failed"
  | "reconciled_cancelled"
  | "reconciled_pending"
  | "provider_not_found"
  | "manual_review";

export interface PaymentReconciliationResult {
  payment: PaymentDto;
  appointment: AppointmentDto | null;
  outcome: PaymentReconciliationOutcome;
  recoveryId?: string;
}

export type StripeWebhookOutcome =
  | ProviderCallbackOutcome
  | "ignored_event"
  | "ignored_unknown_payment";

export interface StripeWebhookResult {
  received: true;
  eventId: string;
  eventType: string;
  outcome: StripeWebhookOutcome;
  payment: PaymentDto | null;
  appointment: AppointmentDto | null;
  confirmationReason?: string;
  recoveryId?: string;
}

interface PaymentListPagination {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface AdminTransactionListResult {
  items: AdminTransactionDto[];
  pagination: PaymentListPagination;
}

export interface PatientPaymentListResult {
  items: PaymentDto[];
  pagination: PaymentListPagination;
}

const PAYMENT_INITIATE_SCOPE = "payment.initiate";
const STRIPE_PAYMENT_METHOD = "stripe" as const;

function normalizeId(value: string): string {
  return value.toLowerCase();
}

function generateTransactionId(): string {
  return `MN${randomBytes(16).toString("hex").toUpperCase()}`;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

export class PaymentService {
  private readonly repository: PaymentRepository;
  private readonly appointmentRepository: Pick<
    AppointmentRepository,
    "findAppointmentById"
  >;
  private readonly appointmentService: Pick<
    AppointmentService,
    "confirmAfterPayment"
  >;
  private readonly gateway: PaymentGateway;
  private readonly recoveries: PaymentRecoveryRepository;
  private readonly notifier: NotificationSink | undefined;
  private readonly now: () => Date;

  constructor(dependencies: PaymentServiceDependencies) {
    this.repository = dependencies.repository;
    this.appointmentRepository = dependencies.appointmentRepository;
    this.appointmentService = dependencies.appointmentService;
    this.gateway = dependencies.gateway;
    this.recoveries = dependencies.recoveries;
    this.notifier = dependencies.notifier;
    this.now = dependencies.now ?? (() => new Date());
  }

  /**
   * Opens (or reuses) a durable recovery record. It must succeed before the
   * caller returns a terminal HTTP 200 for an unresolved captured payment;
   * otherwise the error propagates so the provider retries the webhook.
   */
  private async openRecovery(input: {
    reason: PaymentRecoveryReason;
    dedupeKey: string;
    payment?: PaymentRecord;
    providerEventId?: string;
    tranId?: string;
    stripeCheckoutSessionId?: string;
    stripePaymentIntentId?: string;
    amountPoisha?: number;
    currency?: string;
    details: string;
  }): Promise<string> {
    const recovery = await this.recoveries.createOrGet({
      dedupeKey: input.dedupeKey,
      reason: input.reason,
      ...(input.payment
        ? {
            paymentId: input.payment.id,
            appointmentId: input.payment.appointmentId,
            patientId: input.payment.patientId,
            operatorId: input.payment.operatorId,
          }
        : {}),
      provider: this.gateway.provider,
      ...(input.providerEventId
        ? { providerEventId: input.providerEventId }
        : {}),
      ...(input.tranId ? { tranId: input.tranId } : {}),
      ...(input.stripeCheckoutSessionId
        ? { stripeCheckoutSessionId: input.stripeCheckoutSessionId }
        : {}),
      ...(input.stripePaymentIntentId
        ? { stripePaymentIntentId: input.stripePaymentIntentId }
        : {}),
      ...(input.amountPoisha !== undefined
        ? { amountPoisha: input.amountPoisha }
        : {}),
      ...(input.currency ? { currency: input.currency } : {}),
      details: input.details,
      audit: {
        actorType: "system",
        action: "payment.recovery.opened",
        entityType: "PaymentRecovery",
        redactedSummary: buildAuditSummary("Payment recovery opened", {
          reason: input.reason,
          ...(input.payment ? { paymentId: input.payment.id } : {}),
        }),
      },
    });
    return recovery.id;
  }

  private async notifyPayment(
    record: PaymentRecord,
    title: string,
    message: string,
  ): Promise<void> {
    await notifySafely(this.notifier, {
      userId: record.patientId,
      type: "payment",
      title,
      message,
      relatedEntityType: "Payment",
      relatedEntityId: record.id,
    });
  }

  private async safeAudit(audit: AuditLogInput): Promise<void> {
    try {
      await this.repository.appendAudit(audit);
    } catch (error) {
      logger.warn("Failed to append payment audit entry", {
        action: audit.action,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  private rejectionAudit(
    payment: PaymentRecord,
    reason: string,
  ): AuditLogInput {
    return {
      actorType: "system",
      action: "payment.verification_rejected",
      entityType: "Payment",
      entityId: payment.id,
      redactedSummary: buildAuditSummary("Payment verification rejected", {
        appointmentId: payment.appointmentId,
        reason,
      }),
    };
  }

  private async rejectVerification(
    payment: PaymentRecord,
    reason: string,
  ): Promise<never> {
    await this.safeAudit(this.rejectionAudit(payment, reason));
    throw paymentVerificationFailed();
  }

  private assertStoredPaymentConsistent(
    payment: PaymentRecord,
    appointment: AppointmentRecord,
  ): string | undefined {
    if (!payment.tranId) {
      return "missing_transaction_identity";
    }
    if (!isOnlinePaymentMethod(payment.method)) {
      return "payment_method_mismatch";
    }
    if (payment.currency !== CURRENCY_CODE) {
      return "stored_currency_invalid";
    }
    if (!isValidPoisha(payment.amountPoisha)) {
      return "stored_amount_invalid";
    }
    if (payment.amountPoisha !== appointment.consultationFeePoisha) {
      return "stored_amount_mismatch";
    }
    if (payment.appointmentId !== appointment.id) {
      return "booking_reference_mismatch";
    }
    if (payment.patientId !== appointment.patientId) {
      return "patient_reference_mismatch";
    }
    if (payment.operatorId !== appointment.operatorId) {
      return "operator_reference_mismatch";
    }
    return undefined;
  }

  private findVerificationMismatch(
    payment: PaymentRecord,
    appointment: AppointmentRecord,
    verification: Extract<GatewayVerificationResult, { valid: true }>,
  ): string | undefined {
    if (
      verification.status !== "pending" &&
      verification.status !== "paid" &&
      verification.status !== "failed" &&
      verification.status !== "cancelled"
    ) {
      return "gateway_status_invalid";
    }
    if (verification.transactionId !== payment.tranId) {
      return "transaction_identity_mismatch";
    }
    if (
      verification.bookingReference !== payment.appointmentId ||
      verification.bookingReference !== appointment.id
    ) {
      return "booking_reference_mismatch";
    }
    if (
      !isValidPoisha(verification.amountPoisha) ||
      verification.amountPoisha !== payment.amountPoisha ||
      verification.amountPoisha !== appointment.consultationFeePoisha
    ) {
      return "amount_mismatch";
    }
    if (
      verification.currency !== CURRENCY_CODE ||
      payment.currency !== CURRENCY_CODE
    ) {
      return "currency_mismatch";
    }
    if (
      verification.paidAt !== undefined &&
      (!(verification.paidAt instanceof Date) ||
        Number.isNaN(verification.paidAt.getTime()))
    ) {
      return "paid_at_invalid";
    }
    return undefined;
  }

  async initiatePayment(
    patientId: string,
    rawInput: unknown,
  ): Promise<PaymentInitiationDto> {
    const input = parseWithZod(paymentInitiateSchema, rawInput);
    const appointment = await this.appointmentRepository.findAppointmentById(
      input.appointmentId,
    );
    if (!appointment || appointment.patientId !== patientId) {
      throw paymentNotFound();
    }

    const now = this.now();
    if (appointment.status !== "pending" || appointment.holdExpiresAt === undefined) {
      throw paymentNotEligible();
    }
    if (appointment.holdExpiresAt.getTime() <= now.getTime()) {
      try {
        await this.appointmentService.confirmAfterPayment(appointment.id);
      } catch (error) {
        if (error instanceof AppError && error.code === "APPOINTMENT_HOLD_EXPIRED") {
          throw appointmentHoldExpired();
        }
        throw error;
      }
      throw appointmentHoldExpired();
    }
    if (!isValidPoisha(appointment.consultationFeePoisha)) {
      throw new AppError(
        500,
        "INTERNAL_SERVER_ERROR",
        "The appointment fee snapshot is invalid.",
      );
    }

    const idempotency = input.idempotencyKey
      ? {
          key: input.idempotencyKey,
          requestHash: hashRequestPayload({
            scope: PAYMENT_INITIATE_SCOPE,
            appointmentId: normalizeId(appointment.id),
            amountPoisha: appointment.consultationFeePoisha,
            currency: CURRENCY_CODE,
          }),
        }
      : undefined;

    const result = await this.repository.initiatePayment({
      appointmentId: appointment.id,
      patientId,
      operatorId: appointment.operatorId,
      amountPoisha: appointment.consultationFeePoisha,
      currency: CURRENCY_CODE,
      method: STRIPE_PAYMENT_METHOD,
      tranId: generateTransactionId(),
      now,
      ...(idempotency ? { idempotency } : {}),
      audit: {
        actorType: "user",
        actorId: patientId,
        actorRole: "patient",
        action: "payment.initiated",
        entityType: "Payment",
        redactedSummary: buildAuditSummary("Payment initiated", {
          appointmentId: appointment.id,
          amountPoisha: appointment.consultationFeePoisha,
          currency: CURRENCY_CODE,
          method: STRIPE_PAYMENT_METHOD,
        }),
      },
    });

    if (result.status === "idempotency-conflict") {
      throw paymentIdempotencyConflict();
    }
    if (result.status === "already-paid") {
      return {
        payment: toPaymentDto(result.payment),
        reused: true,
      };
    }

    const payment = result.payment;
    if (!payment.tranId) {
      throw paymentGatewayUnavailable();
    }

    let session;
    try {
      session = await this.gateway.createSession({
        paymentId: payment.id,
        transactionId: payment.tranId,
        bookingReference: payment.appointmentId,
        appointmentId: payment.appointmentId,
        amountPoisha: payment.amountPoisha,
        currency: payment.currency,
        method: STRIPE_PAYMENT_METHOD,
      });
    } catch (error) {
      await this.safeAudit({
        actorType: "system",
        action: "payment.initiation_failed",
        entityType: "Payment",
        entityId: payment.id,
        redactedSummary: buildAuditSummary("Payment initiation failed", {
          appointmentId: payment.appointmentId,
          reason: "gateway_error",
        }),
      });
      logger.warn("Stripe Checkout session creation failed", {
        paymentId: payment.id,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw paymentGatewayUnavailable();
    }
    if (
      !session ||
      session.transactionId !== payment.tranId ||
      typeof session.providerSessionId !== "string" ||
      session.providerSessionId.length === 0 ||
      !isHttpsUrl(session.redirectUrl)
    ) {
      await this.safeAudit({
        actorType: "system",
        action: "payment.initiation_failed",
        entityType: "Payment",
        entityId: payment.id,
        redactedSummary: buildAuditSummary("Payment initiation failed", {
          appointmentId: payment.appointmentId,
          reason: "invalid_gateway_session",
        }),
      });
      throw paymentGatewayUnavailable();
    }

    let storedPayment: PaymentRecord;
    try {
      const attached = await this.repository.attachStripeCheckoutSession({
        paymentId: payment.id,
        stripeCheckoutSessionId: session.providerSessionId,
        now: this.now(),
      });
      if (!attached) {
        throw paymentGatewayUnavailable();
      }
      if (attached.stripeCheckoutSessionId !== session.providerSessionId) {
        throw paymentGatewayUnavailable();
      }
      storedPayment = attached;
    } catch (error) {
      if (error instanceof AppError && error.code === "PAYMENT_GATEWAY_UNAVAILABLE") {
        throw error;
      }
      logger.warn("Failed to persist Stripe Checkout session identity", {
        paymentId: payment.id,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw paymentGatewayUnavailable();
    }

    return {
      payment: toPaymentDto(storedPayment),
      checkout: {
        provider: this.gateway.provider,
        redirectUrl: session.redirectUrl,
        sessionId: session.providerSessionId,
      },
      reused: result.status !== "created",
    };
  }

  async collectPayAtClinicPayment(
    operatorId: string,
    rawAppointmentId: unknown,
  ): Promise<{ payment: PaymentDto; collected: boolean }> {
    const appointmentId = parseWithZod(objectIdSchema, rawAppointmentId);
    const appointment = await this.appointmentRepository.findAppointmentById(
      appointmentId,
    );
    if (!appointment || appointment.operatorId !== operatorId) {
      throw paymentNotFound();
    }
    if (appointment.holdExpiresAt !== undefined) {
      throw paymentNotEligible(
        "Pay-at-Clinic collection can only be recorded for Pay-at-Clinic appointments.",
      );
    }
    if (appointment.status === "cancelled") {
      throw paymentNotEligible(
        "Pay-at-Clinic collection cannot be recorded for a cancelled appointment.",
      );
    }
    if (!isValidPoisha(appointment.consultationFeePoisha)) {
      throw new AppError(
        500,
        "INTERNAL_SERVER_ERROR",
        "The appointment fee snapshot is invalid.",
      );
    }
    const now = this.now();
    const result = await this.repository.collectPayAtClinicPayment({
      appointmentId: appointment.id,
      patientId: appointment.patientId,
      operatorId,
      amountPoisha: appointment.consultationFeePoisha,
      currency: CURRENCY_CODE,
      now,
      audit: {
        actorType: "user",
        actorId: operatorId,
        actorRole: "operator",
        action: "payment.pay_at_clinic_collected",
        entityType: "Payment",
        redactedSummary: buildAuditSummary("Pay-at-Clinic collection recorded", {
          appointmentId: appointment.id,
          amountPoisha: appointment.consultationFeePoisha,
          currency: CURRENCY_CODE,
          method: "pay_at_clinic",
        }),
      },
    });
    if (result.status === "other-payment-exists") {
      throw paymentAlreadyCompleted();
    }
    if (result.status === "collected") {
      await this.notifyPayment(
        result.payment,
        "Payment recorded",
        `Payment for appointment ${result.payment.appointmentId} was collected at the clinic.`,
      );
    }
    return {
      payment: toPaymentDto(result.payment),
      collected: result.status === "collected",
    };
  }

  async getPaymentForActor(
    actorId: string,
    role: PaymentActorRole,
    paymentId: string,
  ): Promise<PaymentDto> {
    const id = parseWithZod(objectIdSchema, paymentId);
    const payment = await this.repository.findPaymentById(id);
    if (!payment) {
      throw paymentNotFound();
    }
    const owns =
      role === "patient"
        ? payment.patientId === actorId
        : payment.operatorId === actorId;
    if (!owns) {
      throw paymentNotFound();
    }
    return toPaymentDto(payment);
  }

  /**
   * Processes a signed Stripe webhook. The raw body and signature are verified
   * by the gateway adapter; successful delivery of the event is idempotent
   * through the payment state machine and appointment confirmation logic.
   */
  async handleStripeWebhook(
    rawBody: Buffer | string,
    signature: string,
  ): Promise<StripeWebhookResult> {
    let event;
    try {
      event = this.gateway.constructWebhookEvent({ rawBody, signature });
    } catch (error) {
      logger.warn("Stripe webhook verification failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw paymentGatewayUnavailable();
    }

    if (!event.valid) {
      logger.warn("Stripe webhook rejected", {
        reason: event.reason ?? "invalid_webhook",
      });
      throw paymentWebhookSignatureInvalid();
    }

    if (!event.supported) {
      return {
        received: true,
        eventId: event.eventId,
        eventType: event.eventType,
        outcome: "ignored_event",
        payment: null,
        appointment: null,
      };
    }

    const verification = event.verification;
    let payment = await this.repository.findPaymentByTranId(
      verification.transactionId,
    );
    if (!payment && event.stripeCheckoutSessionId) {
      payment = await this.repository.findPaymentByStripeCheckoutSessionId(
        event.stripeCheckoutSessionId,
      );
    }
    if (!payment && event.stripePaymentIntentId) {
      payment = await this.repository.findPaymentByStripePaymentIntentId(
        event.stripePaymentIntentId,
      );
    }
    if (!payment) {
      // A verified paid event with no local payment is a potential captured
      // charge. Persist it durably before acknowledging so it can be
      // investigated; unrelated non-paid events remain log-only.
      const recoveryId =
        verification.status === "paid"
          ? await this.openRecovery({
              reason: "unknown_paid_event",
              dedupeKey: `unknown_paid_event:${event.eventId}`,
              providerEventId: event.eventId,
              ...(verification.transactionId
                ? { tranId: verification.transactionId }
                : {}),
              ...(event.stripeCheckoutSessionId
                ? { stripeCheckoutSessionId: event.stripeCheckoutSessionId }
                : {}),
              ...(event.stripePaymentIntentId
                ? { stripePaymentIntentId: event.stripePaymentIntentId }
                : {}),
              amountPoisha: verification.amountPoisha,
              currency: verification.currency,
              details:
                "A verified paid provider event referenced no local payment.",
            })
          : undefined;
      logger.warn("Stripe webhook referenced an unknown transaction", {
        eventId: event.eventId,
        eventType: event.eventType,
        reason: "unknown_transaction",
      });
      return {
        received: true,
        eventId: event.eventId,
        eventType: event.eventType,
        outcome: "ignored_unknown_payment",
        payment: null,
        appointment: null,
        ...(recoveryId ? { recoveryId } : {}),
      };
    }

    const appointment = await this.appointmentRepository.findAppointmentById(
      payment.appointmentId,
    );
    if (!appointment) {
      await this.rejectVerification(payment, "appointment_missing");
      throw paymentVerificationFailed();
    }

    const storedMismatch = this.assertStoredPaymentConsistent(
      payment,
      appointment,
    );
    if (storedMismatch) {
      await this.rejectVerification(payment, storedMismatch);
    }

    const verificationMismatch = this.findVerificationMismatch(
      payment,
      appointment,
      verification,
    );
    if (verificationMismatch) {
      await this.rejectVerification(payment, verificationMismatch);
    }

    const callback = await this.applyVerifiedPayment(
      payment,
      verification,
      {
        ...(event.stripeCheckoutSessionId
          ? { stripeCheckoutSessionId: event.stripeCheckoutSessionId }
          : {}),
        ...(event.stripePaymentIntentId
          ? { stripePaymentIntentId: event.stripePaymentIntentId }
          : {}),
      },
    );

    return {
      ...callback,
      received: true,
      eventId: event.eventId,
      eventType: event.eventType,
    };
  }

  /**
   * Reconciles a pending Stripe payment against the provider's authoritative
   * state. This is the missed-webhook recovery path; it is admin-triggered,
   * idempotent, and never trusts a client redirect or query parameter.
   */
  async reconcilePayment(
    actorId: string,
    rawPaymentId: unknown,
  ): Promise<PaymentReconciliationResult> {
    const paymentId = parseWithZod(objectIdSchema, rawPaymentId).toLowerCase();
    const payment = await this.repository.findPaymentById(paymentId);
    if (!payment) {
      throw paymentNotFound();
    }
    if (payment.method !== STRIPE_PAYMENT_METHOD) {
      await this.auditReconciliation(actorId, payment, "not_reconcilable", {
        reason: "payment_method",
      });
      throw paymentNotReconcilable(
        "Only online Stripe payments can be reconciled.",
      );
    }
    if (payment.status !== "pending") {
      await this.auditReconciliation(actorId, payment, "not_reconcilable", {
        reason: "payment_status",
      });
      throw paymentNotReconcilable();
    }
    const appointment = await this.appointmentRepository.findAppointmentById(
      payment.appointmentId,
    );
    if (!appointment) {
      throw paymentNotFound();
    }

    const storedMismatch = this.assertStoredPaymentConsistent(
      payment,
      appointment,
    );
    if (storedMismatch) {
      const result = await this.openManualReview(
        payment,
        `Stored payment inconsistency: ${storedMismatch}.`,
      );
      await this.auditReconciliation(actorId, payment, "manual_review", {
        reason: storedMismatch,
        ...(result.recoveryId ? { recoveryId: result.recoveryId } : {}),
      });
      return result;
    }

    if (!payment.stripeCheckoutSessionId && !payment.stripePaymentIntentId) {
      await this.auditReconciliation(actorId, payment, "not_reconcilable", {
        reason: "missing_provider_identity",
      });
      throw paymentNotReconcilable(
        "The payment has no provider session or payment intent identifier.",
      );
    }

    let retrieved: GatewayRetrieveResult;
    try {
      retrieved = payment.stripeCheckoutSessionId
        ? await this.gateway.retrieveSession(payment.stripeCheckoutSessionId)
        : await this.gateway.retrievePaymentIntent(
            payment.stripePaymentIntentId as string,
          );
    } catch (error) {
      if (error instanceof PaymentGatewayError) {
        await this.auditReconciliation(actorId, payment, "provider_error");
        throw paymentGatewayUnavailable();
      }
      throw error;
    }

    if (!retrieved.found) {
      // An existing local payment whose provider object is missing is an
      // ambiguous financial state: keep a durable manual-review record.
      const result = await this.openManualReview(
        payment,
        "The provider record for the stored payment could not be found.",
        {
          ...(payment.stripeCheckoutSessionId
            ? {
                stripeCheckoutSessionId: payment.stripeCheckoutSessionId,
              }
            : {}),
          ...(payment.stripePaymentIntentId
            ? { stripePaymentIntentId: payment.stripePaymentIntentId }
            : {}),
        },
        "provider_record_missing",
      );
      await this.auditReconciliation(
        actorId,
        payment,
        "provider_not_found",
        {
          ...(result.recoveryId ? { recoveryId: result.recoveryId } : {}),
        },
      );
      return { ...result, outcome: "provider_not_found" };
    }

    const provider = retrieved.payment;
    const mismatches: string[] = [];
    if (!provider.transactionId || provider.transactionId !== payment.tranId) {
      mismatches.push("transaction_identity");
    }
    if (
      !provider.bookingReference ||
      provider.bookingReference !== payment.appointmentId
    ) {
      mismatches.push("booking_reference");
    }
    if (
      provider.amountPoisha === undefined ||
      provider.amountPoisha !== payment.amountPoisha
    ) {
      mismatches.push("amount");
    }
    if (!provider.currency || provider.currency !== payment.currency) {
      mismatches.push("currency");
    }
    if (mismatches.length > 0) {
      const result = await this.openManualReview(
        payment,
        `Provider reconciliation mismatch: ${mismatches.join(", ")}.`,
        {
          ...(provider.stripeCheckoutSessionId
            ? { stripeCheckoutSessionId: provider.stripeCheckoutSessionId }
            : {}),
          ...(provider.stripePaymentIntentId
            ? { stripePaymentIntentId: provider.stripePaymentIntentId }
            : {}),
          ...(provider.amountPoisha !== undefined
            ? { amountPoisha: provider.amountPoisha }
            : {}),
          ...(provider.currency ? { currency: provider.currency } : {}),
        },
      );
      await this.auditReconciliation(
        actorId,
        payment,
        "manual_review",
        {
          reason: mismatches.join(","),
          ...(result.recoveryId ? { recoveryId: result.recoveryId } : {}),
        },
      );
      return result;
    }

    const callback = await this.applyVerifiedPayment(
      payment,
      {
        valid: true,
        transactionId: provider.transactionId!,
        bookingReference: provider.bookingReference!,
        amountPoisha: provider.amountPoisha!,
        currency: provider.currency!,
        status: provider.status,
        ...(provider.paidAt ? { paidAt: provider.paidAt } : {}),
        ...(provider.failureCode
          ? { failureCode: provider.failureCode }
          : {}),
      },
      {
        ...(provider.stripeCheckoutSessionId
          ? { stripeCheckoutSessionId: provider.stripeCheckoutSessionId }
          : {}),
        ...(provider.stripePaymentIntentId
          ? { stripePaymentIntentId: provider.stripePaymentIntentId }
          : {}),
      },
    );

    const outcome: PaymentReconciliationOutcome =
      callback.recoveryId !== undefined
        ? "manual_review"
        : callback.outcome === "confirmed" || callback.outcome === "paid"
          ? "reconciled_paid"
          : callback.outcome === "failed" ||
              callback.outcome === "already-failed"
            ? "reconciled_failed"
            : callback.outcome === "cancelled" ||
                callback.outcome === "already-cancelled"
              ? "reconciled_cancelled"
              : "reconciled_pending";

    await this.auditReconciliation(actorId, payment, outcome, {
      ...(callback.recoveryId ? { recoveryId: callback.recoveryId } : {}),
      ...(callback.confirmationReason
        ? { reason: callback.confirmationReason }
        : {}),
    });

    return {
      payment: callback.payment,
      appointment: callback.appointment,
      outcome,
      ...(callback.recoveryId ? { recoveryId: callback.recoveryId } : {}),
    };
  }

  /**
   * Metadata-only audit for every admin reconciliation attempt. It never
   * records provider payloads, secrets, or personal data.
   */
  private async auditReconciliation(
    actorId: string,
    payment: PaymentRecord,
    outcome: string,
    options: { reason?: string; recoveryId?: string } = {},
  ): Promise<void> {
    await this.repository.appendAudit({
      actorType: "user",
      actorId,
      actorRole: "admin",
      action: "payment.reconciled",
      entityType: "Payment",
      entityId: payment.id,
      redactedSummary: buildAuditSummary("Payment reconciliation", {
        appointmentId: payment.appointmentId,
        outcome,
        ...(options.recoveryId
          ? { recoveryId: options.recoveryId }
          : {}),
        ...(options.reason ? { reason: options.reason } : {}),
      }),
    });
  }

  private async openManualReview(
    payment: PaymentRecord,
    details: string,
    providerIds: {
      stripeCheckoutSessionId?: string;
      stripePaymentIntentId?: string;
      amountPoisha?: number;
      currency?: string;
    } = {},
    reason: PaymentRecoveryReason = "provider_identity_mismatch",
  ): Promise<PaymentReconciliationResult> {
    const recoveryId = await this.openRecovery({
      reason,
      dedupeKey: `provider_identity_mismatch:${payment.id}:${providerIds.stripeCheckoutSessionId ?? providerIds.stripePaymentIntentId ?? "none"}`,
      payment,
      ...providerIds,
      details,
    });
    return {
      payment: toPaymentDto(payment),
      appointment: null,
      outcome: "manual_review",
      recoveryId,
    };
  }

  private async applyVerifiedPayment(
    payment: PaymentRecord,
    verification: Extract<GatewayVerificationResult, { valid: true }>,
    stripeIds: {
      stripeCheckoutSessionId?: string;
      stripePaymentIntentId?: string;
    },
  ): Promise<ProviderCallbackResult> {
    const now = this.now();
    const result = await this.repository.applyGatewayVerification({
      paymentId: payment.id,
      tranId: verification.transactionId,
      expectedAppointmentId: payment.appointmentId,
      expectedAmountPoisha: payment.amountPoisha,
      expectedCurrency: payment.currency,
      outcome: verification.status,
      ...(verification.status === "paid"
        ? { paidAt: verification.paidAt ?? now }
        : {}),
      now,
      ...stripeIds,
      audits: {
        paid: {
          actorType: "system",
          action: "payment.paid",
          entityType: "Payment",
          redactedSummary: buildAuditSummary(
            "Payment verified and recorded as paid",
            {
              appointmentId: payment.appointmentId,
              amountPoisha: payment.amountPoisha,
              currency: payment.currency,
            },
          ),
        },
        failed: {
          actorType: "system",
          action: "payment.failed",
          entityType: "Payment",
          redactedSummary: buildAuditSummary(
            "Payment provider reported a failed transaction",
            {
              appointmentId: payment.appointmentId,
              reason: verification.failureCode ?? "provider_failed",
            },
          ),
        },
        cancelled: {
          actorType: "system",
          action: "payment.cancelled",
          entityType: "Payment",
          redactedSummary: buildAuditSummary(
            "Payment provider reported a cancelled transaction",
            { appointmentId: payment.appointmentId },
          ),
        },
      },
    });

    switch (result.status) {
      case "not-found":
        throw paymentVerificationFailed();
      case "mismatch":
        await this.rejectVerification(payment, "stored_payment_mismatch");
        throw paymentVerificationFailed();
      case "pending":
        return {
          payment: toPaymentDto(result.payment),
          appointment: null,
          outcome: "pending",
        };
      case "failed":
        await this.notifyPayment(
          result.payment,
          "Payment failed",
          `Payment for appointment ${result.payment.appointmentId} failed.`,
        );
        return {
          payment: toPaymentDto(result.payment),
          appointment: null,
          outcome: "failed",
        };
      case "already-failed":
        return {
          payment: toPaymentDto(result.payment),
          appointment: null,
          outcome: "already-failed",
        };
      case "cancelled":
        await this.notifyPayment(
          result.payment,
          "Payment cancelled",
          `Payment for appointment ${result.payment.appointmentId} was cancelled.`,
        );
        return {
          payment: toPaymentDto(result.payment),
          appointment: null,
          outcome: "cancelled",
        };
      case "already-cancelled":
        return {
          payment: toPaymentDto(result.payment),
          appointment: null,
          outcome: "already-cancelled",
        };
      case "terminal-conflict": {
        // A paid event for an already failed/cancelled payment could mean
        // captured funds (P3-RISK-002). Record it before acknowledging.
        const recoveryId =
          verification.status === "paid"
            ? await this.openRecovery({
                reason: "paid_after_terminal_state",
                dedupeKey: `paid_after_terminal_state:${result.payment.id}`,
                payment: result.payment,
                ...(result.payment.tranId
                  ? { tranId: result.payment.tranId }
                  : {}),
                ...stripeIds,
                amountPoisha: verification.amountPoisha,
                currency: verification.currency,
                details:
                  "A paid provider event arrived for a payment already in a terminal failed/cancelled state.",
              })
            : undefined;
        await this.safeAudit(
          this.rejectionAudit(payment, "terminal_status_conflict"),
        );
        return {
          payment: toPaymentDto(result.payment),
          appointment: null,
          outcome: "ignored_terminal_state",
          ...(recoveryId ? { recoveryId } : {}),
        };
      }
      case "duplicate-paid-conflict": {
        // The provider captured this charge but another payment for the same
        // appointment is already paid. Keep the discrepancy durable (PAY-003).
        const recoveryId = await this.openRecovery({
          reason: "duplicate_capture",
          dedupeKey: `duplicate_capture:${result.payment.id}`,
          payment: result.payment,
          ...(result.payment.tranId
            ? { tranId: result.payment.tranId }
            : {}),
          ...stripeIds,
          amountPoisha: verification.amountPoisha,
          currency: verification.currency,
          details:
            "A second captured payment was received for an appointment that already has a paid payment.",
        });
        await this.safeAudit(
          this.rejectionAudit(payment, "duplicate_paid_attempt"),
        );
        return {
          payment: toPaymentDto(result.payment),
          appointment: null,
          outcome: "duplicate_paid_attempt",
          recoveryId,
        };
      }
      case "paid":
      case "already-paid": {
        try {
          const appointmentDto =
            await this.appointmentService.confirmAfterPayment(payment.appointmentId);
          if (result.status === "paid") {
            await this.notifyPayment(
              result.payment,
              "Payment received",
              `Payment for appointment ${result.payment.appointmentId} was verified.`,
            );
          }
          return {
            payment: toPaymentDto(result.payment),
            appointment: appointmentDto,
            outcome: "confirmed",
          };
        } catch (error) {
          if (error instanceof AppError) {
            // Captured money against a booking that cannot be confirmed must
            // never be silently dropped. Refund execution is intentionally
            // deferred to the refund-reconciliation phase; this durable record
            // routes it to manual recovery.
            const recoveryId = await this.openRecovery({
              reason: "late_paid_booking_not_confirmed",
              dedupeKey: `late_paid_booking_not_confirmed:${result.payment.id}`,
              payment: result.payment,
              ...(result.payment.tranId
                ? { tranId: result.payment.tranId }
                : {}),
              ...stripeIds,
              amountPoisha: verification.amountPoisha,
              currency: verification.currency,
              details: `Payment was captured but the booking could not be confirmed (${error.code}).`,
            });
            await this.safeAudit({
              actorType: "system",
              action: "payment.booking_confirmation_failed",
              entityType: "Payment",
              entityId: result.payment.id,
              redactedSummary: buildAuditSummary(
                "Paid booking could not be confirmed",
                {
                  appointmentId: result.payment.appointmentId,
                  reason: error.code,
                },
              ),
            });
            if (result.status === "paid") {
              await this.notifyPayment(
                result.payment,
                "Payment received; booking not confirmed",
                `Payment for appointment ${result.payment.appointmentId} was verified, but the booking could not be confirmed.`,
              );
            }
            return {
              payment: toPaymentDto(result.payment),
              appointment: null,
              outcome: "paid_booking_not_confirmed",
              confirmationReason: error.code,
              recoveryId,
            };
          }
          throw error;
        }
      }
    }
  }

  /**
   * Patient-only payment history. The patient identity comes exclusively from
   * the authenticated actor; the repository query is scoped to that patient
   * before newest-first pagination is applied.
   */
  async listPatientPayments(
    patientId: string,
    rawQuery: unknown,
  ): Promise<PatientPaymentListResult> {
    const ownerId = parseWithZod(objectIdSchema, patientId);
    const query = parseWithZod(
      patientPaymentListQuerySchema,
      rawQuery ?? {},
    );
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listPayments({
      patientId: ownerId,
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toPaymentDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async listPaymentsForAppointment(
    actorId: string,
    role: PaymentActorRole,
    appointmentId: string,
  ): Promise<PaymentDto[]> {
    const id = parseWithZod(objectIdSchema, appointmentId);
    const payments = await this.repository.findPaymentsByAppointmentId(id);
    return payments
      .filter((payment) =>
        role === "patient"
          ? payment.patientId === actorId
          : payment.operatorId === actorId,
      )
      .map(toPaymentDto);
  }

  async hasPaidPayment(appointmentId: string): Promise<boolean> {
    const id = parseWithZod(objectIdSchema, appointmentId);
    const payments = await this.repository.findPaymentsByAppointmentId(id);
    return payments.some((payment) => isPaidPaymentStatus(payment.status));
  }

  /**
   * Admin-only platform-wide payment transaction listing. Supports status and
   * inclusive Dhaka calendar-date filters on `createdAt`, with deterministic
   * newest-first pagination. No provider secrets or raw payloads are returned.
   */
  async listAdminTransactions(
    rawQuery: unknown,
  ): Promise<AdminTransactionListResult> {
    const query = parseWithZod(
      adminTransactionListQuerySchema,
      rawQuery ?? {},
    );
    const skip = computeSkip(query.page, query.limit);
    const fromRange = query.from ? zonedDayRange(query.from) : undefined;
    const toRange = query.to ? zonedDayRange(query.to) : undefined;
    const result = await this.repository.listPayments({
      ...(query.status !== undefined ? { status: query.status } : {}),
      ...(fromRange ? { createdFrom: fromRange.start } : {}),
      ...(toRange ? { createdToExclusive: toRange.end } : {}),
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toAdminTransactionDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }
}
