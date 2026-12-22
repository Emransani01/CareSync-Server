import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const IDEMPOTENCY_RECORD_MODEL_NAME = "IdempotencyRecord" as const;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

/**
 * Persisted request-deduplication record. A scoped `(scope, userId, key)`
 * triple maps to exactly one created resource and a hash of the normalized
 * request so a replay with different input is rejected instead of silently
 * returning the wrong resource.
 *
 * Retention policy (P3-T4, PAY-006): records are intentionally retained
 * indefinitely for now. They protect financial and booking replay/conflict
 * decisions, so no TTL, expiry field, or cleanup job may be added here until a
 * product-owner-approved retention window and safe cleanup procedure exist.
 * Scopes stay separate (`appointment.create`, `appointment.reschedule`,
 * `payment.initiate`, `payment.pay_at_clinic`); refund idempotency is stored
 * separately in the `refunds` collection with its own unique key.
 */
export interface IdempotencyRecordFields {
  scope: string;
  userId: Types.ObjectId;
  key: string;
  requestHash: string;
  resourceType: string;
  resourceId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const idempotencyRecordSchema = new Schema<IdempotencyRecordFields>(
  {
    scope: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
      immutable: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },
    key: {
      type: String,
      required: true,
      trim: true,
      maxlength: IDEMPOTENCY_KEY_MAX_LENGTH,
      immutable: true,
    },
    requestHash: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
      immutable: true,
    },
    resourceType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
      immutable: true,
    },
    resourceId: {
      type: Schema.Types.ObjectId,
      required: true,
      immutable: true,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(idempotencyRecordSchema);

idempotencyRecordSchema.index(
  { scope: 1, userId: 1, key: 1 },
  { unique: true, name: "uniq_idempotency_scope_user_key" },
);

export const IdempotencyRecord = registerModel<IdempotencyRecordFields>(
  IDEMPOTENCY_RECORD_MODEL_NAME,
  COLLECTION_NAMES.idempotencyRecords,
  idempotencyRecordSchema,
);

export type IdempotencyRecordDocument =
  HydratedDocument<IdempotencyRecordFields>;
