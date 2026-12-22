import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  AUDIT_ACTOR_TYPES,
  USER_ROLES,
  type AuditActorType,
  type UserRole,
} from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const AUDIT_LOG_MODEL_NAME = "AuditLog" as const;
export const AUDIT_LOG_ACTION_MAX_LENGTH = 100;
export const AUDIT_LOG_ENTITY_TYPE_MAX_LENGTH = 100;
export const AUDIT_LOG_REDACTED_SUMMARY_MAX_LENGTH = 2000;

export interface AuditLogFields {
  actorType: AuditActorType;
  actorId?: Types.ObjectId;
  actorRole?: UserRole;
  action: string;
  entityType: string;
  entityId: Types.ObjectId;
  redactedSummary: string;
  createdAt: Date;
  updatedAt: Date;
}

const auditLogSchema = new Schema<AuditLogFields>(
  {
    actorType: {
      type: String,
      enum: [...AUDIT_ACTOR_TYPES],
      required: true,
      immutable: true,
    },
    actorId: {
      ...objectIdRef("User", false),
      immutable: true,
    },
    actorRole: {
      type: String,
      enum: [...USER_ROLES],
      immutable: true,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      maxlength: AUDIT_LOG_ACTION_MAX_LENGTH,
      immutable: true,
    },
    entityType: {
      type: String,
      required: true,
      trim: true,
      maxlength: AUDIT_LOG_ENTITY_TYPE_MAX_LENGTH,
      immutable: true,
    },
    entityId: {
      type: Schema.Types.ObjectId,
      required: true,
      immutable: true,
    },
    // Only a caller-redacted summary belongs here; never store raw tokens,
    // passwords, medical document contents, or gateway payloads.
    redactedSummary: {
      type: String,
      required: true,
      trim: true,
      maxlength: AUDIT_LOG_REDACTED_SUMMARY_MAX_LENGTH,
      immutable: true,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(auditLogSchema);

auditLogSchema.index(
  { entityType: 1, entityId: 1, createdAt: -1 },
  { name: "idx_audit_logs_entity_created" },
);

auditLogSchema.index(
  { actorId: 1, createdAt: -1 },
  { name: "idx_audit_logs_actor_created" },
);

auditLogSchema.index(
  { action: 1, createdAt: -1 },
  { name: "idx_audit_logs_action_created" },
);

// No TTL index: legal retention periods are not approved. No update/delete
// workflow methods are defined; append-only behavior is enforced by services
// and database permissions, with immutable schema paths as defense in depth.

export const AuditLog = registerModel<AuditLogFields>(
  AUDIT_LOG_MODEL_NAME,
  COLLECTION_NAMES.auditLogs,
  auditLogSchema,
);

export type AuditLogDocument = HydratedDocument<AuditLogFields>;
