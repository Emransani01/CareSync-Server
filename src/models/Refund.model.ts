import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { REFUND_STATUSES, type RefundStatus } from "./shared/enums.js";
import {
  CURRENCY_CODE,
  isValidPoisha,
  poishaValidator,
} from "./shared/money.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const REFUND_MODEL_NAME = "Refund" as const;
export const REFUND_REASON_MAX_LENGTH = 1000;
export const REFUND_IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const REFUND_NOTES_MAX_LENGTH = 2000;

export interface RefundFields {
  paymentId: Types.ObjectId;
  appointmentId: Types.ObjectId;
  patientId: Types.ObjectId;
  operatorId: Types.ObjectId;
  amountPoisha: number;
  currency: typeof CURRENCY_CODE;
  reason?: string;
  idempotencyKey: string;
  status: RefundStatus;
  gatewayRefundId?: string;
  requestedBy?: Types.ObjectId;
  processedBy?: Types.ObjectId;
  processedAt?: Date;
  completedAt?: Date;
  failedAt?: Date;
  /** Last authoritative provider reconciliation attempt. */
  lastReconciledAt?: Date;
  /** Provider failure code from the last terminal provider outcome. */
  providerFailureCode?: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Pure ledger check for a new refund amount. Service workflows must still
 * perform this check and the write atomically against persisted refunds.
 */
export function isRefundWithinRemainingAmount(
  amountPoisha: number,
  alreadyRefundedPoisha: number,
  paymentAmountPoisha: number,
): boolean {
  return (
    isValidPoisha(amountPoisha) &&
    isValidPoisha(alreadyRefundedPoisha) &&
    isValidPoisha(paymentAmountPoisha) &&
    amountPoisha <= paymentAmountPoisha - alreadyRefundedPoisha
  );
}

const refundSchema = new Schema<RefundFields>(
  {
    paymentId: objectIdRef("Payment"),
    appointmentId: objectIdRef("Appointment"),
    patientId: objectIdRef("User"),
    operatorId: objectIdRef("User"),
    amountPoisha: {
      type: Number,
      required: true,
      validate: poishaValidator,
    },
    currency: {
      type: String,
      enum: [CURRENCY_CODE],
      required: true,
      default: CURRENCY_CODE,
    },
    reason: {
      type: String,
      trim: true,
      maxlength: REFUND_REASON_MAX_LENGTH,
    },
    // Client/service supplied idempotency key; uniqueness is enforced by the
    // database index below, not by application code alone.
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: REFUND_IDEMPOTENCY_KEY_MAX_LENGTH,
    },
    status: {
      type: String,
      enum: [...REFUND_STATUSES],
      required: true,
      default: "pending",
    },
    gatewayRefundId: {
      type: String,
      trim: true,
    },
    requestedBy: objectIdRef("User", false),
    processedBy: objectIdRef("User", false),
    processedAt: {
      type: Date,
    },
    completedAt: {
      type: Date,
    },
    failedAt: {
      type: Date,
    },
    lastReconciledAt: {
      type: Date,
    },
    providerFailureCode: {
      type: String,
      trim: true,
      maxlength: 200,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: REFUND_NOTES_MAX_LENGTH,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(refundSchema);

refundSchema.index(
  { idempotencyKey: 1 },
  { unique: true, name: "uniq_refunds_idempotency_key" },
);

refundSchema.index(
  { gatewayRefundId: 1 },
  {
    unique: true,
    sparse: true,
    name: "uniq_refunds_gateway_refund_id",
  },
);

refundSchema.index(
  { paymentId: 1, status: 1 },
  { name: "idx_refunds_payment_status" },
);

refundSchema.index(
  { appointmentId: 1 },
  { name: "idx_refunds_appointment" },
);

export const Refund = registerModel<RefundFields>(
  REFUND_MODEL_NAME,
  COLLECTION_NAMES.refunds,
  refundSchema,
);

export type RefundDocument = HydratedDocument<RefundFields>;
