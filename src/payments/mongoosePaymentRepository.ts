import { Types, type ClientSession } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { IdempotencyRecord } from "../models/IdempotencyRecord.model.js";
import { Payment, type PaymentDocument } from "../models/Payment.model.js";
import { CURRENCY_CODE } from "../models/shared/money.js";
import type { PaymentStatus } from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";
import {
  isPaidPaymentStatus,
  PAID_PAYMENT_STATUSES,
} from "./paymentStates.js";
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
} from "./paymentRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;
const PAYMENT_INITIATE_SCOPE = "payment.initiate";
const PAY_AT_CLINIC_SCOPE = "payment.pay_at_clinic";

function isTransientTransactionError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as {
    code?: unknown;
    codeName?: unknown;
    errorLabels?: unknown;
  };
  if (
    candidate.code === 112 ||
    candidate.codeName === "WriteConflict" ||
    (Array.isArray(candidate.errorLabels) &&
      candidate.errorLabels.includes("TransientTransactionError"))
  ) {
    return true;
  }
  return false;
}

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

function toPaymentRecord(document: PaymentDocument): PaymentRecord {
  return {
    id: document._id.toString(),
    appointmentId: document.appointmentId.toString(),
    patientId: document.patientId.toString(),
    operatorId: document.operatorId.toString(),
    amountPoisha: document.amountPoisha,
    currency: document.currency,
    method: document.method,
    status: document.status,
    ...(document.tranId !== undefined ? { tranId: document.tranId } : {}),
    ...(document.stripeCheckoutSessionId !== undefined
      ? { stripeCheckoutSessionId: document.stripeCheckoutSessionId }
      : {}),
    ...(document.stripePaymentIntentId !== undefined
      ? { stripePaymentIntentId: document.stripePaymentIntentId }
      : {}),
    ...(document.paidAt !== undefined ? { paidAt: document.paidAt } : {}),
    ...(document.failedAt !== undefined ? { failedAt: document.failedAt } : {}),
    refundedAmountPoisha: document.refundedAmountPoisha,
    ...(document.refundedAt !== undefined
      ? { refundedAt: document.refundedAt }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

async function lookupIdempotency(
  input: {
    userId: string;
    key: string;
    requestHash: string;
  },
  session: ClientSession,
): Promise<
  | { status: "none" }
  | { status: "conflict" }
  | { status: "replay"; resourceId: string }
> {
  const existing = await IdempotencyRecord.findOne({
    scope: PAYMENT_INITIATE_SCOPE,
    userId: toObjectId(input.userId),
    key: input.key,
  })
    .session(session)
    .exec();
  if (!existing) {
    return { status: "none" };
  }
  if (existing.requestHash !== input.requestHash) {
    return { status: "conflict" };
  }
  return { status: "replay", resourceId: existing.resourceId.toString() };
}

async function findPaymentDocumentById(
  paymentId: string,
  session: ClientSession,
): Promise<PaymentDocument | null> {
  if (!isObjectIdHex(paymentId)) {
    return null;
  }
  return Payment.findById(paymentId).session(session).exec();
}

export function createMongoosePaymentRepository(): PaymentRepository {
  const repository: PaymentRepository = {
    async findPaymentById(paymentId) {
      if (!isObjectIdHex(paymentId)) {
        return null;
      }
      const payment = await Payment.findById(paymentId).exec();
      return payment ? toPaymentRecord(payment) : null;
    },

    async findPaymentByTranId(tranId) {
      const payment = await Payment.findOne({ tranId }).exec();
      return payment ? toPaymentRecord(payment) : null;
    },

    async findPaymentByStripeCheckoutSessionId(sessionId) {
      if (!sessionId) {
        return null;
      }
      const payment = await Payment.findOne({
        stripeCheckoutSessionId: sessionId,
      }).exec();
      return payment ? toPaymentRecord(payment) : null;
    },

    async findPaymentByStripePaymentIntentId(paymentIntentId) {
      if (!paymentIntentId) {
        return null;
      }
      const payment = await Payment.findOne({
        stripePaymentIntentId: paymentIntentId,
      }).exec();
      return payment ? toPaymentRecord(payment) : null;
    },

    async findPaymentsByAppointmentId(appointmentId) {
      if (!isObjectIdHex(appointmentId)) {
        return [];
      }
      const payments = await Payment.find({
        appointmentId: toObjectId(appointmentId),
      })
        .sort({ createdAt: 1, _id: 1 })
        .exec();
      return payments.map(toPaymentRecord);
    },

    async listPayments(query: PaymentListQuery): Promise<PaymentListResult> {
      const filter: {
        patientId?: Types.ObjectId;
        status?: PaymentStatus;
        createdAt?: { $gte?: Date; $lt?: Date };
      } = {};
      if (query.patientId !== undefined) {
        if (!isObjectIdHex(query.patientId)) {
          return { items: [], totalItems: 0 };
        }
        filter.patientId = toObjectId(query.patientId);
      }
      if (query.status !== undefined) {
        filter.status = query.status;
      }
      const createdAt: { $gte?: Date; $lt?: Date } = {};
      if (query.createdFrom !== undefined) {
        createdAt.$gte = query.createdFrom;
      }
      if (query.createdToExclusive !== undefined) {
        createdAt.$lt = query.createdToExclusive;
      }
      if (Object.keys(createdAt).length > 0) {
        filter.createdAt = createdAt;
      }
      const [documents, totalItems] = await Promise.all([
        Payment.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        Payment.countDocuments(filter).exec(),
      ]);
      return {
        items: documents.map(toPaymentRecord),
        totalItems,
      };
    },

    async initiatePayment(
      command: InitiatePaymentCommand,
    ): Promise<InitiatePaymentResult> {
      if (
        !isObjectIdHex(command.appointmentId) ||
        !isObjectIdHex(command.patientId) ||
        !isObjectIdHex(command.operatorId)
      ) {
        throw new Error("initiatePayment received an invalid ObjectId.");
      }
      try {
        return await withTransaction(async (session) => {
          if (command.idempotency) {
            const existing = await lookupIdempotency(
              {
                userId: command.patientId,
                key: command.idempotency.key,
                requestHash: command.idempotency.requestHash,
              },
              session,
            );
            if (existing.status === "conflict") {
              return { status: "idempotency-conflict" };
            }
            if (existing.status === "replay") {
              const payment = await findPaymentDocumentById(
                existing.resourceId,
                session,
              );
              if (payment) {
                return {
                  status: "idempotent-replay",
                  payment: toPaymentRecord(payment),
                };
              }
              return { status: "idempotency-conflict" };
            }
          }

          const existingPending = await Payment.findOne({
            appointmentId: toObjectId(command.appointmentId),
            status: "pending",
          })
            .sort({ createdAt: 1, _id: 1 })
            .session(session)
            .exec();
          if (existingPending) {
            if (command.idempotency) {
              await IdempotencyRecord.create(
                [
                  {
                    scope: PAYMENT_INITIATE_SCOPE,
                    userId: toObjectId(command.patientId),
                    key: command.idempotency.key,
                    requestHash: command.idempotency.requestHash,
                    resourceType: "Payment",
                    resourceId: existingPending._id,
                  },
                ],
                { session },
              );
            }
            return {
              status: "reused",
              payment: toPaymentRecord(existingPending),
            };
          }

          const existingPaid = await Payment.findOne({
            appointmentId: toObjectId(command.appointmentId),
            status: { $in: [...PAID_PAYMENT_STATUSES] },
          })
            .sort({ createdAt: 1, _id: 1 })
            .session(session)
            .exec();
          if (existingPaid) {
            return {
              status: "already-paid",
              payment: toPaymentRecord(existingPaid),
            };
          }

          const [payment] = await Payment.create(
            [
              {
                appointmentId: toObjectId(command.appointmentId),
                patientId: toObjectId(command.patientId),
                operatorId: toObjectId(command.operatorId),
                amountPoisha: command.amountPoisha,
                currency: CURRENCY_CODE,
                method: command.method,
                status: "pending",
                tranId: command.tranId,
                refundedAmountPoisha: 0,
              },
            ],
            { session },
          );
          if (!payment) {
            throw new Error("Payment creation returned no document.");
          }
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audit,
                entityId: payment._id.toString(),
              }),
            ],
            { session },
          );
          if (command.idempotency) {
            await IdempotencyRecord.create(
              [
                {
                  scope: PAYMENT_INITIATE_SCOPE,
                  userId: toObjectId(command.patientId),
                  key: command.idempotency.key,
                  requestHash: command.idempotency.requestHash,
                  resourceType: "Payment",
                  resourceId: payment._id,
                },
              ],
              { session },
            );
          }
          return { status: "created", payment: toPaymentRecord(payment) };
        });
      } catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error;
        }
        if (command.idempotency) {
          const existing = await IdempotencyRecord.findOne({
            scope: PAYMENT_INITIATE_SCOPE,
            userId: toObjectId(command.patientId),
            key: command.idempotency.key,
          }).exec();
          if (existing) {
            if (existing.requestHash !== command.idempotency.requestHash) {
              return { status: "idempotency-conflict" };
            }
            const payment = await Payment.findById(existing.resourceId).exec();
            if (payment) {
              return {
                status: "idempotent-replay",
                payment: toPaymentRecord(payment),
              };
            }
          }
        }
        const existingPending = await Payment.findOne({
          appointmentId: toObjectId(command.appointmentId),
          status: "pending",
        })
          .sort({ createdAt: 1, _id: 1 })
          .exec();
        if (existingPending) {
          return { status: "reused", payment: toPaymentRecord(existingPending) };
        }
        const existingPaid = await Payment.findOne({
          appointmentId: toObjectId(command.appointmentId),
          status: { $in: [...PAID_PAYMENT_STATUSES] },
        })
          .sort({ createdAt: 1, _id: 1 })
          .exec();
        if (existingPaid) {
          return { status: "already-paid", payment: toPaymentRecord(existingPaid) };
        }
        throw error;
      }
    },

    async attachStripeCheckoutSession(
      command: AttachStripeCheckoutSessionCommand,
    ): Promise<PaymentRecord | null> {
      if (!isObjectIdHex(command.paymentId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const payment = await findPaymentDocumentById(
          command.paymentId,
          session,
        );
        if (!payment) {
          return null;
        }
        if (
          payment.stripeCheckoutSessionId === undefined &&
          payment.status === "pending"
        ) {
          payment.stripeCheckoutSessionId = command.stripeCheckoutSessionId;
          payment.updatedAt = command.now;
          await payment.save({ session });
        }
        return toPaymentRecord(payment);
      });
    },

    async applyGatewayVerification(
      command: ApplyGatewayVerificationCommand,
    ): Promise<ApplyGatewayVerificationResult> {
      if (!isObjectIdHex(command.paymentId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const payment = await Payment.findOne({
          _id: toObjectId(command.paymentId),
          tranId: command.tranId,
        })
          .session(session)
          .exec();
        if (!payment) {
          return { status: "not-found" };
        }
        if (
          payment.appointmentId.toString() !== command.expectedAppointmentId ||
          payment.amountPoisha !== command.expectedAmountPoisha ||
          payment.currency !== command.expectedCurrency ||
          payment.currency !== CURRENCY_CODE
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

        if (command.outcome === "pending") {
          if (stripeIdentityChanged) {
            await payment.save({ session });
          }
          return { status: "pending", payment: toPaymentRecord(payment) };
        }

        if (command.outcome === "paid") {
          if (isPaidPaymentStatus(payment.status)) {
            if (stripeIdentityChanged) {
              await payment.save({ session });
            }
            return {
              status: "already-paid",
              payment: toPaymentRecord(payment),
            };
          }
          if (payment.status === "failed" || payment.status === "cancelled") {
            if (stripeIdentityChanged) {
              await payment.save({ session });
            }
            return {
              status: "terminal-conflict",
              payment: toPaymentRecord(payment),
            };
          }
          const otherPaid = await Payment.exists({
            appointmentId: payment.appointmentId,
            _id: { $ne: payment._id },
            status: { $in: [...PAID_PAYMENT_STATUSES] },
          }).session(session);
          if (otherPaid) {
            if (stripeIdentityChanged) {
              await payment.save({ session });
            }
            return {
              status: "duplicate-paid-conflict",
              payment: toPaymentRecord(payment),
            };
          }
          payment.status = "paid";
          payment.paidAt = command.paidAt ?? command.now;
          await payment.save({ session });
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audits.paid,
                entityId: payment._id.toString(),
              }),
            ],
            { session },
          );
          return { status: "paid", payment: toPaymentRecord(payment) };
        }

        if (command.outcome === "failed") {
          if (payment.status === "failed") {
            if (stripeIdentityChanged) {
              await payment.save({ session });
            }
            return {
              status: "already-failed",
              payment: toPaymentRecord(payment),
            };
          }
          if (payment.status !== "pending") {
            if (stripeIdentityChanged) {
              await payment.save({ session });
            }
            return {
              status: "terminal-conflict",
              payment: toPaymentRecord(payment),
            };
          }
          payment.status = "failed";
          payment.failedAt = command.now;
          await payment.save({ session });
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audits.failed,
                entityId: payment._id.toString(),
              }),
            ],
            { session },
          );
          return { status: "failed", payment: toPaymentRecord(payment) };
        }

        if (payment.status === "cancelled") {
          if (stripeIdentityChanged) {
            await payment.save({ session });
          }
          return {
            status: "already-cancelled",
            payment: toPaymentRecord(payment),
          };
        }
        if (payment.status !== "pending") {
          if (stripeIdentityChanged) {
            await payment.save({ session });
          }
          return {
            status: "terminal-conflict",
            payment: toPaymentRecord(payment),
          };
        }
        payment.status = "cancelled";
        await payment.save({ session });
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audits.cancelled,
              entityId: payment._id.toString(),
            }),
          ],
          { session },
        );
        return { status: "cancelled", payment: toPaymentRecord(payment) };
      });
    },

    async collectPayAtClinicPayment(
      command: CollectPayAtClinicCommand,
    ): Promise<CollectPayAtClinicResult> {
      if (
        !isObjectIdHex(command.appointmentId) ||
        !isObjectIdHex(command.patientId) ||
        !isObjectIdHex(command.operatorId)
      ) {
        throw new Error("collectPayAtClinicPayment received an invalid ObjectId.");
      }
      const appointmentObjectId = toObjectId(command.appointmentId);
      const operatorObjectId = toObjectId(command.operatorId);

      const findCollectedPayment = async (): Promise<PaymentRecord | null> => {
        const existing = await Payment.findOne({
          appointmentId: appointmentObjectId,
          status: { $in: [...PAID_PAYMENT_STATUSES] },
        })
          .sort({ createdAt: 1, _id: 1 })
          .exec();
        return existing ? toPaymentRecord(existing) : null;
      };

      const classifyExisting = (
        payment: PaymentRecord,
      ): CollectPayAtClinicResult =>
        payment.method === "pay_at_clinic"
          ? { status: "already-collected", payment }
          : { status: "other-payment-exists", payment };

      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await withTransaction(async (session) => {
            const idempotency = await IdempotencyRecord.findOne({
              scope: PAY_AT_CLINIC_SCOPE,
              userId: operatorObjectId,
              key: command.appointmentId,
            })
              .session(session)
              .exec();
            if (idempotency) {
              const replay = await findPaymentDocumentById(
                idempotency.resourceId.toString(),
                session,
              );
              if (replay) {
                return {
                  status: "already-collected",
                  payment: toPaymentRecord(replay),
                };
              }
            }

            const existingPaid = await Payment.findOne({
              appointmentId: appointmentObjectId,
              status: { $in: [...PAID_PAYMENT_STATUSES] },
            })
              .sort({ createdAt: 1, _id: 1 })
              .session(session)
              .exec();
            if (existingPaid) {
              if (existingPaid.method === "pay_at_clinic") {
                return {
                  status: "already-collected",
                  payment: toPaymentRecord(existingPaid),
                };
              }
              return {
                status: "other-payment-exists",
                payment: toPaymentRecord(existingPaid),
              };
            }

            const [payment] = await Payment.create(
              [
                {
                  appointmentId: appointmentObjectId,
                  patientId: toObjectId(command.patientId),
                  operatorId: operatorObjectId,
                  amountPoisha: command.amountPoisha,
                  currency: CURRENCY_CODE,
                  method: "pay_at_clinic",
                  status: "paid",
                  paidAt: command.now,
                  refundedAmountPoisha: 0,
                },
              ],
              { session },
            );
            if (!payment) {
              throw new Error("Pay-at-Clinic payment creation returned no document.");
            }
            await AuditLog.create(
              [
                toAuditLogDocument({
                  ...command.audit,
                  entityId: payment._id.toString(),
                }),
              ],
              { session },
            );
            await IdempotencyRecord.create(
              [
                {
                  scope: PAY_AT_CLINIC_SCOPE,
                  userId: operatorObjectId,
                  key: command.appointmentId,
                  requestHash: `pay_at_clinic:${command.appointmentId}`,
                  resourceType: "Payment",
                  resourceId: payment._id,
                },
              ],
              { session },
            );
            return { status: "collected", payment: toPaymentRecord(payment) };
          });
        } catch (error) {
          if (!isDuplicateKeyError(error) && !isTransientTransactionError(error)) {
            throw error;
          }
          const existing = await findCollectedPayment();
          if (existing) {
            return classifyExisting(existing);
          }
          if (attempt === 2) {
            throw error;
          }
        }
      }
      throw new Error("Pay-at-Clinic collection retry loop exhausted.");
    },

    async appendAudit(audit: AuditLogInput) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },
  };
  return repository;
}
