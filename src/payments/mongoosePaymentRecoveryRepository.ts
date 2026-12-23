import { Types } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import {
  PaymentRecovery,
  type PaymentRecoveryDocument,
} from "../models/PaymentRecovery.model.js";
import type {
  CreatePaymentRecoveryCommand,
  ListPaymentRecoveriesQuery,
  PaginatedPaymentRecoveries,
  PaymentRecoveryRecord,
  PaymentRecoveryRepository,
  ResolvePaymentRecoveryCommand,
} from "./paymentRecoveryRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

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

function toPaymentRecoveryRecord(
  document: PaymentRecoveryDocument,
): PaymentRecoveryRecord {
  return {
    id: document._id.toString(),
    dedupeKey: document.dedupeKey,
    reason: document.reason,
    status: document.status,
    ...(document.paymentId !== undefined
      ? { paymentId: document.paymentId.toString() }
      : {}),
    ...(document.appointmentId !== undefined
      ? { appointmentId: document.appointmentId.toString() }
      : {}),
    ...(document.patientId !== undefined
      ? { patientId: document.patientId.toString() }
      : {}),
    ...(document.operatorId !== undefined
      ? { operatorId: document.operatorId.toString() }
      : {}),
    provider: document.provider,
    ...(document.providerEventId !== undefined
      ? { providerEventId: document.providerEventId }
      : {}),
    ...(document.tranId !== undefined ? { tranId: document.tranId } : {}),
    ...(document.stripeCheckoutSessionId !== undefined
      ? { stripeCheckoutSessionId: document.stripeCheckoutSessionId }
      : {}),
    ...(document.stripePaymentIntentId !== undefined
      ? { stripePaymentIntentId: document.stripePaymentIntentId }
      : {}),
    ...(document.amountPoisha !== undefined
      ? { amountPoisha: document.amountPoisha }
      : {}),
    ...(document.currency !== undefined
      ? { currency: document.currency }
      : {}),
    ...(document.details !== undefined ? { details: document.details } : {}),
    ...(document.resolutionNote !== undefined
      ? { resolutionNote: document.resolutionNote }
      : {}),
    ...(document.resolvedBy !== undefined
      ? { resolvedBy: document.resolvedBy.toString() }
      : {}),
    ...(document.resolvedAt !== undefined
      ? { resolvedAt: document.resolvedAt }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function toRecoveryDocument(command: CreatePaymentRecoveryCommand) {
  return {
    dedupeKey: command.dedupeKey,
    reason: command.reason,
    status: "open" as const,
    ...(command.paymentId !== undefined
      ? { paymentId: toObjectId(command.paymentId) }
      : {}),
    ...(command.appointmentId !== undefined
      ? { appointmentId: toObjectId(command.appointmentId) }
      : {}),
    ...(command.patientId !== undefined
      ? { patientId: toObjectId(command.patientId) }
      : {}),
    ...(command.operatorId !== undefined
      ? { operatorId: toObjectId(command.operatorId) }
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
    ...(command.details !== undefined ? { details: command.details } : {}),
  };
}

export function createMongoosePaymentRecoveryRepository(): PaymentRecoveryRepository {
  return {
    async createOrGet(command) {
      try {
        return await withTransaction(async (session) => {
          const result = await PaymentRecovery.updateOne(
            { dedupeKey: command.dedupeKey },
            { $setOnInsert: toRecoveryDocument(command) },
            { upsert: true, session },
          ).exec();
          const document = await PaymentRecovery.findOne({
            dedupeKey: command.dedupeKey,
          })
            .session(session)
            .exec();
          if (!document) {
            throw new Error("Payment recovery upsert returned no document.");
          }
          if (result.upsertedCount === 1) {
            await AuditLog.create(
              [
                toAuditLogDocument({
                  ...command.audit,
                  entityId: document._id.toString(),
                }),
              ],
              { session },
            );
          }
          return toPaymentRecoveryRecord(document);
        });
      } catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error;
        }
        // A concurrent worker won the same idempotent insert.
        const existing = await PaymentRecovery.findOne({
          dedupeKey: command.dedupeKey,
        }).exec();
        if (!existing) {
          throw error;
        }
        return toPaymentRecoveryRecord(existing);
      }
    },

    async findById(recoveryId) {
      if (!isObjectIdHex(recoveryId)) {
        return null;
      }
      const document = await PaymentRecovery.findById(
        toObjectId(recoveryId),
      ).exec();
      return document ? toPaymentRecoveryRecord(document) : null;
    },

    async list(
      query: ListPaymentRecoveriesQuery,
    ): Promise<PaginatedPaymentRecoveries> {
      const filter: Record<string, unknown> = {};
      if (query.status !== undefined) {
        filter.status = query.status;
      }
      if (query.reason !== undefined) {
        filter.reason = query.reason;
      }
      if (query.paymentId !== undefined) {
        filter.paymentId = toObjectId(query.paymentId);
      }
      const [documents, totalItems] = await Promise.all([
        PaymentRecovery.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        PaymentRecovery.countDocuments(filter).exec(),
      ]);
      return {
        items: documents.map(toPaymentRecoveryRecord),
        totalItems,
      };
    },

    async appendAudit(audit) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },

    async resolve(command: ResolvePaymentRecoveryCommand) {
      if (!isObjectIdHex(command.recoveryId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await PaymentRecovery.findOneAndUpdate(
          { _id: toObjectId(command.recoveryId), status: "open" },
          {
            $set: {
              status: command.nextStatus,
              ...(command.note !== undefined
                ? { resolutionNote: command.note }
                : {}),
              resolvedBy: toObjectId(command.resolvedBy),
              resolvedAt: command.now,
            },
          },
          { returnDocument: "after", runValidators: true, session },
        ).exec();
        if (!document) {
          return null;
        }
        await AuditLog.create([toAuditLogDocument(command.audit)], {
          session,
        });
        return toPaymentRecoveryRecord(document);
      });
    },
  };
}
