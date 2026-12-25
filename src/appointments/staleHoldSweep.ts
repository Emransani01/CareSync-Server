import { logger } from "../utils/logger.js";

/** Minimal appointment-sweep contract, satisfied by `AppointmentService`. */
export interface StaleHoldSweepTarget {
  expireStaleHolds(options?: { limit?: number }): Promise<{
    checked: number;
    expired: number;
    skipped: number;
  }>;
}

export const STALE_HOLD_SWEEP_BATCH_SIZE_DEFAULT = 100;
export const STALE_HOLD_SWEEP_MAX_BATCHES_DEFAULT = 10;

export interface StaleHoldSweepOptions {
  batchSize?: number;
  maxBatches?: number;
  /** Called immediately before every batch; may abort if distributed ownership was lost. */
  beforeBatch?: () => void | Promise<void>;
}

export interface StaleHoldSweepSummary {
  batches: number;
  checked: number;
  expired: number;
  skipped: number;
  durationMs: number;
  /** True when the batch limit was reached and more work may remain. */
  exhausted: boolean;
}

function readPositiveInteger(
  value: number | undefined,
  fallback: number,
  name: string,
  max: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${name} must be an integer between 1 and ${max}.`);
  }
  return value;
}

/**
 * Bounded, repeatable stale-hold sweep used by the standalone worker.
 *
 * Each batch delegates to `AppointmentService.expireStaleHolds`, which takes a
 * per-operator `ScheduleLock` and expires holds in a MongoDB transaction with a
 * conditional status/deadline filter. Overlapping worker invocations therefore
 * either skip locked operators or observe an already-expired appointment; they
 * cannot double-process or corrupt records.
 */
export async function runStaleHoldSweep(
  target: StaleHoldSweepTarget,
  options: StaleHoldSweepOptions = {},
): Promise<StaleHoldSweepSummary> {
  const batchSize = readPositiveInteger(
    options.batchSize,
    STALE_HOLD_SWEEP_BATCH_SIZE_DEFAULT,
    "batchSize",
    500,
  );
  const maxBatches = readPositiveInteger(
    options.maxBatches,
    STALE_HOLD_SWEEP_MAX_BATCHES_DEFAULT,
    "maxBatches",
    100,
  );
  const startedAt = Date.now();
  let batches = 0;
  let checked = 0;
  let expired = 0;
  let skipped = 0;

  logger.info("Stale hold sweep started", { batchSize, maxBatches });
  try {
    for (let batch = 0; batch < maxBatches; batch += 1) {
      await options.beforeBatch?.();
      const result = await target.expireStaleHolds({ limit: batchSize });
      batches += 1;
      checked += result.checked;
      expired += result.expired;
      skipped += result.skipped;

      if (result.checked === 0) {
        const summary: StaleHoldSweepSummary = {
          batches,
          checked,
          expired,
          skipped,
          durationMs: Date.now() - startedAt,
          exhausted: false,
        };
        logger.info("Stale hold sweep completed", { ...summary });
        if (skipped > 0) {
          logger.warn("Stale hold sweep skipped candidates", {
            skipped,
            note: "Lock contention or per-candidate failure; the next run retries safely.",
          });
        }
        return summary;
      }
    }

    const summary: StaleHoldSweepSummary = {
      batches,
      checked,
      expired,
      skipped,
      durationMs: Date.now() - startedAt,
      exhausted: true,
    };
    logger.warn("Stale hold sweep stopped at the configured batch limit", {
      ...summary,
      note: "More expired holds may remain; the next scheduled run continues safely.",
    });
    return summary;
  } catch (error) {
    logger.error("Stale hold sweep failed", {
      batches,
      checked,
      expired,
      skipped,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    throw error;
  }
}
