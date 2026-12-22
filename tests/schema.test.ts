import mongoose, { Schema, Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyModelConventions,
  createSafeTransform,
  MODEL_SCHEMA_OPTIONS,
} from "../src/models/shared/schema.js";
import { isObjectId, objectIdRef } from "../src/models/shared/refs.js";
import { registerModel } from "../src/models/shared/registerModel.js";

const MODEL_NAME = "TestConventionsWidget";

afterEach(() => {
  if (mongoose.models[MODEL_NAME]) {
    mongoose.deleteModel(MODEL_NAME);
  }
});

describe("shared schema conventions", () => {
  it("enforces timestamps, no version key, and sensitive field protection", () => {
    const schema = new Schema(
      {
        email: { type: String, required: true },
        passwordHash: { type: String, required: true },
        profile: {
          recoveryCode: { type: String },
        },
        patientId: objectIdRef("User"),
      },
      MODEL_SCHEMA_OPTIONS,
    );

    applyModelConventions(schema, {
      sensitiveFields: ["passwordHash", "profile.recoveryCode"],
    });
    const model = registerModel(
      MODEL_NAME,
      "test_conventions_widgets",
      schema,
    );

    expect(schema.options.timestamps).toBe(true);
    expect(schema.options.versionKey).toBe(false);
    expect(schema.path("createdAt")).toBeDefined();
    expect(schema.path("updatedAt")).toBeDefined();
    expect(schema.path("passwordHash")?.options.select).toBe(false);
    expect(schema.path("profile.recoveryCode")?.options.select).toBe(false);

    const document = new model({
      email: "synthetic@example.test",
      passwordHash: "synthetic-password-hash",
      profile: { recoveryCode: "synthetic-recovery-code" },
      patientId: new Types.ObjectId(),
    });

    const json = document.toJSON() as unknown as Record<string, unknown>;
    const plain = document.toObject() as unknown as Record<string, unknown>;

    expect(json).not.toHaveProperty("passwordHash");
    expect(json).not.toHaveProperty("profile.recoveryCode");
    expect(plain).not.toHaveProperty("passwordHash");
    expect(plain).not.toHaveProperty("profile.recoveryCode");
    expect(JSON.stringify(json)).not.toContain("synthetic-password-hash");
    expect(JSON.stringify(json)).not.toContain("synthetic-recovery-code");
    expect(json).not.toHaveProperty("__v");
  });

  it("supports nested sensitive-field removal in the transformation helper", () => {
    const transform = createSafeTransform(["nested.secret"]);
    const result = transform(undefined, {
      keep: "visible",
      nested: { secret: "hidden", other: "ok" },
      __v: 0,
    });

    expect(result).toEqual({ keep: "visible", nested: { other: "ok" } });
  });

  it("rejects schemas that do not use the shared options", () => {
    const schema = new Schema({ label: String });

    expect(() => applyModelConventions(schema)).toThrow(
      "Model schemas must enable timestamps via MODEL_SCHEMA_OPTIONS.",
    );
  });

  it("rejects an unknown sensitive field declaration", () => {
    const schema = new Schema(
      { label: String },
      MODEL_SCHEMA_OPTIONS,
    );

    expect(() =>
      applyModelConventions(schema, { sensitiveFields: ["missingField"] }),
    ).toThrow('Sensitive field "missingField" is not defined in the schema.');
  });

  it("provides explicit ObjectId reference conventions without implying indexes", () => {
    const schema = new Schema(
      { patientId: objectIdRef("User") },
      MODEL_SCHEMA_OPTIONS,
    );

    expect(schema.path("patientId").options.ref).toBe("User");
    expect(schema.path("patientId").options.required).toBe(true);
    expect(schema.path("patientId").options.index).toBeUndefined();
    expect(isObjectId(new Types.ObjectId())).toBe(true);
    expect(isObjectId("not-an-object-id")).toBe(false);
  });
});
