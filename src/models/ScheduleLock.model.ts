import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const SCHEDULE_LOCK_MODEL_NAME = "ScheduleLock" as const;

/**
 * UUID v4 format for server-generated lock ownership tokens. Future scheduling
 * services should generate a new token with `crypto.randomUUID()` per
 * acquisition attempt.
 */
export const SCHEDULE_LOCK_OWNER_TOKEN_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface ScheduleLockFields {
  operatorId: Types.ObjectId;
  ownerToken: string;
  active: boolean;
  acquiredAt: Date;
  expiresAt: Date;
  releasedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const scheduleLockSchema = new Schema<ScheduleLockFields>(
  {
    // Per-operator serialization anchor. The referenced User must have the
    // operator role; role and ownership checks belong to future services.
    operatorId: objectIdRef("User"),
    ownerToken: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: [
        SCHEDULE_LOCK_OWNER_TOKEN_PATTERN,
        "ownerToken must be a UUID v4",
      ],
      select: false,
    },
    active: {
      type: Boolean,
      required: true,
      default: true,
    },
    acquiredAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    // Required but intentionally has no default duration. The approved lease
    // policy (duration, renewal, takeover) must be supplied by the service
    // once that design is approved.
    expiresAt: {
      type: Date,
      required: true,
    },
    releasedAt: {
      type: Date,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

scheduleLockSchema.pre("validate", function () {
  if (
    this.acquiredAt &&
    this.expiresAt &&
    this.expiresAt.getTime() <= this.acquiredAt.getTime()
  ) {
    this.invalidate("expiresAt", "expiresAt must be later than acquiredAt");
  }
});

applyModelConventions(scheduleLockSchema, {
  sensitiveFields: ["ownerToken"],
});

// One retained lock record per operator, reused across acquisitions. Unique
// operatorId enables atomic single-document acquisition/takeover.
scheduleLockSchema.index(
  { operatorId: 1 },
  { unique: true, name: "uniq_schedule_locks_operator_id" },
);

// Deliberately no TTL index: lease cleanup/takeover semantics are unresolved
// and must not be inferred from the 10-minute online booking hold.

export const ScheduleLock = registerModel<ScheduleLockFields>(
  SCHEDULE_LOCK_MODEL_NAME,
  COLLECTION_NAMES.scheduleLocks,
  scheduleLockSchema,
);

export type ScheduleLockDocument = HydratedDocument<ScheduleLockFields>;
