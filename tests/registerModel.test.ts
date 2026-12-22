import mongoose, { Schema } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { registerModel } from "../src/models/shared/registerModel.js";
import { MODEL_SCHEMA_OPTIONS } from "../src/models/shared/schema.js";

const MODEL_NAME = "TestRegistrationWidget";

afterEach(() => {
  if (mongoose.models[MODEL_NAME]) {
    mongoose.deleteModel(MODEL_NAME);
  }
});

describe("registerModel", () => {
  it("registers a model with an explicit collection name", () => {
    const schema = new Schema(
      { label: { type: String, required: true } },
      MODEL_SCHEMA_OPTIONS,
    );

    const model = registerModel(
      MODEL_NAME,
      "test_registration_widgets",
      schema,
    );

    expect(model.modelName).toBe(MODEL_NAME);
    expect(model.collection.collectionName).toBe("test_registration_widgets");
  });

  it("returns the existing model instead of throwing on repeated registration", () => {
    const schema = new Schema(
      { label: { type: String, required: true } },
      MODEL_SCHEMA_OPTIONS,
    );

    const first = registerModel(MODEL_NAME, "test_registration_widgets", schema);
    const second = registerModel(
      MODEL_NAME,
      "test_registration_widgets",
      schema,
    );

    expect(second).toBe(first);
    expect(mongoose.models[MODEL_NAME]).toBe(first);
  });

  it("rejects non-snake_case collection names", () => {
    const schema = new Schema(
      { label: String },
      MODEL_SCHEMA_OPTIONS,
    );

    expect(() =>
      registerModel("TestInvalidCollectionWidget", "Invalid-Collection", schema),
    ).toThrow('Invalid collection name "Invalid-Collection"');
  });
});
