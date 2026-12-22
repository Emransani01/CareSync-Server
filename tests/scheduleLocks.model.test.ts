import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  ScheduleLock,
  SCHEDULE_LOCK_MODEL_NAME,
  SCHEDULE_LOCK_OWNER_TOKEN_PATTERN,
  type ScheduleLockFields,
} from "../src/models/ScheduleLock.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { mapMongooseError } from "../src/utils/mongooseErrorMapper.js";

const SYNTHETIC_OPERATOR_ID = new Types.ObjectId();
const SYNTHETIC_OWNER_TOKEN = "123e4567-e89b-42d3-a456-426614174000";
const SYNTHETIC_ACQUIRED_AT = new Date("2030-01-01T00:00:00.000Z");
const SYNTHETIC_EXPIRES_AT = new Date("2030-01-01T00:00:30.000Z");

type RawScheduleLockInput = Partial<
  Record<keyof ScheduleLockFields, unknown>
>;

function validScheduleLockInput(
  overrides: Partial<ScheduleLockFields> = {},
): Partial<ScheduleLockFields> {
  return {
    operatorId: SYNTHETIC_OPERATOR_ID,
    ownerToken: SYNTHETIC_OWNER_TOKEN,
    active: true,
    acquiredAt: SYNTHETIC_ACQUIRED_AT,
    expiresAt: SYNTHETIC_EXPIRES_AT,
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawScheduleLockInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new ScheduleLock(
    input as Partial<ScheduleLockFields>,
  )
    .validate()
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("ScheduleLock model registration and conventions", () => {
  it("registers the singular ScheduleLock model with the explicit schedule_locks collection", () => {
    expect(ScheduleLock.modelName).toBe("ScheduleLock");
    expect(SCHEDULE_LOCK_MODEL_NAME).toBe("ScheduleLock");
    expect(ScheduleLock.collection.collectionName).toBe("schedule_locks");
    expect(COLLECTION_NAMES.scheduleLocks).toBe("schedule_locks");
    expect(mongoose.models.ScheduleLock).toBe(ScheduleLock);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(ScheduleLock.schema.options.timestamps).toBe(true);
    expect(ScheduleLock.schema.options.versionKey).toBe(false);
    expect(ScheduleLock.schema.options.strict).toBe(true);
    expect(ScheduleLock.schema.options.autoIndex).toBe(false);
    expect(ScheduleLock.schema.path("createdAt")?.instance).toBe("Date");
    expect(ScheduleLock.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only approved application paths and generated paths", () => {
    const allowedSchemaPaths = [
      "operatorId",
      "ownerToken",
      "active",
      "acquiredAt",
      "expiresAt",
      "releasedAt",
      "_id",
      "createdAt",
      "updatedAt",
    ].sort();

    expect(Object.keys(ScheduleLock.schema.paths).sort()).toEqual(
      allowedSchemaPaths,
    );
  });

  it("defines a unique per-operator index and no TTL index", () => {
    const indexes = ScheduleLock.schema.indexes();
    const operatorIndexes = indexes.filter(
      ([fields]) => "operatorId" in fields,
    );
    const expiryIndexes = indexes.filter(([fields]) => "expiresAt" in fields);

    expect(operatorIndexes).toHaveLength(1);
    expect(operatorIndexes[0]?.[0]).toEqual({ operatorId: 1 });
    expect(operatorIndexes[0]?.[1]).toMatchObject({
      unique: true,
      name: "uniq_schedule_locks_operator_id",
    });

    expect(expiryIndexes).toHaveLength(0);
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("ScheduleLock fields and validation", () => {
  it("accepts a valid per-operator lock record", async () => {
    const lock = new ScheduleLock(validScheduleLockInput());

    await expect(lock.validate()).resolves.toBeUndefined();
    expect(lock.operatorId).toEqual(SYNTHETIC_OPERATOR_ID);
    expect(lock.ownerToken).toBe(SYNTHETIC_OWNER_TOKEN);
    expect(lock.active).toBe(true);
    expect(lock.acquiredAt.toISOString()).toBe(
      SYNTHETIC_ACQUIRED_AT.toISOString(),
    );
    expect(lock.expiresAt.toISOString()).toBe(SYNTHETIC_EXPIRES_AT.toISOString());
    expect(lock.releasedAt).toBeUndefined();
  });

  it("requires operatorId, ownerToken, and expiresAt", async () => {
    const error = await validationErrorFor({
      active: true,
    });

    expect(error.errors.operatorId?.kind).toBe("required");
    expect(error.errors.ownerToken?.kind).toBe("required");
    expect(error.errors.expiresAt?.kind).toBe("required");
  });

  it("defaults active to true and acquiredAt to the current time", async () => {
    const before = Date.now();
    const lock = new ScheduleLock({
      operatorId: SYNTHETIC_OPERATOR_ID,
      ownerToken: SYNTHETIC_OWNER_TOKEN,
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(lock.validate()).resolves.toBeUndefined();
    expect(lock.active).toBe(true);
    expect(lock.acquiredAt).toBeInstanceOf(Date);
    expect(lock.acquiredAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("does not invent a lease duration or default expiresAt", () => {
    const expiresAtPath = ScheduleLock.schema.path("expiresAt");

    expect(expiresAtPath?.options.required).toBe(true);
    expect(expiresAtPath?.options.default).toBeUndefined();
  });

  it("references User through operatorId and rejects invalid ObjectIds", async () => {
    const operatorIdPath = ScheduleLock.schema.path("operatorId");
    expect(operatorIdPath?.instance).toBe("ObjectId");
    expect(operatorIdPath?.options.ref).toBe("User");
    expect(operatorIdPath?.options.required).toBe(true);

    const error = await validationErrorFor(
      validScheduleLockInput({ operatorId: "not-an-object-id" }),
    );
    expect(error.errors.operatorId?.kind).toBe("ObjectId");
  });

  it("validates ownerToken as a UUID v4 and normalizes case", async () => {
    expect(SCHEDULE_LOCK_OWNER_TOKEN_PATTERN.test(SYNTHETIC_OWNER_TOKEN)).toBe(
      true,
    );

    const lock = new ScheduleLock(
      validScheduleLockInput({
        ownerToken: "  A23E4567-E89B-42D3-A456-426614174000  ",
      }),
    );

    await expect(lock.validate()).resolves.toBeUndefined();
    expect(lock.ownerToken).toBe("a23e4567-e89b-42d3-a456-426614174000");
  });

  it("rejects non-v4 or malformed owner tokens", async () => {
    for (const ownerToken of [
      "123e4567-e89b-12d3-a456-426614174000",
      "not-a-uuid",
    ]) {
      const error = await validationErrorFor(
        validScheduleLockInput({ ownerToken }),
      );
      expect(error.errors.ownerToken?.kind).toBe("regexp");
    }
  });

  it("requires expiresAt to be later than acquiredAt", async () => {
    const equal = await validationErrorFor(
      validScheduleLockInput({ expiresAt: SYNTHETIC_ACQUIRED_AT }),
    );
    expect(equal.errors.expiresAt?.kind).toBe("user defined");

    const earlier = await validationErrorFor(
      validScheduleLockInput({
        expiresAt: new Date("2029-12-31T23:59:59.000Z"),
      }),
    );
    expect(earlier.errors.expiresAt?.kind).toBe("user defined");
  });

  it("supports release metadata and inactive state", async () => {
    const releasedAt = new Date("2030-01-01T00:00:10.000Z");
    const lock = new ScheduleLock(
      validScheduleLockInput({ active: false, releasedAt }),
    );

    await expect(lock.validate()).resolves.toBeUndefined();
    expect(lock.active).toBe(false);
    expect(lock.releasedAt?.toISOString()).toBe(releasedAt.toISOString());
  });
});

describe("ScheduleLock security and duplicate safety", () => {
  it("marks ownerToken as required, non-selected, and sensitive", () => {
    const tokenPath = ScheduleLock.schema.path("ownerToken");

    expect(tokenPath?.options.required).toBe(true);
    expect(tokenPath?.options.select).toBe(false);
    expect(tokenPath?.options.unique).not.toBe(true);
  });

  it("removes ownerToken from JSON, plain-object, and stringified serialization", () => {
    const lock = new ScheduleLock(validScheduleLockInput());

    const json = lock.toJSON() as unknown as Record<string, unknown>;
    const plain = lock.toObject() as unknown as Record<string, unknown>;

    expect(json).not.toHaveProperty("ownerToken");
    expect(plain).not.toHaveProperty("ownerToken");
    expect(JSON.stringify(lock)).not.toContain(SYNTHETIC_OWNER_TOKEN);
    expect(JSON.stringify(plain)).not.toContain(SYNTHETIC_OWNER_TOKEN);
    expect(json).toMatchObject({ active: true });
  });

  it("maps a synthetic duplicate operator lock error without exposing values", () => {
    const mapped = mapMongooseError({
      code: 11000,
      keyValue: { operatorId: SYNTHETIC_OPERATOR_ID.toString() },
    });

    expect(mapped).toMatchObject({
      statusCode: 409,
      code: "DUPLICATE_RESOURCE",
      details: { fields: ["operatorId"] },
    });
    expect(JSON.stringify(mapped)).not.toContain(
      SYNTHETIC_OPERATOR_ID.toString(),
    );
  });
});
