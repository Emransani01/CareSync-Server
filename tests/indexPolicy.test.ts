import mongoose, { Schema } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyIndexPolicy,
  AUTO_INDEX_POLICY,
  isAutoIndexEnabled,
} from "../src/models/shared/indexPolicy.js";
import { registerModel } from "../src/models/shared/registerModel.js";
import { MODEL_SCHEMA_OPTIONS } from "../src/models/shared/schema.js";

const MODEL_NAME = "TestIndexPolicyWidget";
const COLLECTION_NAME = "test_index_policy_widgets";

afterEach(() => {
  if (mongoose.models[MODEL_NAME]) {
    mongoose.deleteModel(MODEL_NAME);
  }
});

describe("index policy", () => {
  it("disables automatic index creation by default", () => {
    const schema = new Schema({ code: String }, MODEL_SCHEMA_OPTIONS);

    expect(MODEL_SCHEMA_OPTIONS.autoIndex).toBe(false);
    expect(schema.options.autoIndex).toBe(false);
  });

  it("is enabled only for development and test environments", () => {
    expect(AUTO_INDEX_POLICY).toEqual({
      development: true,
      test: true,
      production: false,
    });
    expect(isAutoIndexEnabled("development")).toBe(true);
    expect(isAutoIndexEnabled("test")).toBe(true);
    expect(isAutoIndexEnabled("production")).toBe(false);
  });

  it("applies environment awareness through applyIndexPolicy", () => {
    const schema = new Schema({ code: String }, MODEL_SCHEMA_OPTIONS);

    applyIndexPolicy(schema, "development");
    expect(schema.options.autoIndex).toBe(true);

    applyIndexPolicy(schema, "production");
    expect(schema.options.autoIndex).toBe(false);
  });

  it("sets autoIndex before registration when registerModel receives nodeEnv", () => {
    const productionSchema = new Schema({ code: String }, MODEL_SCHEMA_OPTIONS);
    const productionModel = registerModel(
      MODEL_NAME,
      COLLECTION_NAME,
      productionSchema,
      { nodeEnv: "production" },
    );

    expect(productionSchema.options.autoIndex).toBe(false);
    expect(productionModel.schema.options.autoIndex).toBe(false);

    mongoose.deleteModel(MODEL_NAME);

    const developmentSchema = new Schema({ code: String }, MODEL_SCHEMA_OPTIONS);
    const developmentModel = registerModel(
      MODEL_NAME,
      COLLECTION_NAME,
      developmentSchema,
      { nodeEnv: "development" },
    );

    expect(developmentSchema.options.autoIndex).toBe(true);
    expect(developmentModel.schema.options.autoIndex).toBe(true);
  });

  it("keeps autoIndex disabled when nodeEnv is omitted", () => {
    const schema = new Schema({ code: String }, MODEL_SCHEMA_OPTIONS);
    const model = registerModel(MODEL_NAME, COLLECTION_NAME, schema);

    expect(model.schema.options.autoIndex).toBe(false);
  });
});
