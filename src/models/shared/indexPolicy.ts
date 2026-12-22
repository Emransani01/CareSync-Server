import type { Schema } from "mongoose";

export const NODE_ENVIRONMENTS = ["development", "test", "production"] as const;
export type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];

/**
 * Automatic index creation policy.
 *
 * Schemas are constructed with `autoIndex: false` (see
 * `MODEL_SCHEMA_OPTIONS`) so index creation is opt-in. It is enabled only for
 * development/test through `applyIndexPolicy` or `registerModel` with an
 * explicit environment. Production index builds must happen through a
 * reviewed deployment/migration step, never automatically on application
 * startup.
 */
export const AUTO_INDEX_POLICY: Readonly<Record<NodeEnvironment, boolean>> =
  Object.freeze({
    development: true,
    test: true,
    production: false,
  });

export function isAutoIndexEnabled(nodeEnv: NodeEnvironment): boolean {
  return AUTO_INDEX_POLICY[nodeEnv];
}

/**
 * Applies the environment-aware autoIndex policy to a schema. Call this before
 * registering the model; changing schema options after registration has no
 * effect on Mongoose index behavior.
 */
export function applyIndexPolicy<TSchema extends Schema>(
  schema: TSchema,
  nodeEnv: NodeEnvironment,
): TSchema {
  schema.set("autoIndex", isAutoIndexEnabled(nodeEnv));
  return schema;
}
