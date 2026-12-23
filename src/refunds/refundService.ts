import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { PaymentRepository } from "../payments/paymentRepository.js";
import { CURRENCY_CODE, isValidPoisha } from "../models/shared/money.js";
import {
  notifySafely,
  type NotificationSink,
} from "../notifications/notificationSink.js";
import type { ScheduleLockService } from "../scheduling/scheduleLockService.js";
import { logger } from "../utils/logger.js";
import { parseWithZod } from "../utils/validation.js";
import { objectIdSchema } from "../validation/auth.schemas.js";
import { refundCreateSchema } from "../validation/refund.schemas.js";
import {
  refundAmountExceedsRemaining,
  refundIdempotencyConflict,
  refundInvalidAmount,
  refundNotFound,
  refundPaymentNotRefundable,
  refundProviderFailed,
} from "./refundErrors.js";
import { toRefundDto, type RefundDto } from "./refundDtos.js";
import type { RefundGateway } from "./refundGateway.js";
import type {
  PendingRefundAudit,
  RefundRecord,
  RefundRepository,
} from "./refundRepository.js";

export interface RefundServiceDependencies {
  repository: RefundRepository;
  paymentRepository: Pick<PaymentRepository, "findPaymentById">;
  lockService: Pick<ScheduleLockService, "acquireLease" | "releaseLease">;
  gateway: RefundGateway;
  notifier?: NotificationSink;
  now?: () => Date;
}

export type RefundProviderOutcome =
  | "completed"
  | "processing"
  | "replayed";

export interface RefundCreationResult {
  refund: RefundDto;
  providerStatus: RefundProviderOutcome;
}

export type RefundReconciliationOutcome =
  | "completed"
  | "failed"
  | "pending"
  | "provider_not_found"
  | "mismatch"
  | "terminal"
  | "no_provider_identity"
  | "resumed";

export interface RefundReconciliationResult {
  refund: RefundDto;
  outcome: RefundReconciliationOutcome;
}

function normalizeId(value: string): string {
  return value.toLowerCase();
}

export class RefundService {
  private readonly repository: RefundRepository;
  private readonly paymentRepository: Pick<PaymentRepository, "findPaymentById">;
  private readonly lockService: Pick<
    ScheduleLockService,
    "acquireLease" | "releaseLease"
  >;
  private readonly gateway: RefundGateway;
  private readonly notifier: NotificationSink | undefined;
  private readonly now: () => Date;

  constructor(dependencies: RefundServiceDependencies) {
    this.repository = dependencies.repository;
    this.paymentRepository = dependencies.paymentRepository;
    this.lockService = dependencies.lockService;
    this.gateway = dependencies.gateway;
    this.notifier = dependencies.notifier;
    this.now = dependencies.now ?? (() => new Date());
  }

  private async withOperatorLock<T>(
    operatorId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const lease = await this.lockService.acquireLease(operatorId);
    try {
      return await operation();
    } finally {
      try {
        await this.lockService.releaseLease(operatorId, lease.ownerToken);
      } catch (error) {
        logger.warn("Failed to release operator schedule lock", {
          operatorId,
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      }
    }
  }

  private requestedAudit(
    paymentId: string,
    amountPoisha: number,
  ): PendingRefundAudit {
    return {
      actorType: "user",
      action: "refund.requested",
      entityType: "Refund",
      redactedSummary: buildAuditSummary("Refund requested", {
        paymentId,
        amountPoisha,
        currency: CURRENCY_CODE,
      }),
    };
  }

  private completedAudit(
    refund: RefundRecord,
    adminId: string,
  ): PendingRefundAudit {
    return {
      actorType: "user",
      actorId: adminId,
      actorRole: "admin",
      action: "refund.completed",
      entityType: "Refund",
      redactedSummary: buildAuditSummary("Refund completed", {
        paymentId: refund.paymentId,
        amountPoisha: refund.amountPoisha,
        currency: refund.currency,
      }),
    };
  }

  private failedAudit(
    refund: RefundRecord,
    adminId: string,
    failureCode: string,
  ): PendingRefundAudit {
    return {
      actorType: "user",
      actorId: adminId,
      actorRole: "admin",
      action: "refund.failed",
      entityType: "Refund",
      redactedSummary: buildAuditSummary("Refund failed", {
        paymentId: refund.paymentId,
        amountPoisha: refund.amountPoisha,
        reason: failureCode,
      }),
    };
  }

  private processingAudit(
    refund: RefundRecord,
    adminId: string,
  ): PendingRefundAudit {
    return {
      actorType: "user",
      actorId: adminId,
      actorRole: "admin",
      action: "refund.processing",
      entityType: "Refund",
      redactedSummary: buildAuditSummary("Refund processing", {
        paymentId: refund.paymentId,
        amountPoisha: refund.amountPoisha,
      }),
    };
  }

  async createRefund(
    adminId: string,
    rawInput: unknown,
  ): Promise<RefundCreationResult> {
    const input = parseWithZod(refundCreateSchema, rawInput);

    const existing = await this.repository.findRefundByIdempotencyKey(
      input.idempotencyKey,
    );
    if (existing) {
      if (
        existing.paymentId !== normalizeId(input.paymentId) ||
        existing.amountPoisha !== input.amountPoisha
      ) {
        throw refundIdempotencyConflict();
      }
      // Unfinished refunds resume provider work instead of pretending the
      // stored non-terminal state is a completed replay (PAY-004).
      return this.resumeUnfinishedRefund(adminId, existing);
    }

    const payment = await this.paymentRepository.findPaymentById(
      input.paymentId,
    );
    if (!payment) {
      throw refundNotFound();
    }
    if (
      payment.status !== "paid" &&
      payment.status !== "partially_refunded"
    ) {
      throw refundPaymentNotRefundable();
    }
    if (
      payment.currency !== CURRENCY_CODE ||
      !payment.tranId ||
      !isValidPoisha(payment.amountPoisha) ||
      payment.amountPoisha <= 0
    ) {
      throw refundPaymentNotRefundable();
    }
    if (!isValidPoisha(input.amountPoisha) || input.amountPoisha <= 0) {
      throw refundInvalidAmount();
    }

    return this.withOperatorLock(payment.operatorId, async () => {
      const now = this.now();
      const created = await this.repository.createRefund({
        paymentId: payment.id,
        amountPoisha: input.amountPoisha,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        idempotencyKey: input.idempotencyKey,
        requestedBy: adminId,
        now,
        audit: {
          ...this.requestedAudit(payment.id, input.amountPoisha),
          actorId: adminId,
          actorRole: "admin",
        },
      });

      switch (created.status) {
        case "idempotency-conflict":
          throw refundIdempotencyConflict();
        case "payment-not-found":
          throw refundNotFound();
        case "payment-not-refundable":
          throw refundPaymentNotRefundable();
        case "amount-exceeds-remaining":
          throw refundAmountExceedsRemaining();
        case "invalid-amount":
          throw refundInvalidAmount();
        case "idempotent-replay":
          return {
            refund: toRefundDto(created.refund),
            providerStatus: "replayed",
          };
        case "created":
          break;
      }

      const refund = created.refund;
      const providerResult = await this.requestProviderRefund(
        adminId,
        payment,
        refund,
      );

      return this.applyProviderResult(adminId, refund, providerResult);
    });
  }

  /**
   * Calls the provider to create the refund for a ledger entry. It uses the
   * ledger id as the provider idempotency key, so a retry can never create a
   * second refund for the same entry.
   */
  private async requestProviderRefund(
    adminId: string,
    payment: { tranId?: string; stripePaymentIntentId?: string },
    refund: RefundRecord,
  ): Promise<Awaited<ReturnType<RefundGateway["createRefund"]>>> {
    if (!payment.tranId) {
      throw refundPaymentNotRefundable();
    }
    try {
      return await this.gateway.createRefund({
        refundId: refund.id,
        paymentTransactionId: payment.tranId,
        ...(payment.stripePaymentIntentId
          ? { paymentIntentId: payment.stripePaymentIntentId }
          : {}),
        amountPoisha: refund.amountPoisha,
        currency: refund.currency,
      });
    } catch (error) {
      await this.repository.finalizeRefund({
        refundId: refund.id,
        outcome: "failed",
        failureCode: "gateway_error",
        processedBy: adminId,
        now: this.now(),
        audits: {
          completed: this.completedAudit(refund, adminId),
          failed: this.failedAudit(refund, adminId, "gateway_error"),
          processing: this.processingAudit(refund, adminId),
        },
      });
      logger.warn("Refund gateway failed", {
        refundId: refund.id,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw refundProviderFailed();
    }
  }

  /**
   * Applies an authoritative provider outcome to the ledger and Payment.
   * Extracted so normal creation, replay resumption, and admin reconciliation
   * share exactly one finalization path.
   */
  private async applyProviderResult(
    adminId: string,
    refund: RefundRecord,
    providerResult: Awaited<ReturnType<RefundGateway["createRefund"]>>,
    reconciledAt?: Date,
    reconciliation = false,
  ): Promise<RefundCreationResult> {
    if (providerResult.status === "completed") {
        const finalized = await this.repository.finalizeRefund({
          refundId: refund.id,
          outcome: "completed",
          ...(reconciledAt ? { reconciledAt } : {}),
          ...(providerResult.gatewayRefundId
            ? { gatewayRefundId: providerResult.gatewayRefundId }
            : {}),
          processedBy: adminId,
          now: this.now(),
          audits: {
            completed: this.completedAudit(refund, adminId),
            failed: this.failedAudit(refund, adminId, "provider_failed"),
            processing: this.processingAudit(refund, adminId),
          },
        });
        switch (finalized.status) {
          case "not-found":
            throw refundNotFound();
          case "limit-conflict":
            if (reconciliation) {
              // The provider reports a completed refund but the local ledger
              // cannot apply it (for example another refund completed first).
              // Keep the record unresolved instead of marking it failed.
              await this.auditReconciliation(
                adminId,
                finalized.refund,
                "limit_conflict",
              );
              return {
                refund: toRefundDto(finalized.refund),
                providerStatus: "replayed",
              };
            }
            await this.repository.finalizeRefund({
              refundId: refund.id,
              outcome: "failed",
              failureCode: "limit_conflict",
              processedBy: adminId,
              now: this.now(),
              audits: {
                completed: this.completedAudit(refund, adminId),
                failed: this.failedAudit(refund, adminId, "limit_conflict"),
                processing: this.processingAudit(refund, adminId),
              },
            });
            throw refundAmountExceedsRemaining();
          case "terminal-conflict":
            return {
              refund: toRefundDto(finalized.refund),
              providerStatus: "replayed",
            };
          case "completed":
            await notifySafely(this.notifier, {
              userId: finalized.refund.patientId,
              type: "refund",
              title: "Refund completed",
              message: `Refund ${finalized.refund.id} for appointment ${finalized.refund.appointmentId} has been completed.`,
              relatedEntityType: "Refund",
              relatedEntityId: finalized.refund.id,
            });
            return {
              refund: toRefundDto(finalized.refund),
              providerStatus: "completed",
            };
          case "already-completed":
          case "failed":
          case "already-failed":
          case "processing":
          case "already-processing":
            return {
              refund: toRefundDto(finalized.refund),
              providerStatus: "replayed",
            };
        }
      }

      if (providerResult.status === "failed") {
        const failed = await this.repository.finalizeRefund({
          refundId: refund.id,
          outcome: "failed",
          ...(reconciledAt ? { reconciledAt } : {}),
          ...(providerResult.gatewayRefundId
            ? { gatewayRefundId: providerResult.gatewayRefundId }
            : {}),
          failureCode: providerResult.failureCode ?? "provider_failed",
          processedBy: adminId,
          now: this.now(),
          audits: {
            completed: this.completedAudit(refund, adminId),
            failed: this.failedAudit(
              refund,
              adminId,
              providerResult.failureCode ?? "provider_failed",
            ),
            processing: this.processingAudit(refund, adminId),
          },
        });
        if (reconciliation) {
          // The provider gave an authoritative failure; report it as an
          // outcome instead of a transport-style gateway error.
          return {
            refund: toRefundDto(
              failed.status === "not-found" ? refund : failed.refund,
            ),
            providerStatus: "replayed",
          };
        }
        throw refundProviderFailed();
      }

      const processing = await this.repository.finalizeRefund({
        refundId: refund.id,
        outcome: "processing",
        ...(reconciledAt ? { reconciledAt } : {}),
        ...(providerResult.gatewayRefundId
          ? { gatewayRefundId: providerResult.gatewayRefundId }
          : {}),
        processedBy: adminId,
        now: this.now(),
        audits: {
          completed: this.completedAudit(refund, adminId),
          failed: this.failedAudit(refund, adminId, "provider_failed"),
          processing: this.processingAudit(refund, adminId),
        },
      });
      if (processing.status === "not-found") {
        throw refundNotFound();
      }
    return {
      refund: toRefundDto(processing.refund),
      providerStatus: "processing",
    };
  }

  private isTerminalRefund(refund: RefundRecord): boolean {
    return (
      refund.status === "completed" ||
      refund.status === "failed" ||
      refund.status === "cancelled"
    );
  }

  private async auditReconciliation(
    adminId: string,
    refund: RefundRecord,
    outcome: string,
    options: { reason?: string } = {},
  ): Promise<void> {
    await this.repository.appendAudit({
      actorType: "user",
      actorId: adminId,
      actorRole: "admin",
      action: "refund.reconciled",
      entityType: "Refund",
      entityId: refund.id,
      redactedSummary: buildAuditSummary("Refund provider reconciliation", {
        paymentId: refund.paymentId,
        outcome,
        ...(refund.gatewayRefundId
          ? { gatewayRefundId: refund.gatewayRefundId }
          : {}),
        ...(options.reason ? { reason: options.reason } : {}),
      }),
    });
  }

  private providerSnapshotMismatch(
    refund: RefundRecord,
    payment: { stripePaymentIntentId?: string },
    snapshot: {
      gatewayRefundId: string;
      amountPoisha?: number;
      currency?: string;
      paymentIntentId?: string;
      refundId?: string;
    },
  ): string | undefined {
    if (snapshot.gatewayRefundId !== refund.gatewayRefundId) {
      return "gateway_refund_id";
    }
    if (
      snapshot.amountPoisha !== undefined &&
      snapshot.amountPoisha !== refund.amountPoisha
    ) {
      return "amount";
    }
    if (
      snapshot.currency !== undefined &&
      snapshot.currency !== CURRENCY_CODE
    ) {
      return "currency";
    }
    if (
      snapshot.paymentIntentId !== undefined &&
      payment.stripePaymentIntentId !== undefined &&
      snapshot.paymentIntentId !== payment.stripePaymentIntentId
    ) {
      return "payment_intent";
    }
    if (snapshot.refundId !== undefined && snapshot.refundId !== refund.id) {
      return "refund_metadata";
    }
    return undefined;
  }

  /**
   * Resolves authoritative provider state for an unfinished refund. When a
   * provider refund id exists it is retrieved (never re-created); otherwise
   * creation is safely re-driven with the ledger id as the Stripe idempotency
   * key. Returns no providerResult when manual review or no change is needed.
   */
  private async resolveProviderOutcome(
    adminId: string,
    refund: RefundRecord,
    payment: { tranId?: string; stripePaymentIntentId?: string },
  ): Promise<{
    refund: RefundRecord;
    providerResult?: Awaited<ReturnType<RefundGateway["createRefund"]>>;
    outcome: RefundReconciliationOutcome;
  }> {
    if (refund.gatewayRefundId) {
      let retrieved;
      try {
        retrieved = await this.gateway.retrieveRefund({
          gatewayRefundId: refund.gatewayRefundId,
        });
      } catch {
        await this.auditReconciliation(adminId, refund, "provider_error");
        throw refundProviderFailed();
      }
      if (!retrieved.found) {
        await this.auditReconciliation(adminId, refund, "provider_not_found");
        return { refund, outcome: "provider_not_found" };
      }
      const mismatch = this.providerSnapshotMismatch(
        refund,
        payment,
        retrieved.refund,
      );
      if (mismatch) {
        await this.auditReconciliation(adminId, refund, "mismatch", {
          reason: mismatch,
        });
        return { refund, outcome: "mismatch" };
      }
      return {
        refund,
        outcome: this.outcomeForStatus(retrieved.refund.status),
        providerResult: {
          status: retrieved.refund.status,
          gatewayRefundId: retrieved.refund.gatewayRefundId,
          ...(retrieved.refund.failureCode
            ? { failureCode: retrieved.refund.failureCode }
            : {}),
          ...(retrieved.refund.processedAt
            ? { processedAt: retrieved.refund.processedAt }
            : {}),
        },
      };
    }

    if (refund.status !== "pending") {
      await this.auditReconciliation(adminId, refund, "no_provider_identity");
      return { refund, outcome: "no_provider_identity" };
    }
    const providerResult = await this.requestProviderRefund(
      adminId,
      payment,
      refund,
    );
    return { refund, outcome: "resumed", providerResult };
  }

  private outcomeForStatus(
    status: "completed" | "failed" | "pending",
  ): RefundReconciliationOutcome {
    return status === "completed"
      ? "completed"
      : status === "failed"
        ? "failed"
        : "pending";
  }

  /**
   * PAY-004: an idempotent replay of an unfinished refund resumes provider
   * work under the operator lock instead of returning a stale state.
   */
  private async resumeUnfinishedRefund(
    adminId: string,
    refund: RefundRecord,
  ): Promise<RefundCreationResult> {
    if (this.isTerminalRefund(refund)) {
      return { refund: toRefundDto(refund), providerStatus: "replayed" };
    }

    return this.withOperatorLock(refund.operatorId, async () => {
      const current = await this.repository.findRefundById(refund.id);
      if (!current) {
        throw refundNotFound();
      }
      if (this.isTerminalRefund(current)) {
        return { refund: toRefundDto(current), providerStatus: "replayed" };
      }
      const payment = await this.paymentRepository.findPaymentById(
        current.paymentId,
      );
      if (!payment) {
        throw refundNotFound();
      }
      const resolved = await this.resolveProviderOutcome(
        adminId,
        current,
        payment,
      );
      if (!resolved.providerResult) {
        return { refund: toRefundDto(resolved.refund), providerStatus: "replayed" };
      }
      const applied = await this.applyProviderResult(
        adminId,
        resolved.refund,
        resolved.providerResult,
        this.now(),
        true,
      );
      const updated =
        (await this.repository.findRefundById(refund.id)) ?? resolved.refund;
      await this.auditReconciliation(
        adminId,
        updated,
        applied.providerStatus === "completed"
          ? "completed"
          : applied.providerStatus === "processing"
            ? "pending"
            : updated.status,
      );
      return applied;
    });
  }

  /**
   * PAY-001: resolves a provider-pending/processing refund by retrieving the
   * authoritative Stripe refund state. Never calls the provider create API
   * when a provider refund id is already stored.
   */
  async reconcileRefund(
    adminId: string,
    rawRefundId: unknown,
  ): Promise<RefundReconciliationResult> {
    const refundId = parseWithZod(objectIdSchema, rawRefundId).toLowerCase();
    const refund = await this.repository.findRefundById(refundId);
    if (!refund) {
      throw refundNotFound();
    }
    if (this.isTerminalRefund(refund)) {
      await this.auditReconciliation(adminId, refund, "terminal");
      return { refund: toRefundDto(refund), outcome: "terminal" };
    }

    return this.withOperatorLock(refund.operatorId, async () => {
      const current = await this.repository.findRefundById(refundId);
      if (!current) {
        throw refundNotFound();
      }
      if (this.isTerminalRefund(current)) {
        await this.auditReconciliation(adminId, current, "terminal");
        return { refund: toRefundDto(current), outcome: "terminal" };
      }
      const payment = await this.paymentRepository.findPaymentById(
        current.paymentId,
      );
      if (!payment) {
        throw refundNotFound();
      }
      const resolved = await this.resolveProviderOutcome(
        adminId,
        current,
        payment,
      );
      if (!resolved.providerResult) {
        return {
          refund: toRefundDto(resolved.refund),
          outcome: resolved.outcome,
        };
      }
      const applied = await this.applyProviderResult(
        adminId,
        resolved.refund,
        resolved.providerResult,
        this.now(),
        true,
      );
      const updated =
        (await this.repository.findRefundById(refundId)) ?? resolved.refund;
      const outcome: RefundReconciliationOutcome =
        applied.providerStatus === "completed"
          ? "completed"
          : applied.providerStatus === "processing"
            ? "pending"
            : this.outcomeForRefund(updated);
      await this.auditReconciliation(adminId, updated, outcome);
      return { refund: applied.refund, outcome };
    });
  }

  private outcomeForRefund(refund: RefundRecord): RefundReconciliationOutcome {
    switch (refund.status) {
      case "completed":
        return "completed";
      case "failed":
      case "cancelled":
        return "failed";
      default:
        return "pending";
    }
  }

  async getRefund(refundId: string): Promise<RefundDto> {
    const id = parseWithZod(objectIdSchema, refundId);
    const refund = await this.repository.findRefundById(id);
    if (!refund) {
      throw refundNotFound();
    }
    return toRefundDto(refund);
  }

  async listRefundsByPaymentId(paymentId: string): Promise<RefundDto[]> {
    const id = parseWithZod(objectIdSchema, paymentId);
    const refunds = await this.repository.findRefundsByPaymentId(id);
    return refunds.map(toRefundDto);
  }
}
