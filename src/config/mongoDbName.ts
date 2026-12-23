import { z } from "zod";

import { AppError } from "../utils/appError.js";

export const MONGODB_DB_NAME_DEFAULT = "caresync";

/**
 * MongoDB database names are limited to 63 bytes and must avoid characters
 * that are invalid or filesystem-problematic (`/`, `\`, `.`, `"`, `$`, `*`,
 * `<`, `>`, `:`, `|`, `?`, whitespace, NUL). Letters, digits, underscore and
 * hyphen are safe everywhere.
 */
export const mongodbDbNameSchema = z
  .string()
  .trim()
  .min(1, "MONGODB_DB_NAME must not be empty")
  .max(63, "MONGODB_DB_NAME must be at most 63 characters")
  .regex(
    /^[A-Za-z0-9_-]+$/,
    "MONGODB_DB_NAME may contain only letters, digits, underscore and hyphen",
  );

/**
 * Resolves the explicitly configured database name outside `connectDatabase`,
 * so isolated integration tests that pass their own URI keep their own
 * database. Never returns or logs the MongoDB URI.
 */
export function resolveMongodbDbName(
  rawEnv: NodeJS.ProcessEnv = process.env,
): string {
  const parsed = mongodbDbNameSchema.safeParse(
    rawEnv.MONGODB_DB_NAME ?? MONGODB_DB_NAME_DEFAULT,
  );
  if (!parsed.success) {
    // Only the variable name and static validation messages are included.
    throw new AppError(
      500,
      "INVALID_ENVIRONMENT",
      `Invalid environment configuration: MONGODB_DB_NAME ${parsed.error.issues
        .map((issue) => issue.message)
        .join("; ")}`,
    );
  }
  return parsed.data;
}
