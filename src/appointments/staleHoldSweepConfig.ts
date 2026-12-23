import { z } from "zod";

import { AppError } from "../utils/appError.js";
import {
  MONGODB_DB_NAME_DEFAULT,
  mongodbDbNameSchema,
} from "../config/mongoDbName.js";
import {
  STALE_HOLD_SWEEP_BATCH_SIZE_DEFAULT,
  STALE_HOLD_SWEEP_MAX_BATCHES_DEFAULT,
} from "./staleHoldSweep.js";

const mongodbUriSchema = z
  .string()
  .trim()
  .min(1, "MONGODB_URI is required")
  .refine((value) => /^mongodb(\+srv)?:\/\/\S+$/.test(value), {
    message: "MONGODB_URI must start with mongodb:// or mongodb+srv://",
  });

const envSchema = z.object({
  MONGODB_URI: mongodbUriSchema,
  MONGODB_DB_NAME: mongodbDbNameSchema.default(MONGODB_DB_NAME_DEFAULT),
  STALE_HOLD_SWEEP_ENABLED: z
    .string()
    .trim()
    .toLowerCase()
    .refine((value) => value === "true", {
      message:
        "STALE_HOLD_SWEEP_ENABLED must be true to run the worker explicitly",
    }),
  STALE_HOLD_SWEEP_BATCH_SIZE: z
    .coerce.number()
    .int()
    .min(1)
    .max(500)
    .default(STALE_HOLD_SWEEP_BATCH_SIZE_DEFAULT),
  STALE_HOLD_SWEEP_MAX_BATCHES: z
    .coerce.number()
    .int()
    .min(1)
    .max(100)
    .default(STALE_HOLD_SWEEP_MAX_BATCHES_DEFAULT),
});

export interface StaleHoldSweepConfig {
  mongodbUri: string;
  mongodbDbName: string;
  batchSize: number;
  maxBatches: number;
}

/**
 * Validates worker configuration without connecting to a database or echoing
 * values. Dotenv loading belongs to the CLI entry point only.
 */
export function loadStaleHoldSweepConfig(
  rawEnv: NodeJS.ProcessEnv = process.env,
): StaleHoldSweepConfig {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => {
        const key = issue.path.join(".") || "environment";
        return `${key}: ${issue.message}`;
      })
      .join("; ");
    // Only key names and static messages; raw values are never echoed.
    throw new AppError(
      500,
      "INVALID_ENVIRONMENT",
      `Invalid stale hold sweep configuration: ${issues}`,
    );
  }
  return Object.freeze({
    mongodbUri: parsed.data.MONGODB_URI,
    mongodbDbName: parsed.data.MONGODB_DB_NAME,
    batchSize: parsed.data.STALE_HOLD_SWEEP_BATCH_SIZE,
    maxBatches: parsed.data.STALE_HOLD_SWEEP_MAX_BATCHES,
  });
}
