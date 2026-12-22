import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Favorite,
  FAVORITE_MODEL_NAME,
  type FavoriteFields,
} from "../src/models/Favorite.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { FAVORITE_TARGET_TYPES } from "../src/models/shared/enums.js";

const USER_ID = new Types.ObjectId();
const TARGET_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof FavoriteFields, unknown>>;

function validInput(
  overrides: Partial<FavoriteFields> = {},
): Partial<FavoriteFields> {
  return {
    userId: USER_ID,
    targetType: "operator",
    targetId: TARGET_ID,
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Favorite(input as Partial<FavoriteFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Favorite model registration and conventions", () => {
  it("registers with the explicit favorites collection", () => {
    expect(Favorite.modelName).toBe("Favorite");
    expect(FAVORITE_MODEL_NAME).toBe("Favorite");
    expect(Favorite.collection.collectionName).toBe("favorites");
    expect(COLLECTION_NAMES.favorites).toBe("favorites");
    expect(mongoose.models.Favorite).toBe(Favorite);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Favorite.schema.options.timestamps).toBe(true);
    expect(Favorite.schema.options.versionKey).toBe(false);
    expect(Favorite.schema.options.strict).toBe(true);
    expect(Favorite.schema.options.autoIndex).toBe(false);
    expect(Favorite.schema.path("createdAt")?.instance).toBe("Date");
    expect(Favorite.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted paths", () => {
    expect(Object.keys(Favorite.schema.paths).sort()).toEqual(
      [
        "userId",
        "targetType",
        "targetId",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines the unique user/target index and target lookup index with no TTL", () => {
    const indexes = Favorite.schema.indexes();
    const unique = indexes.find(
      ([fields]) =>
        "userId" in fields && "targetType" in fields && "targetId" in fields,
    );
    expect(unique?.[0]).toEqual({
      userId: 1,
      targetType: 1,
      targetId: 1,
    });
    expect(unique?.[1]).toMatchObject({
      unique: true,
      name: "uniq_favorites_user_target",
    });

    const target = indexes.find(
      ([fields]) =>
        "targetType" in fields &&
        "targetId" in fields &&
        !("userId" in fields),
    );
    expect(target?.[0]).toEqual({ targetType: 1, targetId: 1 });
    expect(target?.[1]).toMatchObject({ name: "idx_favorites_target" });

    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("Favorite fields and validation", () => {
  it("accepts favorites for each approved target type", async () => {
    for (const targetType of FAVORITE_TARGET_TYPES) {
      const favorite = new Favorite(validInput({ targetType }));
      await expect(favorite.validate()).resolves.toBeUndefined();
      expect(favorite.targetType).toBe(targetType);
    }
  });

  it("requires userId, targetType, and targetId", async () => {
    const error = await validationErrorFor({});
    for (const field of ["userId", "targetType", "targetId"]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
  });

  it("references User for userId and leaves targetId polymorphic", () => {
    expect(Favorite.schema.path("userId")?.options.ref).toBe("User");
    const targetIdPath = Favorite.schema.path("targetId");
    expect(targetIdPath?.instance).toBe("ObjectId");
    expect(targetIdPath?.options.ref).toBeUndefined();
  });

  it("rejects invalid ObjectId values", async () => {
    const error = await validationErrorFor({
      ...validInput(),
      userId: "bad",
      targetId: "bad",
    });
    expect(error.errors.userId?.kind).toBe("ObjectId");
    expect(error.errors.targetId?.kind).toBe("ObjectId");
  });

  it("rejects unsupported target types", async () => {
    const error = await validationErrorFor(
      validInput({ targetType: "department" as never }),
    );
    expect(error.errors.targetType?.kind).toBe("enum");
  });
});
