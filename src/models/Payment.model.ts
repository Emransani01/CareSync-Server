import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type PaymentMethod,
  type PaymentStatus,
} from "./shared/enums.js";
import {
  CURRENCY_CODE,
  poishaValidator,
} from "./shared/money.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const PAYMENT_MODEL_NAME = "Payment" as const;

export interface PaymentFields {
  appointmentId: Types.ObjectId;
  patientId: Types.ObjectId;
  operatorId: Types.ObjectId;
  amountPoisha: number;
  currency: typeof CURRENCY_CODE;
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

const paymentSchema = new Schema<PaymentFields>(
  {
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
    method: {
      type: String,
      enum: [...PAYMENT_METHODS],
      required: true,
    },
    status: {
      type: String,
      enum: [...PAYMENT_STATUSES],
      required: true,
      default: "pending",
    },
    tranId: {
      type: String,
      trim: true,
    },
    stripeCheckoutSessionId: {
      type: String,
      trim: true,
    },
    stripePaymentIntentId: {
      type: String,
      trim: true,
    },
    paidAt: {
      type: Date,
    },
    failedAt: {
      type: Date,
    },
    refundedAmountPoisha: {
      type: Number,
      required: true,
      default: 0,
      validate: poishaValidator,
    },
    refundedAt: {
      type: Date,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

paymentSchema.pre("validate", function () {
  if (
    typeof this.amountPoisha === "number" &&
    typeof this.refundedAmountPoisha === "number" &&
    this.refundedAmountPoisha > this.amountPoisha
  ) {
    this.invalidate(
      "refundedAmountPoisha",
      "refundedAmountPoisha cannot exceed amountPoisha",
    );
  }
});

applyModelConventions(paymentSchema);

// Sparse unique index allows pay-at-clinic/pending payments without a
// transaction ID while protecting every assigned gateway transaction ID.
paymentSchema.index(
  { tranId: 1 },
  { unique: true, sparse: true, name: "uniq_payments_tran_id" },
);

paymentSchema.index(
  { stripeCheckoutSessionId: 1 },
  { unique: true, sparse: true, name: "uniq_payments_stripe_checkout_session_id" },
);

paymentSchema.index(
  { stripePaymentIntentId: 1 },
  { unique: true, sparse: true, name: "uniq_payments_stripe_payment_intent_id" },
);

// At most one pending payment per appointment: concurrent initiations (with
// different or absent idempotency keys) cannot create two open Checkout
// attempts. Paid/failed/cancelled history remains unlimited.
paymentSchema.index(
  { appointmentId: 1 },
  {
    unique: true,
    name: "uniq_payments_one_pending_per_appointment",
    partialFilterExpression: { status: "pending" },
  },
);

paymentSchema.index(
  { patientId: 1, createdAt: -1 },
  { name: "idx_payments_patient_created" },
);

paymentSchema.index(
  { operatorId: 1, status: 1, paidAt: 1 },
  { name: "idx_payments_operator_status_paid_at" },
);

paymentSchema.index(
  { status: 1, paidAt: 1 },
  { name: "idx_payments_status_paid_at" },
);

// Admin transaction audit listing: newest-first pagination and status+date filters.
paymentSchema.index(
  { createdAt: -1 },
  { name: "idx_payments_created_at" },
);

paymentSchema.index(
  { status: 1, createdAt: -1 },
  { name: "idx_payments_status_created_at" },
);

export const Payment = registerModel<PaymentFields>(
  PAYMENT_MODEL_NAME,
  COLLECTION_NAMES.payments,
  paymentSchema,
);

export type PaymentDocument = HydratedDocument<PaymentFields>;
