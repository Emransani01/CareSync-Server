import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  AuditLog,
  AUDIT_LOG_ACTION_MAX_LENGTH,
  AUDIT_LOG_ENTITY_TYPE_MAX_LENGTH,
  AUDIT_LOG_MODEL_NAME,
  AUDIT_LOG_REDACTED_SUMMARY_MAX_LENGTH,
  type AuditLogFields,
} from "../src/models/AuditLog.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { AUDIT_ACTOR_TYPES, USER_ROLES } from "../src/models/shared/enums.js";

const ACTOR_ID = new Types.ObjectId();
const ENTITY_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof AuditLogFields, unknown>>;

function validInput(
  overrides: Partial<AuditLogFields> = {},
): Partial<AuditLogFields> {
  return {
    actorType: "user",
    actorId: ACTOR_ID,
    actorRole: "admin",
    action: "appointment.status_changed",
    entityType: "Appointment",
    entityId: ENTITY_ID,
    redactedSummary: "Synthetic redacted audit summary",
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new AuditLog(input as Partial<AuditLogFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("AuditLog model registration and conventions", () => {
  it("registers with the explicit audit_logs collection", () => {
    expect(AuditLog.modelName).toBe("AuditLog");
    expect(AUDIT_LOG_MODEL_NAME).toBe("AuditLog");
    expect(AuditLog.collection.collectionName).toBe("audit_logs");
    expect(COLLECTION_NAMES.auditLogs).toBe("audit_logs");
    expect(mongoose.models.AuditLog).toBe(AuditLog);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(AuditLog.schema.options.timestamps).toBe(true);
    expect(AuditLog.schema.options.versionKey).toBe(false);
    expect(AuditLog.schema.options.strict).toBe(true);
    expect(AuditLog.schema.options.autoIndex).toBe(false);
    expect(AuditLog.schema.path("createdAt")?.instance).toBe("Date");
    expect(AuditLog.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted audit paths", () => {
    expect(Object.keys(AuditLog.schema.paths).sort()).toEqual(
      [
        "actorType",
        "actorId",
        "actorRole",
        "action",
        "entityType",
        "entityId",
        "redactedSummary",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
    for (const path of ["rawPayload", "metadata", "requestBody", "ipAddress"]) {
      expect(AuditLog.schema.path(path)).toBeUndefined();
    }
  });

  it("defines entity, actor, and action query indexes with no TTL", () => {
    const indexes = AuditLog.schema.indexes();
    expect(
      indexes.find(
        ([fields]) =>
          "entityType" in fields &&
          "entityId" in fields &&
          "createdAt" in fields,
      )?.[0],
    ).toEqual({ entityType: 1, entityId: 1, createdAt: -1 });
    expect(
      indexes.find(
        ([fields]) => "actorId" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_audit_logs_actor_created" });
    expect(
      indexes.find(
        ([fields]) => "action" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_audit_logs_action_created" });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });

  it("marks audit fields immutable and defines no append-only workflow statics", () => {
    for (const field of [
      "actorType",
      "actorId",
      "actorRole",
      "action",
      "entityType",
      "entityId",
      "redactedSummary",
    ]) {
      expect(AuditLog.schema.path(field)?.options.immutable).toBe(true);
    }
    expect(Object.keys(AuditLog.schema.statics)).toEqual([]);
  });
});

describe("AuditLog fields, actor references, and validation", () => {
  it("accepts a valid user-attributed audit record", async () => {
    const auditLog = new AuditLog(validInput());
    await expect(auditLog.validate()).resolves.toBeUndefined();
    expect(auditLog.actorType).toBe("user");
    expect(auditLog.actorId).toEqual(ACTOR_ID);
    expect(auditLog.entityId).toEqual(ENTITY_ID);
  });

  it("requires actorType and supports system actors without an actorId", async () => {
    const auditLog = new AuditLog(
      validInput({
        actorType: "system",
        actorId: undefined,
        actorRole: undefined,
      }),
    );
    await expect(auditLog.validate()).resolves.toBeUndefined();
    expect(auditLog.actorType).toBe("system");
    expect(auditLog.actorId).toBeUndefined();
    expect(auditLog.actorRole).toBeUndefined();

    for (const actorType of AUDIT_ACTOR_TYPES) {
      await expect(
        new AuditLog(validInput({ actorType })).validate(),
      ).resolves.toBeUndefined();
    }

    const missing = await validationErrorFor(
      validInput({ actorType: undefined as never }),
    );
    expect(missing.errors.actorType?.kind).toBe("required");
  });

  it("requires action, entityType, entityId, and redactedSummary", async () => {
    const error = await validationErrorFor({
      actorType: "system",
    });
    for (const field of [
      "action",
      "entityType",
      "entityId",
      "redactedSummary",
    ]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
  });

  it("references User for actorId and keeps entityId polymorphic", () => {
    expect(AuditLog.schema.path("actorId")?.options.ref).toBe("User");
    const entityIdPath = AuditLog.schema.path("entityId");
    expect(entityIdPath?.instance).toBe("ObjectId");
    expect(entityIdPath?.options.ref).toBeUndefined();
  });

  it("rejects invalid ObjectId values", async () => {
    const error = await validationErrorFor({
      ...validInput(),
      actorId: "bad",
      entityId: "bad",
    });
    expect(error.errors.actorId?.kind).toBe("ObjectId");
    expect(error.errors.entityId?.kind).toBe("ObjectId");
  });

  it("validates actorType and actorRole enums", async () => {
    for (const actorRole of USER_ROLES) {
      await expect(
        new AuditLog(validInput({ actorRole })).validate(),
      ).resolves.toBeUndefined();
    }

    const actorType = await validationErrorFor(
      validInput({ actorType: "service" as never }),
    );
    expect(actorType.errors.actorType?.kind).toBe("enum");

    const actorRole = await validationErrorFor(
      validInput({ actorRole: "superadmin" as never }),
    );
    expect(actorRole.errors.actorRole?.kind).toBe("enum");
  });

  it("trims text fields and enforces audit field length limits", async () => {
    const auditLog = new AuditLog(
      validInput({
        action: "  appointment.status_changed  ",
        entityType: "  Appointment  ",
        redactedSummary: "  Synthetic summary  ",
      }),
    );
    expect(auditLog.action).toBe("appointment.status_changed");
    expect(auditLog.entityType).toBe("Appointment");
    expect(auditLog.redactedSummary).toBe("Synthetic summary");

    const tooLong = await validationErrorFor(
      validInput({
        action: "x".repeat(AUDIT_LOG_ACTION_MAX_LENGTH + 1),
        entityType: "x".repeat(AUDIT_LOG_ENTITY_TYPE_MAX_LENGTH + 1),
        redactedSummary: "x".repeat(
          AUDIT_LOG_REDACTED_SUMMARY_MAX_LENGTH + 1,
        ),
      }),
    );
    expect(tooLong.errors.action?.kind).toBe("maxlength");
    expect(tooLong.errors.entityType?.kind).toBe("maxlength");
    expect(tooLong.errors.redactedSummary?.kind).toBe("maxlength");
  });
});
