import { Types, type ClientSession } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { Payment } from "../models/Payment.model.js";
import {
  Refund,
  type RefundDocument,
} from "../models/Refund.model.js";
import { CURRENCY_CODE, isValidPoisha } from "../models/shared/money.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";
import type {
  CreateRefundCommand,
  CreateRefundResult,
  FinalizeRefundCommand,
  FinalizeRefundResult,
  RefundRecord,
  RefundRepository,
} from "./refundRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;
const RESERVED_REFUND_STATUSES = ["pending", "processing"] as const;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function toRefundRecord(document: RefundDocument): RefundRecord {
  return {
    id: document._id.toString(),
    paymentId: document.paymentId.toString(),
    appointmentId: document.appointmentId.toString(),
    patientId: document.patientId.toString(),
    operatorId: document.operatorId.toString(),
    amountPoisha: document.amountPoisha,
    currency: document.currency,
    ...(document.reason !== undefined ? { reason: document.reason } : {}),
    idempotencyKey: document.idempotencyKey,
    status: document.status,
    ...(document.gatewayRefundId !== undefined
      ? { gatewayRefundId: document.gatewayRefundId }
      : {}),
    ...(document.requestedBy !== undefined
      ? { requestedBy: document.requestedBy.toString() }
      : {}),
    ...(document.processedBy !== undefined
      ? { processedBy: document.processedBy.toString() }
      : {}),
    ...(document.processedAt !== undefined
      ? { processedAt: document.processedAt }
      : {}),
    ...(document.completedAt !== undefined
      ? { completedAt: document.completedAt }
      : {}),
    ...(document.failedAt !== undefined
      ? { failedAt: document.failedAt }
      : {}),
    ...(document.lastReconciledAt !== undefined
      ? { lastReconciledAt: document.lastReconciledAt }
      : {}),
    ...(document.providerFailureCode !== undefined
      ? { providerFailureCode: document.providerFailureCode }
      : {}),
    ...(document.notes !== undefined ? { notes: document.notes } : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

async function findRefundByIdempotencyKey(
  idempotencyKey: string,
  session?: ClientSession,
): Promise<RefundDocument | null> {
  const query = Refund.findOne({ idempotencyKey });
  if (session) {
    query.session(session);
  }
  return query.exec();
}

async function sumReservedRefunds(
  paymentId: Types.ObjectId,
  session: ClientSession,
): Promise<number> {
  const refunds = await Refund.find({
    paymentId,
    status: { $in: [...RESERVED_REFUND_STATUSES] },
  })
    .select({ amountPoisha: 1 })
    .session(session)
    .lean()
    .exec();
  return refunds.reduce((total, refund) => total + refund.amountPoisha, 0);
}

export function createMongooseRefundRepository(): RefundRepository {
  const repository: RefundRepository = {
    async findRefundById(refundId) {
      if (!isObjectIdHex(refundId)) {
        return null;
      }
      const refund = await Refund.findById(refundId).exec();
      return refund ? toRefundRecord(refund) : null;
    },

    async findRefundByIdempotencyKey(idempotencyKey) {
      const refund = await findRefundByIdempotencyKey(idempotencyKey);
      return refund ? toRefundRecord(refund) : null;
    },

    async findRefundsByPaymentId(paymentId) {
      if (!isObjectIdHex(paymentId)) {
        return [];
      }
      const refunds = await Refund.find({
        paymentId: toObjectId(paymentId),
      })
        .sort({ createdAt: 1, _id: 1 })
        .exec();
      return refunds.map(toRefundRecord);
    },

    async createRefund(
      command: CreateRefundCommand,
    ): Promise<CreateRefundResult> {
      if (!isObjectIdHex(command.paymentId)) {
        return { status: "payment-not-found" };
      }
      if (!isValidPoisha(command.amountPoisha) || command.amountPoisha <= 0) {
        return { status: "invalid-amount" };
      }
      try {
        return await withTransaction(async (session) => {
          const existing = await findRefundByIdempotencyKey(
            command.idempotencyKey,
            session,
          );
          if (existing) {
            if (
              existing.paymentId.toString() !== command.paymentId ||
              existing.amountPoisha !== command.amountPoisha
            ) {
              return { status: "idempotency-conflict" };
            }
            return {
              status: "idempotent-replay",
              refund: toRefundRecord(existing),
            };
          }

          const payment = await Payment.findById(command.paymentId)
            .session(session)
            .exec();
          if (!payment) {
            return { status: "payment-not-found" };
          }
          if (
            payment.status !== "paid" &&
            payment.status !== "partially_refunded"
          ) {
            return { status: "payment-not-refundable" };
          }
          if (payment.currency !== CURRENCY_CODE) {
            return { status: "payment-not-refundable" };
          }
          const reserved = await sumReservedRefunds(payment._id, session);
          const available =
            payment.amountPoisha - payment.refundedAmountPoisha - reserved;
          if (command.amountPoisha > available) {
            return { status: "amount-exceeds-remaining" };
          }

          const [refund] = await Refund.create(
            [
              {
                paymentId: payment._id,
                appointmentId: payment.appointmentId,
                patientId: payment.patientId,
                operatorId: payment.operatorId,
                amountPoisha: command.amountPoisha,
                currency: CURRENCY_CODE,
                ...(command.reason !== undefined
                  ? { reason: command.reason }
                  : {}),
                idempotencyKey: command.idempotencyKey,
                status: "pending",
                requestedBy: toObjectId(command.requestedBy),
                ...(command.notes !== undefined
                  ? { notes: command.notes }
                  : {}),
              },
            ],
            { session },
          );
          if (!refund) {
            throw new Error("Refund creation returned no document.");
          }
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audit,
                entityId: refund._id.toString(),
              }),
            ],
            { session },
          );
          return { status: "created", refund: toRefundRecord(refund) };
        });
      } catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error;
        }
        const existing = await findRefundByIdempotencyKey(
          command.idempotencyKey,
        );
        if (existing) {
          if (
            existing.paymentId.toString() !== command.paymentId ||
            existing.amountPoisha !== command.amountPoisha
          ) {
            return { status: "idempotency-conflict" };
          }
          return {
            status: "idempotent-replay",
            refund: toRefundRecord(existing),
          };
        }
        throw error;
      }
    },

    async finalizeRefund(
      command: FinalizeRefundCommand,
    ): Promise<FinalizeRefundResult> {
      if (!isObjectIdHex(command.refundId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const refund = await Refund.findById(command.refundId)
          .session(session)
          .exec();
        if (!refund) {
          return { status: "not-found" };
        }

        if (command.outcome === "processing") {
          if (refund.status === "processing") {
            if (command.reconciledAt !== undefined) {
              refund.lastReconciledAt = command.reconciledAt;
              await refund.save({ session });
            }
            return {
              status: "already-processing",
              refund: toRefundRecord(refund),
            };
          }
          if (refund.status !== "pending") {
            return {
              status: "terminal-conflict",
              refund: toRefundRecord(refund),
            };
          }
          refund.status = "processing";
          refund.processedBy = toObjectId(command.processedBy);
          refund.processedAt = command.now;
          if (command.gatewayRefundId !== undefined) {
            refund.gatewayRefundId = command.gatewayRefundId;
          }
          if (command.reconciledAt !== undefined) {
            refund.lastReconciledAt = command.reconciledAt;
          }
          await refund.save({ session });
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audits.processing,
                entityId: refund._id.toString(),
              }),
            ],
            { session },
          );
          return { status: "processing", refund: toRefundRecord(refund) };
        }

        if (command.outcome === "failed") {
          if (refund.status === "failed") {
            if (command.reconciledAt !== undefined) {
              refund.lastReconciledAt = command.reconciledAt;
              await refund.save({ session });
            }
            return {
              status: "already-failed",
              refund: toRefundRecord(refund),
            };
          }
          if (refund.status !== "pending" && refund.status !== "processing") {
            return {
              status: "terminal-conflict",
              refund: toRefundRecord(refund),
            };
          }
          refund.status = "failed";
          refund.processedBy = toObjectId(command.processedBy);
          refund.processedAt = command.now;
          refund.failedAt = command.now;
          refund.providerFailureCode = command.failureCode ?? "provider_failed";
          if (command.gatewayRefundId !== undefined) {
            refund.gatewayRefundId = command.gatewayRefundId;
          }
          if (command.reconciledAt !== undefined) {
            refund.lastReconciledAt = command.reconciledAt;
          }
          await refund.save({ session });
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audits.failed,
                entityId: refund._id.toString(),
              }),
            ],
            { session },
          );
          return { status: "failed", refund: toRefundRecord(refund) };
        }

        if (refund.status === "completed") {
          if (command.reconciledAt !== undefined) {
            refund.lastReconciledAt = command.reconciledAt;
            await refund.save({ session });
          }
          return {
            status: "already-completed",
            refund: toRefundRecord(refund),
          };
        }
        if (refund.status === "failed" || refund.status === "cancelled") {
          return {
            status: "terminal-conflict",
            refund: toRefundRecord(refund),
          };
        }

        const payment = await Payment.findById(refund.paymentId)
          .session(session)
          .exec();
        if (
          !payment ||
          (payment.status !== "paid" &&
            payment.status !== "partially_refunded")
        ) {
          return {
            status: "limit-conflict",
            refund: toRefundRecord(refund),
          };
        }
        const nextRefundedAmount =
          payment.refundedAmountPoisha + refund.amountPoisha;
        if (nextRefundedAmount > payment.amountPoisha) {
          return {
            status: "limit-conflict",
            refund: toRefundRecord(refund),
          };
        }
        payment.refundedAmountPoisha = nextRefundedAmount;
        payment.refundedAt = command.now;
        payment.status =
          nextRefundedAmount === payment.amountPoisha
            ? "refunded"
            : "partially_refunded";
        await payment.save({ session });

        refund.status = "completed";
        refund.processedBy = toObjectId(command.processedBy);
        refund.processedAt = command.now;
        refund.completedAt = command.now;
        if (command.gatewayRefundId !== undefined) {
          refund.gatewayRefundId = command.gatewayRefundId;
        }
        if (command.reconciledAt !== undefined) {
          refund.lastReconciledAt = command.reconciledAt;
        }
        await refund.save({ session });

        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audits.completed,
              entityId: refund._id.toString(),
            }),
            toAuditLogDocument({
              actorType: "user",
              actorId: command.processedBy,
              actorRole: "admin",
              action: "payment.refunded",
              entityType: "Payment",
              entityId: payment._id.toString(),
              redactedSummary: `Payment refunded; refundId=${refund._id.toString()}, amountPoisha=${refund.amountPoisha}, cumulativeRefundedPoisha=${nextRefundedAmount}`,
            }),
          ],
          { session, ordered: true },
        );
        return { status: "completed", refund: toRefundRecord(refund) };
      });
    },

    async appendAudit(audit: AuditLogInput) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },
  };
  return repository;
}
