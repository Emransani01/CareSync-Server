import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const REFRESH_SESSION_MODEL_NAME = "RefreshSession" as const;

/**
 * UUID v4 format used for a login/session family identifier. Future auth
 * services should generate this with `crypto.randomUUID()`.
 */
export const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface RefreshSessionFields {
  userId: Types.ObjectId;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  revokedAt?: Date;
  replacedBySessionId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const refreshSessionSchema = new Schema<RefreshSessionFields>(
  {
    userId: objectIdRef("User"),
    tokenHash: {
      type: String,
      required: true,
      select: false,
    },
    familyId: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: [UUID_V4_PATTERN, "familyId must be a UUID v4"],
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
    },
    replacedBySessionId: objectIdRef("RefreshSession", false),
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(refreshSessionSchema, {
  sensitiveFields: ["tokenHash"],
});

refreshSessionSchema.index(
  { tokenHash: 1 },
  { unique: true, name: "uniq_refresh_sessions_token_hash" },
);

refreshSessionSchema.index(
  { userId: 1, familyId: 1 },
  { name: "idx_refresh_sessions_user_family" },
);

// TTL cleanup only. Authorization must still check expiresAt server-side
// because MongoDB's TTL monitor does not delete documents immediately.
refreshSessionSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: "ttl_refresh_sessions_expires_at" },
);

export const RefreshSession = registerModel<RefreshSessionFields>(
  REFRESH_SESSION_MODEL_NAME,
  COLLECTION_NAMES.refreshSessions,
  refreshSessionSchema,
);

export type RefreshSessionDocument = HydratedDocument<RefreshSessionFields>;
