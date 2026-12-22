import mongoose from "mongoose";
import { describe, expect, it } from "vitest";

import {
  normalizeEmail,
  User,
  USER_MODEL_NAME,
  type UserFields,
} from "../src/models/User.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { ACCOUNT_STATUSES } from "../src/models/shared/enums.js";

const SYNTHETIC_PASSWORD_HASH = "synthetic-argon2id-hash-value-not-a-real-credential";

function validUserInput(
  overrides: Partial<UserFields> = {},
): Partial<UserFields> {
  return {
    name: "Synthetic Patient",
    email: "synthetic.patient@example.test",
    role: "patient",
    status: "active",
    emailVerified: false,
    ...overrides,
  };
}

async function validationErrorFor(
  input: Partial<UserFields>,
): Promise<mongoose.Error.ValidationError> {
  const error = await new User(input)
    .validate()
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("User model registration and conventions", () => {
  it("registers the singular User model with the explicit users collection", () => {
    expect(User.modelName).toBe("User");
    expect(USER_MODEL_NAME).toBe("User");
    expect(User.collection.collectionName).toBe("users");
    expect(COLLECTION_NAMES.users).toBe("users");
    expect(mongoose.models.User).toBe(User);
  });

  it("uses the shared schema options, UTC timestamps, and safe index default", () => {
    expect(User.schema.options.timestamps).toBe(true);
    expect(User.schema.options.versionKey).toBe(false);
    expect(User.schema.options.strict).toBe(true);
    expect(User.schema.options.autoIndex).toBe(false);

    const createdAt = User.schema.path("createdAt");
    const updatedAt = User.schema.path("updatedAt");
    expect(createdAt?.instance).toBe("Date");
    expect(updatedAt?.instance).toBe("Date");
  });

  it("registers exactly the required unique indexes with stable names", () => {
    const indexes = User.schema.indexes();
    const emailIndexes = indexes.filter(([fields]) => "email" in fields);
    const googleIdIndexes = indexes.filter(([fields]) => "googleId" in fields);

    expect(emailIndexes).toHaveLength(1);
    expect(emailIndexes[0]?.[0]).toEqual({ email: 1 });
    expect(emailIndexes[0]?.[1]).toMatchObject({
      unique: true,
      name: "uniq_users_email",
    });
    expect(emailIndexes[0]?.[1].collation).toBeUndefined();

    expect(googleIdIndexes).toHaveLength(1);
    expect(googleIdIndexes[0]?.[0]).toEqual({ googleId: 1 });
    expect(googleIdIndexes[0]?.[1]).toMatchObject({
      unique: true,
      name: "uniq_users_google_id",
      partialFilterExpression: { googleId: { $type: "string" } },
    });
  });
});

describe("User email normalization and validation", () => {
  it("normalizes email by trimming whitespace and lowercasing", async () => {
    expect(normalizeEmail("  Patient.Mixed@Example.TEST  ")).toBe(
      "patient.mixed@example.test",
    );

    const user = new User(
      validUserInput({ email: "  Patient.Mixed@Example.TEST  " }),
    );

    expect(user.email).toBe("patient.mixed@example.test");
    await expect(user.validate()).resolves.toBeUndefined();
  });

  it("normalizes email assigned after document construction", () => {
    const user = new User(validUserInput());
    user.email = "  UPDATED@Example.TEST ";

    expect(user.email).toBe("updated@example.test");
  });

  it("requires email and rejects missing or whitespace-only email", async () => {
    const missing = await validationErrorFor(validUserInput({ email: undefined }));
    expect(missing.errors.email?.kind).toBe("required");

    const blank = await validationErrorFor(validUserInput({ email: "   " }));
    expect(blank.errors.email?.kind).toBe("required");
  });

  it("keeps a valid document passing with only the required identity fields", async () => {
    const user = new User(validUserInput());

    await expect(user.validate()).resolves.toBeUndefined();
    expect(user.role).toBe("patient");
    expect(user.status).toBe("active");
    expect(user.emailVerified).toBe(false);
    expect(user.emailVerifiedAt).toBeUndefined();
  });
});

describe("User Google identity and optional password hash", () => {
  it("allows multiple in-memory users without a Google ID", async () => {
    const first = new User(validUserInput({ email: "first@example.test" }));
    const second = new User(validUserInput({ email: "second@example.test" }));

    await expect(first.validate()).resolves.toBeUndefined();
    await expect(second.validate()).resolves.toBeUndefined();
    expect(first.googleId).toBeUndefined();
    expect(second.googleId).toBeUndefined();
  });

  it("allows an optional Google ID and trims it", async () => {
    const user = new User(
      validUserInput({ googleId: "  synthetic-google-id-123  " }),
    );

    await expect(user.validate()).resolves.toBeUndefined();
    expect(user.googleId).toBe("synthetic-google-id-123");
  });

  it("allows Google-only users with no password hash", async () => {
    const user = new User(
      validUserInput({
        email: "google-only@example.test",
        googleId: "synthetic-google-id-only",
      }),
    );

    await expect(user.validate()).resolves.toBeUndefined();
    expect(user.passwordHash).toBeUndefined();
  });

  it("allows an optional password hash without hashing or transforming it", async () => {
    const user = new User(
      validUserInput({ passwordHash: SYNTHETIC_PASSWORD_HASH }),
    );

    await expect(user.validate()).resolves.toBeUndefined();
    expect(user.passwordHash).toBe(SYNTHETIC_PASSWORD_HASH);
  });

  it("marks passwordHash as excluded from default selection", () => {
    const passwordPath = User.schema.path("passwordHash");

    expect(passwordPath).toBeDefined();
    expect(passwordPath?.options.select).toBe(false);
    expect(passwordPath?.options.required).not.toBe(true);
    expect(passwordPath?.options.default).toBeUndefined();
  });

  it("removes passwordHash from JSON, plain-object, and stringified serialization", () => {
    const user = new User(
      validUserInput({
        passwordHash: SYNTHETIC_PASSWORD_HASH,
        googleId: "synthetic-google-id-serialization",
      }),
    );

    const json = user.toJSON() as unknown as Record<string, unknown>;
    const plain = user.toObject() as unknown as Record<string, unknown>;

    expect(json).not.toHaveProperty("passwordHash");
    expect(plain).not.toHaveProperty("passwordHash");
    expect(json).not.toHaveProperty("__v");
    expect(plain).not.toHaveProperty("__v");
    expect(JSON.stringify(user)).not.toContain(SYNTHETIC_PASSWORD_HASH);
    expect(JSON.stringify(plain)).not.toContain(SYNTHETIC_PASSWORD_HASH);

    expect(json).toMatchObject({
      name: "Synthetic Patient",
      email: "synthetic.patient@example.test",
      role: "patient",
      status: "active",
      emailVerified: false,
      googleId: "synthetic-google-id-serialization",
    });
    expect(json).not.toHaveProperty("password");
    expect(json).not.toHaveProperty("refreshToken");
    expect(json).not.toHaveProperty("accessToken");
    expect(json).not.toHaveProperty("secret");
  });
});

describe("User roles, account status, and verification defaults", () => {
  it("defaults role to patient and accepts only the approved roles", async () => {
    const defaultUser = new User(validUserInput({ role: undefined }));
    expect(defaultUser.role).toBe("patient");

    for (const role of ["patient", "operator", "admin"] as const) {
      const user = new User(validUserInput({ role }));
      expect(user.role).toBe(role);
      await expect(user.validate()).resolves.toBeUndefined();
    }

    const rolePath = User.schema.path("role");
    expect(rolePath?.options.enum).toEqual(["admin", "operator", "patient"]);
  });

  it("rejects invalid roles", async () => {
    const error = await validationErrorFor(
      validUserInput({ role: "superadmin" as never }),
    );

    expect(error.errors.role?.kind).toBe("enum");
  });

  it("defaults status to active and accepts only active or suspended", async () => {
    const defaultUser = new User(validUserInput({ status: undefined }));
    expect(defaultUser.status).toBe("active");

    for (const status of ACCOUNT_STATUSES) {
      const user = new User(validUserInput({ status }));
      expect(user.status).toBe(status);
      await expect(user.validate()).resolves.toBeUndefined();
    }

    const statusPath = User.schema.path("status");
    expect(statusPath?.options.enum).toEqual(["active", "suspended"]);
  });

  it("rejects invalid account statuses", async () => {
    const error = await validationErrorFor(
      validUserInput({ status: "deleted" as never }),
    );

    expect(error.errors.status?.kind).toBe("enum");
  });

  it("does not mark email verified or set a verification timestamp by default", async () => {
    const user = new User(validUserInput());

    await expect(user.validate()).resolves.toBeUndefined();
    expect(user.emailVerified).toBe(false);
    expect(user.emailVerifiedAt).toBeUndefined();
  });

  it("accepts an explicit emailVerifiedAt date alongside the verification flag", async () => {
    const verifiedAt = new Date("2026-01-02T03:04:05.000Z");
    const user = new User(
      validUserInput({
        emailVerified: true,
        emailVerifiedAt: verifiedAt,
      }),
    );

    await expect(user.validate()).resolves.toBeUndefined();
    expect(user.emailVerified).toBe(true);
    expect(user.emailVerifiedAt?.toISOString()).toBe(verifiedAt.toISOString());
  });
});
