import { Schema, type SchemaOptions } from "mongoose";

/**
 * Shared Mongoose schema options. Model schemas must spread these options
 * into the `Schema` constructor so timestamps are installed at construction
 * time. `applyModelConventions` verifies they were applied.
 */
export const MODEL_SCHEMA_OPTIONS = {
  timestamps: true,
  versionKey: false,
  strict: true,
  autoIndex: false,
} as const satisfies SchemaOptions;

function deletePath(target: Record<string, unknown>, path: string): void {
  const segments = path.split(".");
  let current: unknown = target;

  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    if (!segment || current === null || typeof current !== "object") {
      return;
    }
    current = (current as Record<string, unknown>)[segment];
  }

  const lastSegment = segments.at(-1);
  if (lastSegment && current !== null && typeof current === "object") {
    delete (current as Record<string, unknown>)[lastSegment];
  }
}

/**
 * Removes declared sensitive fields from serialized documents even when they
 * were explicitly selected or assigned directly on a document.
 */
export function createSafeTransform(sensitiveFields: readonly string[]) {
  return (
    _document: unknown,
    returned: Record<string, unknown>,
  ): Record<string, unknown> => {
    for (const field of sensitiveFields) {
      deletePath(returned, field);
    }
    delete returned.__v;
    return returned;
  };
}

export type ModelConventionOptions = {
  /**
   * Field paths that must be excluded from normal queries (`select: false`)
   * and removed from JSON/plain-object serialization.
   */
  sensitiveFields?: readonly string[];
};

/**
 * Applies the shared CareSync serialization and sensitive-field conventions to
 * a schema created with `MODEL_SCHEMA_OPTIONS`.
 */
export function applyModelConventions<TSchema extends Schema>(
  schema: TSchema,
  options: ModelConventionOptions = {},
): TSchema {
  if (schema.options.timestamps !== true) {
    throw new Error(
      "Model schemas must enable timestamps via MODEL_SCHEMA_OPTIONS.",
    );
  }
  if (schema.options.versionKey !== false) {
    throw new Error(
      "Model schemas must disable versionKey via MODEL_SCHEMA_OPTIONS.",
    );
  }

  const sensitiveFields = options.sensitiveFields ?? [];
  const transform = createSafeTransform(sensitiveFields);

  schema.set("toJSON", { virtuals: false, transform });
  schema.set("toObject", { virtuals: false, transform });

  for (const field of sensitiveFields) {
    const path = schema.path(field);
    if (!path) {
      throw new Error(
        `Sensitive field "${field}" is not defined in the schema.`,
      );
    }
    path.select(false);
    path.options.select = false;
  }

  return schema;
}
