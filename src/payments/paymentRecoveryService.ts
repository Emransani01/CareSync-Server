import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import type {
  PaymentRecord,
  PaymentRepository,
} from "./paymentRepository.js";
import { buildPaginationMetadata, computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  paymentRecoveryIdParamSchema,
  paymentRecoveryListQuerySchema,
  paymentRecoveryResolveSchema,
} from "../validation/paymentRecovery.schemas.js";
import {
  toPaymentRecoveryDto,
  type PaymentRecoveryDto,
} from "./paymentRecoveryDtos.js";
import {
  paymentRecoveryAcknowledgementRequired,
  paymentRecoveryInvalidTransition,
  paymentRecoveryNotFound,
  paymentRecoveryUnresolved,
} from "./paymentRecoveryErrors.js";
import type {
  PaymentRecoveryRecord,
  PaymentRecoveryRepository,
} from "./paymentRecoveryRepository.js";

export interface PaymentRecoveryActor {
  actorId: string;
  actorRole: "admin";
}

export interface PaymentRecoveryListResult {
  items: PaymentRecoveryDto[];
  pagination: PaginationMetadata;
}

export interface PaymentRecoveryServiceDependencies {
  repository: PaymentRecoveryRepository;
  payments: Pick<PaymentRepository, "findPaymentById">;
  now?: () => Date;
}

function isFinanciallyResolved(
  recovery: PaymentRecoveryRecord,
  payment: PaymentRecord,
): boolean {
  if (payment.status === "refunded") {
    return true;
  }
  if (
    payment.refundedAmountPoisha > 0 &&
    payment.refundedAmountPoisha >= payment.amountPoisha
  ) {
    return true;
  }
  // Refund progress is tracked on the Payment; anything else remains an
  // unresolved captured/duplicate discrepancy until an explicit override.
  return (
    recovery.amountPoisha !== undefined &&
    payment.refundedAmountPoisha >= recovery.amountPoisha
  );
}

/**
 * Admin-facing inspection and manual closure of durable payment recovery
 * records. It never moves money: refunds remain an explicit separate action.
 */
export class PaymentRecoveryService {
  private readonly repository: PaymentRecoveryRepository;
  private readonly payments: Pick<PaymentRepository, "findPaymentById">;
  private readonly now: () => Date;

  constructor(dependencies: PaymentRecoveryServiceDependencies) {
    this.repository = dependencies.repository;
    this.payments = dependencies.payments;
    this.now = dependencies.now ?? (() => new Date());
  }

  async listRecoveries(
    actor: PaymentRecoveryActor,
    rawQuery: unknown,
  ): Promise<PaymentRecoveryListResult> {
    const query = parseWithZod(
      paymentRecoveryListQuerySchema,
      rawQuery ?? {},
    );
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.list({
      ...(query.status !== undefined ? { status: query.status } : {}),
      ...(query.reason !== undefined ? { reason: query.reason } : {}),
      ...(query.paymentId !== undefined
        ? { paymentId: query.paymentId.toLowerCase() }
        : {}),
      skip,
      limit: query.limit,
    });
    await this.repository.appendAudit({
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: "payment.recovery.listed",
      entityType: "User",
      entityId: actor.actorId,
      redactedSummary: buildAuditSummary("Payment recoveries listed", {
        count: result.items.length,
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.reason !== undefined ? { reason: query.reason } : {}),
      }),
    });
    return {
      items: result.items.map(toPaymentRecoveryDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async getRecovery(
    actor: PaymentRecoveryActor,
    rawId: unknown,
  ): Promise<PaymentRecoveryDto> {
    const id = parseWithZod(
      paymentRecoveryIdParamSchema,
      rawId,
    ).toLowerCase();
    const record = await this.repository.findById(id);
    if (!record) {
      throw paymentRecoveryNotFound();
    }
    await this.repository.appendAudit({
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: "payment.recovery.viewed",
      entityType: "PaymentRecovery",
      entityId: record.id,
      redactedSummary: buildAuditSummary("Payment recovery viewed", {
        reason: record.reason,
        status: record.status,
      }),
    });
    return toPaymentRecoveryDto(record);
  }

  async resolveRecovery(
    actor: PaymentRecoveryActor,
    rawId: unknown,
    rawInput: unknown,
  ): Promise<PaymentRecoveryDto> {
    const id = parseWithZod(
      paymentRecoveryIdParamSchema,
      rawId,
    ).toLowerCase();
    const input = parseWithZod(paymentRecoveryResolveSchema, rawInput);
    const recovery = await this.repository.findById(id);
    if (!recovery) {
      throw paymentRecoveryNotFound();
    }
    if (recovery.status !== "open") {
      throw paymentRecoveryInvalidTransition();
    }

    let payment: PaymentRecord | null = null;
    let override = false;
    if (recovery.paymentId !== undefined) {
      const acknowledge = input.acknowledge;
      if (!acknowledge) {
        throw paymentRecoveryAcknowledgementRequired(
          "Acknowledge the linked payment id and amount before closing this recovery.",
        );
      }
      if (acknowledge.paymentId.toLowerCase() !== recovery.paymentId) {
        throw paymentRecoveryAcknowledgementRequired(
          "The acknowledged payment id does not match the recovery record.",
        );
      }
      if (
        recovery.amountPoisha !== undefined &&
        acknowledge.amountPoisha !== recovery.amountPoisha
      ) {
        throw paymentRecoveryAcknowledgementRequired(
          "The acknowledged amount does not match the recovery record.",
        );
      }

      payment = await this.payments.findPaymentById(recovery.paymentId);
      const unresolved =
        payment === null || !isFinanciallyResolved(recovery, payment);
      if (unresolved) {
        if (input.overrideUnresolved !== true) {
          throw paymentRecoveryUnresolved();
        }
        override = true;
      }
    }

    const now = this.now();
    const resolved = await this.repository.resolve({
      recoveryId: id,
      nextStatus: input.status,
      note: input.note,
      resolvedBy: actor.actorId,
      now,
      audit: {
        actorType: "user",
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        action: `payment.recovery.${input.status}`,
        entityType: "PaymentRecovery",
        entityId: id,
        redactedSummary: buildAuditSummary("Payment recovery updated", {
          status: input.status,
          ...(recovery.paymentId !== undefined
            ? { paymentId: recovery.paymentId }
            : {}),
          ...(payment !== null
            ? {
                paymentStatus: payment.status,
                paymentAmountPoisha: payment.amountPoisha,
              }
            : recovery.paymentId !== undefined
              ? { paymentStatus: "missing" }
              : {}),
          ...(override ? { override: true } : {}),
          note: input.note,
        }),
      },
    });
    if (!resolved) {
      throw paymentRecoveryInvalidTransition();
    }
    return toPaymentRecoveryDto(resolved);
  }
}
