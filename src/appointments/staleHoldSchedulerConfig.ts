import { z } from "zod";

import { AppError } from "../utils/appError.js";
import {
  STALE_HOLD_SWEEP_BATCH_SIZE_DEFAULT,
  STALE_HOLD_SWEEP_MAX_BATCHES_DEFAULT,
} from "./staleHoldSweep.js";
import {
  STALE_HOLD_SCHEDULER_INTERVAL_MS_DEFAULT,
  STALE_HOLD_SCHEDULER_LEASE_TTL_MS_DEFAULT,
} from "./staleHoldScheduler.js";

const enabledSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((value) => value === "true" || value === "false", {
    message: "must be true or false",
  })
  .transform((value) => value === "true");

const envSchema = z.object({
  STALE_HOLD_SCHEDULER_ENABLED: enabledSchema.default(false),
  STALE_HOLD_SCHEDULER_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(30_000)
    .max(3_600_000)
    .default(STALE_HOLD_SCHEDULER_INTERVAL_MS_DEFAULT),
  STALE_HOLD_SCHEDULER_LEASE_TTL_MS: z.coerce
    .number()
    .int()
    .min(30_000)
    .max(3_600_000)
    .default(STALE_HOLD_SCHEDULER_LEASE_TTL_MS_DEFAULT),
  STALE_HOLD_SWEEP_BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(1)
    .max(500)
    .default(STALE_HOLD_SWEEP_BATCH_SIZE_DEFAULT),
  STALE_HOLD_SWEEP_MAX_BATCHES: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(STALE_HOLD_SWEEP_MAX_BATCHES_DEFAULT),
});

export interface StaleHoldSchedulerConfig {
  enabled: boolean;
  intervalMs: number;
  leaseTtlMs: number;
  batchSize: number;
  maxBatches: number;
}

/**
 * Validates the optional in-process stale-hold scheduler configuration.
 * Disabled by default so tests, scripts, and local development never start a
 * background timer accidentally. Values are never echoed in error messages.
 */
export function loadStaleHoldSchedulerConfig(
  rawEnv: NodeJS.ProcessEnv = process.env,
): StaleHoldSchedulerConfig {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => {
        const key = issue.path.join(".") || "environment";
        return `${key}: ${issue.message}`;
      })
      .join("; ");
    throw new AppError(
      500,
      "INVALID_ENVIRONMENT",
      `Invalid stale hold scheduler configuration: ${issues}`,
    );
  }
  return Object.freeze({
    enabled: parsed.data.STALE_HOLD_SCHEDULER_ENABLED,
    intervalMs: parsed.data.STALE_HOLD_SCHEDULER_INTERVAL_MS,
    leaseTtlMs: parsed.data.STALE_HOLD_SCHEDULER_LEASE_TTL_MS,
    batchSize: parsed.data.STALE_HOLD_SWEEP_BATCH_SIZE,
    maxBatches: parsed.data.STALE_HOLD_SWEEP_MAX_BATCHES,
  });
}
