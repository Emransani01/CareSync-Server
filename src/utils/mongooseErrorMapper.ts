import mongoose from "mongoose";

import type { ErrorDetails } from "./appError.js";

export type MappedMongooseError = {
  statusCode: number;
  code: string;
  message: string;
  details?: ErrorDetails;
};

type DuplicateKeyErrorShape = {
  code: 11000;
  keyValue?: Record<string, unknown>;
  keyPattern?: Record<string, unknown>;
};

function isDuplicateKeyError(error: unknown): error is DuplicateKeyErrorShape {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Maps Mongoose/MongoDB model errors to the shared API error envelope data.
 * Field values and raw input are never included in the response details.
 */
export function mapMongooseError(
  error: unknown,
): MappedMongooseError | undefined {
  if (isDuplicateKeyError(error)) {
    const fields = Object.keys(error.keyValue ?? error.keyPattern ?? {});
    return {
      statusCode: 409,
      code: "DUPLICATE_RESOURCE",
      message: "A resource with the same unique value already exists.",
      ...(fields.length > 0 ? { details: { fields } } : {}),
    };
  }

  if (error instanceof mongoose.Error.ValidationError) {
    const details = Object.values(error.errors).map((issue) => ({
      path: issue.path,
      kind: issue.kind,
    }));
    return {
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message: "One or more fields failed validation.",
      ...(details.length > 0 ? { details } : {}),
    };
  }

  if (error instanceof mongoose.Error.CastError) {
    return {
      statusCode: 400,
      code: "INVALID_FIELD_VALUE",
      message: "One or more fields have an invalid value.",
      details: {
        path: error.path,
        expectedType: error.kind,
      },
    };
  }

  return undefined;
}
