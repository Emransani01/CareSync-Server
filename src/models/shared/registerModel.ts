import mongoose, { type Model, type Schema } from "mongoose";

import {
  applyIndexPolicy,
  type NodeEnvironment,
} from "./indexPolicy.js";

const COLLECTION_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

export type RegisterModelOptions = {
  /**
   * When provided, applies the environment-aware autoIndex policy to the
   * schema before registration. When omitted, the schema's own option is used
   * (schemas built with `MODEL_SCHEMA_OPTIONS` default to `autoIndex: false`).
   */
  nodeEnv?: NodeEnvironment;
};

/**
 * Safely registers a model with an explicit collection name.
 *
 * Returns the existing model when the same model name is registered again
 * (for example during development hot reload), avoiding Mongoose's
 * OverwriteModelError. The same model name and schema definition must be used
 * for a given model; schema changes require a process restart.
 */
export function registerModel<TSchema>(
  modelName: string,
  collectionName: string,
  schema: Schema<TSchema>,
  options: RegisterModelOptions = {},
): Model<TSchema> {
  if (!COLLECTION_NAME_PATTERN.test(collectionName)) {
    throw new Error(
      `Invalid collection name "${collectionName}". Use lowercase snake_case.`,
    );
  }

  const existingModel = mongoose.models[modelName];
  if (existingModel) {
    return existingModel as Model<TSchema>;
  }

  if (options.nodeEnv) {
    applyIndexPolicy(schema, options.nodeEnv);
  }

  return mongoose.model<TSchema>(modelName, schema, collectionName);
}
