import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  RefreshSession,
  REFRESH_SESSION_MODEL_NAME,
  UUID_V4_PATTERN,
  type RefreshSessionFields,
} from "../src/models/RefreshSession.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { mapMongooseError } from "../src/utils/mongooseErrorMapper.js";

const SYNTHETIC_USER_ID = new Types.ObjectId();
const SYNTHETIC_REPLACEMENT_ID = new Types.ObjectId();
const SYNTHETIC_FAMILY_ID = "123e4567-e89b-42d3-a456-426614174000";
const SYNTHETIC_TOKEN_HASH = "a".repeat(64);
const SYNTHETIC_EXPIRES_AT = new Date("2030-01-01T00:00:00.000Z");

function validSessionInput(
  overrides: Partial<RefreshSessionFields> = {},
): Partial<RefreshSessionFields> {
  return {
    userId: SYNTHETIC_USER_ID,
    tokenHash: SYNTHETIC_TOKEN_HASH,
    familyId: SYNTHETIC_FAMILY_ID,
    expiresAt: SYNTHETIC_EXPIRES_AT,
    ...overrides,
  };
}

type RawSessionInput = Partial<Record<keyof RefreshSessionFields, unknown>>;

async function validationErrorFor(
  input: RawSessionInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new RefreshSession(
    input as Partial<RefreshSessionFields>,
  )
    .validate()
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("RefreshSession model registration and conventions", () => {
  it("registers the singular RefreshSession model with the explicit collection", () => {
    expect(RefreshSession.modelName).toBe("RefreshSession");
    expect(REFRESH_SESSION_MODEL_NAME).toBe("RefreshSession");
    expect(RefreshSession.collection.collectionName).toBe("refresh_sessions");
    expect(COLLECTION_NAMES.refreshSessions).toBe("refresh_sessions");
    expect(mongoose.models.RefreshSession).toBe(RefreshSession);
  });

  it("uses shared schema options, UTC timestamps, and safe index default", () => {
    expect(RefreshSession.schema.options.timestamps).toBe(true);
    expect(RefreshSession.schema.options.versionKey).toBe(false);
    expect(RefreshSession.schema.options.strict).toBe(true);
    expect(RefreshSession.schema.options.autoIndex).toBe(false);

    expect(RefreshSession.schema.path("createdAt")?.instance).toBe("Date");
    expect(RefreshSession.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines the approved indexes with stable names", () => {
    const indexes = RefreshSession.schema.indexes();
    const tokenHashIndexes = indexes.filter(([fields]) => "tokenHash" in fields);
    const userFamilyIndexes = indexes.filter(
      ([fields]) => "userId" in fields && "familyId" in fields,
    );
    const expiryIndexes = indexes.filter(([fields]) => "expiresAt" in fields);

    expect(tokenHashIndexes).toHaveLength(1);
    expect(tokenHashIndexes[0]?.[0]).toEqual({ tokenHash: 1 });
    expect(tokenHashIndexes[0]?.[1]).toMatchObject({
      unique: true,
      name: "uniq_refresh_sessions_token_hash",
    });

    expect(userFamilyIndexes).toHaveLength(1);
    expect(userFamilyIndexes[0]?.[0]).toEqual({ userId: 1, familyId: 1 });
    expect(userFamilyIndexes[0]?.[1]).toMatchObject({
      name: "idx_refresh_sessions_user_family",
    });
    expect(userFamilyIndexes[0]?.[1]?.unique).not.toBe(true);

    expect(expiryIndexes).toHaveLength(1);
    expect(expiryIndexes[0]?.[0]).toEqual({ expiresAt: 1 });
    expect(expiryIndexes[0]?.[1]).toMatchObject({
      expireAfterSeconds: 0,
      name: "ttl_refresh_sessions_expires_at",
    });
  });

  it("does not define unapproved metadata or raw-token fields", () => {
    for (const omittedField of [
      "userAgent",
      "ipHash",
      "revokedReason",
      "familyExpiresAt",
      "refreshToken",
      "rawToken",
    ]) {
      expect(RefreshSession.schema.path(omittedField)).toBeUndefined();
    }
  });

  it("defines only approved application paths and expected Mongoose-generated paths", () => {
    const allowedSchemaPaths = [
      "userId",
      "tokenHash",
      "familyId",
      "expiresAt",
      "revokedAt",
      "replacedBySessionId",
      "_id",
      "createdAt",
      "updatedAt",
    ].sort();

    expect(Object.keys(RefreshSession.schema.paths).sort()).toEqual(
      allowedSchemaPaths,
    );
  });
});

describe("RefreshSession required fields and relationships", () => {
  it("accepts a valid session document", async () => {
    const session = new RefreshSession(validSessionInput());

    await expect(session.validate()).resolves.toBeUndefined();
    expect(session.userId).toEqual(SYNTHETIC_USER_ID);
    expect(session.tokenHash).toBe(SYNTHETIC_TOKEN_HASH);
    expect(session.familyId).toBe(SYNTHETIC_FAMILY_ID);
    expect(session.expiresAt.toISOString()).toBe(
      SYNTHETIC_EXPIRES_AT.toISOString(),
    );
    expect(session.revokedAt).toBeUndefined();
    expect(session.replacedBySessionId).toBeUndefined();
  });

  it("requires userId, tokenHash, familyId, and expiresAt", async () => {
    const error = await validationErrorFor({
      userId: undefined,
      tokenHash: undefined,
      familyId: undefined,
      expiresAt: undefined,
    });

    expect(error.errors.userId?.kind).toBe("required");
    expect(error.errors.tokenHash?.kind).toBe("required");
    expect(error.errors.familyId?.kind).toBe("required");
    expect(error.errors.expiresAt?.kind).toBe("required");
  });

  it("references User through userId and does not make userId unique", () => {
    const userIdPath = RefreshSession.schema.path("userId");

    expect(userIdPath?.instance).toBe("ObjectId");
    expect(userIdPath?.options.ref).toBe("User");
    expect(userIdPath?.options.required).toBe(true);
    expect(userIdPath?.options.unique).not.toBe(true);
  });

  it("rejects an invalid ObjectId cast for userId", async () => {
    const error = await validationErrorFor({
      ...validSessionInput(),
      userId: "not-an-object-id",
    });

    expect(error.errors.userId?.kind).toBe("ObjectId");
  });

  it("allows multiple sessions for the same user", async () => {
    const first = new RefreshSession(
      validSessionInput({ tokenHash: "b".repeat(64) }),
    );
    const second = new RefreshSession(
      validSessionInput({
        tokenHash: "c".repeat(64),
        familyId: "223e4567-e89b-42d3-a456-426614174000",
      }),
    );

    await expect(first.validate()).resolves.toBeUndefined();
    await expect(second.validate()).resolves.toBeUndefined();
    expect(first.userId).toEqual(second.userId);
  });

  it("supports optional revocation and replacement references", async () => {
    const revokedAt = new Date("2026-02-03T04:05:06.000Z");
    const session = new RefreshSession(
      validSessionInput({
        revokedAt,
        replacedBySessionId: SYNTHETIC_REPLACEMENT_ID,
      }),
    );

    await expect(session.validate()).resolves.toBeUndefined();
    expect(session.revokedAt?.toISOString()).toBe(revokedAt.toISOString());
    expect(session.replacedBySessionId).toEqual(SYNTHETIC_REPLACEMENT_ID);

    const replacementPath = RefreshSession.schema.path("replacedBySessionId");
    expect(replacementPath?.instance).toBe("ObjectId");
    expect(replacementPath?.options.ref).toBe("RefreshSession");
    expect(replacementPath?.options.required).toBe(false);
  });

  it("rejects an invalid ObjectId cast for replacedBySessionId", async () => {
    const error = await validationErrorFor({
      ...validSessionInput(),
      replacedBySessionId: "not-an-object-id",
    });

    expect(error.errors.replacedBySessionId?.kind).toBe("ObjectId");
  });

  it("rejects invalid revokedAt date values", async () => {
    for (const revokedAt of ["not-a-date", new Date("invalid")]) {
      const error = await validationErrorFor({
        ...validSessionInput(),
        revokedAt,
      });

      expect(error.errors.revokedAt?.kind).toBe("date");
    }
  });

  it("rejects invalid expiresAt date values", async () => {
    for (const expiresAt of ["not-a-date", new Date("invalid")]) {
      const error = await validationErrorFor({
        ...validSessionInput(),
        expiresAt,
      });

      expect(error.errors.expiresAt?.kind).toBe("date");
    }
  });
});

describe("RefreshSession family identifier and token hash", () => {
  it("accepts a UUID v4 family identifier and normalizes case", async () => {
    expect(UUID_V4_PATTERN.test(SYNTHETIC_FAMILY_ID)).toBe(true);

    const session = new RefreshSession(
      validSessionInput({
        familyId: "  A23E4567-E89B-42D3-A456-426614174000  ",
      }),
    );

    await expect(session.validate()).resolves.toBeUndefined();
    expect(session.familyId).toBe("a23e4567-e89b-42d3-a456-426614174000");
  });

  it("rejects non-v4 or malformed family identifiers", async () => {
    const nonV4 = await validationErrorFor(
      validSessionInput({ familyId: "123e4567-e89b-12d3-a456-426614174000" }),
    );
    expect(nonV4.errors.familyId?.kind).toBe("regexp");

    const malformed = await validationErrorFor(
      validSessionInput({ familyId: "not-a-uuid" }),
    );
    expect(malformed.errors.familyId?.kind).toBe("regexp");
  });

  it("marks tokenHash as required, non-selected, and sensitive", () => {
    const tokenPath = RefreshSession.schema.path("tokenHash");

    expect(tokenPath?.options.required).toBe(true);
    expect(tokenPath?.options.select).toBe(false);
    expect(tokenPath?.options.unique).not.toBe(true);
  });

  it("removes tokenHash from JSON, object, and stringified serialization", () => {
    const session = new RefreshSession(validSessionInput());

    const json = session.toJSON() as unknown as Record<string, unknown>;
    const plain = session.toObject() as unknown as Record<string, unknown>;

    expect(json).not.toHaveProperty("tokenHash");
    expect(plain).not.toHaveProperty("tokenHash");
    expect(json).not.toHaveProperty("__v");
    expect(plain).not.toHaveProperty("__v");
    expect(JSON.stringify(session)).not.toContain(SYNTHETIC_TOKEN_HASH);
    expect(JSON.stringify(plain)).not.toContain(SYNTHETIC_TOKEN_HASH);
    expect(json).not.toHaveProperty("refreshToken");
    expect(json).not.toHaveProperty("rawToken");
    expect(json).toMatchObject({
      familyId: SYNTHETIC_FAMILY_ID,
      expiresAt: SYNTHETIC_EXPIRES_AT,
    });
  });

  it("maps a synthetic duplicate token-hash error without exposing the hash", () => {
    const mapped = mapMongooseError({
      code: 11000,
      keyValue: { tokenHash: SYNTHETIC_TOKEN_HASH },
    });

    expect(mapped).toMatchObject({
      statusCode: 409,
      code: "DUPLICATE_RESOURCE",
      details: { fields: ["tokenHash"] },
    });
    expect(JSON.stringify(mapped)).not.toContain(SYNTHETIC_TOKEN_HASH);
  });
});
