import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const PAYMENT_RECOVERY_MODEL_NAME = "PaymentRecovery" as const;

export const PAYMENT_RECOVERY_DETAILS_MAX_LENGTH = 1000;
export const PAYMENT_RECOVERY_NOTE_MAX_LENGTH = 500;

/**
 * Durable financial recovery reasons. Every entry represents a captured or
 * potentially captured provider payment that could not be applied normally.
 */
export const PAYMENT_RECOVERY_REASONS = [
  "late_paid_booking_not_confirmed",
  "duplicate_capture",
  "paid_after_terminal_state",
  "unknown_paid_event",
  "provider_identity_mismatch",
  "provider_record_missing",
] as const;
export type PaymentRecoveryReason =
  (typeof PAYMENT_RECOVERY_REASONS)[number];

export const PAYMENT_RECOVERY_STATUSES = [
  "open",
  "resolved",
  "ignored",
] as const;
export type PaymentRecoveryStatus =
  (typeof PAYMENT_RECOVERY_STATUSES)[number];

export interface PaymentRecoveryFields {
  /** Deterministic natural key that makes recovery creation idempotent. */
  dedupeKey: string;
  reason: PaymentRecoveryReason;
  status: PaymentRecoveryStatus;
  paymentId?: Types.ObjectId;
  appointmentId?: Types.ObjectId;
  patientId?: Types.ObjectId;
  operatorId?: Types.ObjectId;
  provider: string;
  providerEventId?: string;
  tranId?: string;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
  amountPoisha?: number;
  currency?: string;
  details?: string;
  resolutionNote?: string;
  resolvedBy?: Types.ObjectId;
  resolvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const paymentRecoverySchema = new Schema<PaymentRecoveryFields>(
  {
    dedupeKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    reason: {
      type: String,
      enum: [...PAYMENT_RECOVERY_REASONS],
      required: true,
    },
    status: {
      type: String,
      enum: [...PAYMENT_RECOVERY_STATUSES],
      default: "open",
      required: true,
    },
    paymentId: objectIdRef("Payment", false),
    appointmentId: objectIdRef("Appointment", false),
    patientId: objectIdRef("User", false),
    operatorId: objectIdRef("User", false),
    provider: {
      type: String,
      required: true,
      trim: true,
      maxlength: 32,
    },
    providerEventId: { type: String, trim: true, maxlength: 200 },
    tranId: { type: String, trim: true, maxlength: 200 },
    stripeCheckoutSessionId: { type: String, trim: true, maxlength: 200 },
    stripePaymentIntentId: { type: String, trim: true, maxlength: 200 },
    amountPoisha: { type: Number, min: 0 },
    currency: { type: String, trim: true, uppercase: true, maxlength: 8 },
    details: {
      type: String,
      trim: true,
      maxlength: PAYMENT_RECOVERY_DETAILS_MAX_LENGTH,
    },
    resolutionNote: {
      type: String,
      trim: true,
      maxlength: PAYMENT_RECOVERY_NOTE_MAX_LENGTH,
    },
    resolvedBy: objectIdRef("User", false),
    resolvedAt: { type: Date },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(paymentRecoverySchema);

paymentRecoverySchema.index(
  { dedupeKey: 1 },
  { unique: true, name: "uniq_payment_recoveries_dedupe_key" },
);

paymentRecoverySchema.index(
  { status: 1, createdAt: -1 },
  { name: "idx_payment_recoveries_status_created" },
);

paymentRecoverySchema.index(
  { paymentId: 1, createdAt: -1 },
  { name: "idx_payment_recoveries_payment_created" },
);

export const PaymentRecovery = registerModel<PaymentRecoveryFields>(
  PAYMENT_RECOVERY_MODEL_NAME,
  COLLECTION_NAMES.paymentRecoveries,
  paymentRecoverySchema,
);

export type PaymentRecoveryDocument = HydratedDocument<PaymentRecoveryFields>;
