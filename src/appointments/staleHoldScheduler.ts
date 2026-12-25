import { randomUUID } from "node:crypto";

import type { SchedulerLeaseStore } from "../scheduling/schedulerLease.js";
import { logger } from "../utils/logger.js";
import {
  runStaleHoldSweep,
  STALE_HOLD_SWEEP_BATCH_SIZE_DEFAULT,
  STALE_HOLD_SWEEP_MAX_BATCHES_DEFAULT,
  type StaleHoldSweepOptions,
  type StaleHoldSweepSummary,
  type StaleHoldSweepTarget,
} from "./staleHoldSweep.js";

export const STALE_HOLD_SCHEDULER_INTERVAL_MS_DEFAULT = 5 * 60 * 1000;
export const STALE_HOLD_SCHEDULER_LEASE_TTL_MS_DEFAULT = 2 * 60 * 1000;
export const STALE_HOLD_SCHEDULER_LEASE_KEY = "stale-hold-sweep";

export interface StaleHoldSchedulerOptions {
  target: StaleHoldSweepTarget;
  /** Delay between the end of one run and the next (default 5 minutes). */
  intervalMs?: number;
  /** First run delay; defaults to 0 so startup immediately clears backlog. */
  initialDelayMs?: number;
  batchSize?: number;
  maxBatches?: number;
  lease?: SchedulerLeaseStore;
  leaseKey?: string;
  leaseTtlMs?: number;
  now?: () => Date;
}

export type StaleHoldSchedulerRunResult =
  | { status: "completed"; summary: StaleHoldSweepSummary }
  | {
      status: "skipped";
      reason: "already-running" | "lease-not-acquired" | "stopped";
    }
  | { status: "failed"; errorName: string };

export interface StaleHoldScheduler {
  start(): void;
  stop(): Promise<void>;
  runOnce(): Promise<StaleHoldSchedulerRunResult>;
  readonly running: boolean;
}

function readPositiveInteger(
  value: number | undefined,
  fallback: number,
  name: string,
  minimum = 1,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < minimum) {
    throw new RangeError(
      `${name} must be an integer greater than or equal to ${minimum}.`,
    );
  }
  return value;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * In-process scheduler for expired online appointment holds.
 *
 * - Runs one bounded sweep at a time; the next timer starts only after the
 *   previous run finishes, so slow sweeps can never overlap in one process.
 * - Optionally takes a database lease before each run, preventing two web
 *   instances from sweeping simultaneously. Even without the lease, the
 *   sweep's per-operator `ScheduleLock` and conditional transactions remain
 *   safe and idempotent.
 * - Catches run failures and logs only safe metadata; the HTTP server keeps
 *   running and the next tick retries.
 * - `stop()` clears the timer and waits for an active sweep to finish so
 *   graceful shutdown does not interrupt a transaction or close MongoDB early.
 */
export function createStaleHoldScheduler(
  options: StaleHoldSchedulerOptions,
): StaleHoldScheduler {
  const intervalMs = readPositiveInteger(
    options.intervalMs,
    STALE_HOLD_SCHEDULER_INTERVAL_MS_DEFAULT,
    "intervalMs",
  );
  const initialDelayMs = readPositiveInteger(
    options.initialDelayMs,
    0,
    "initialDelayMs",
    0,
  );
  const leaseTtlMs = readPositiveInteger(
    options.leaseTtlMs,
    STALE_HOLD_SCHEDULER_LEASE_TTL_MS_DEFAULT,
    "leaseTtlMs",
  );
  const leaseKey = options.leaseKey ?? STALE_HOLD_SCHEDULER_LEASE_KEY;
  const sweepOptions: StaleHoldSweepOptions = {
    batchSize:
      options.batchSize ?? STALE_HOLD_SWEEP_BATCH_SIZE_DEFAULT,
    maxBatches:
      options.maxBatches ?? STALE_HOLD_SWEEP_MAX_BATCHES_DEFAULT,
  };
  const now = options.now ?? (() => new Date());

  let timer: NodeJS.Timeout | undefined;
  let activeRun: Promise<StaleHoldSchedulerRunResult> | undefined;
  let started = false;
  let stopped = false;

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const scheduleNext = (delayMs: number): void => {
    if (stopped || !started) {
      return;
    }
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      void performScheduledRun();
    }, delayMs);
    timer.unref?.();
  };

  const performScheduledRun = async (): Promise<void> => {
    try {
      await scheduler.runOnce();
    } finally {
      scheduleNext(intervalMs);
    }
  };

  const executeRun = async (): Promise<StaleHoldSchedulerRunResult> => {
    const ownerId = randomUUID();
    let leaseAcquired = false;

    if (options.lease) {
      try {
        leaseAcquired = await options.lease.acquire({
          key: leaseKey,
          ownerId,
          ttlMs: leaseTtlMs,
          now: now(),
        });
      } catch (error) {
        logger.warn("Stale hold scheduler lease acquisition failed", {
          errorName: errorName(error),
        });
        return { status: "skipped", reason: "lease-not-acquired" };
      }
      if (!leaseAcquired) {
        logger.info(
          "Stale hold scheduler run skipped; lease is held by another instance",
        );
        return { status: "skipped", reason: "lease-not-acquired" };
      }
    }

    let renewalTimer: NodeJS.Timeout | undefined;
    let renewalInFlight = false;
    let leaseOwnershipLost = false;
    let renewalPromise: Promise<void> | undefined;
    if (options.lease && leaseAcquired) {
      const renewalIntervalMs = Math.max(1, Math.floor(leaseTtlMs / 3));
      renewalTimer = setInterval(() => {
        if (renewalInFlight || !options.lease) {
          return;
        }
        renewalInFlight = true;
        renewalPromise = options.lease
          .renew({
            key: leaseKey,
            ownerId,
            ttlMs: leaseTtlMs,
            now: now(),
          })
          .then((renewed) => {
            if (!renewed) {
              leaseOwnershipLost = true;
              logger.warn("Stale hold scheduler lease renewal was rejected", {
                note: "The sweep will stop before its next batch.",
              });
            }
          })
          .catch((error: unknown) => {
            leaseOwnershipLost = true;
            logger.warn("Stale hold scheduler lease renewal failed", {
              errorName: errorName(error),
              note: "The sweep will stop before its next batch.",
            });
          })
          .finally(() => {
            renewalInFlight = false;
          });
      }, renewalIntervalMs);
      renewalTimer.unref?.();
    }

    try {
      // Confirm ownership immediately before doing work. Renewal is also
      // repeated during long sweeps; a lost lease prevents subsequent batches.
      if (options.lease && leaseAcquired) {
        const owned = await options.lease.renew({
          key: leaseKey,
          ownerId,
          ttlMs: leaseTtlMs,
          now: now(),
        });
        if (!owned) {
          leaseOwnershipLost = true;
        }
      }
      const summary = await runStaleHoldSweep(options.target, {
        ...sweepOptions,
        beforeBatch: () => {
          if (leaseOwnershipLost) {
            throw new Error("Scheduler lease ownership was lost.");
          }
        },
      });
      return { status: "completed", summary };
    } catch (error) {
      logger.error("Stale hold scheduler run failed", {
        errorName: errorName(error),
        note: "The server keeps running; the next scheduled tick retries.",
      });
      return { status: "failed", errorName: errorName(error) };
    } finally {
      if (renewalTimer !== undefined) {
        clearInterval(renewalTimer);
      }
      await renewalPromise;
      if (options.lease && leaseAcquired) {
        try {
          await options.lease.release({ key: leaseKey, ownerId });
        } catch (error) {
          logger.warn("Stale hold scheduler lease release failed", {
            errorName: errorName(error),
          });
        }
      }
    }
  };

  const scheduler: StaleHoldScheduler = {
    get running() {
      return activeRun !== undefined;
    },

    start() {
      if (started) {
        return;
      }
      started = true;
      stopped = false;
      logger.info("Stale hold scheduler started", {
        intervalMs,
        initialDelayMs,
        batchSize: sweepOptions.batchSize ?? STALE_HOLD_SWEEP_BATCH_SIZE_DEFAULT,
        maxBatches:
          sweepOptions.maxBatches ?? STALE_HOLD_SWEEP_MAX_BATCHES_DEFAULT,
        leaseEnabled: options.lease !== undefined,
      });
      scheduleNext(initialDelayMs);
    },

    async stop() {
      if (stopped && !activeRun) {
        return;
      }
      stopped = true;
      started = false;
      clearTimer();
      if (activeRun) {
        try {
          await activeRun;
        } catch {
          // executeRun normalizes errors into a failed result; guard anyway.
        }
      }
      logger.info("Stale hold scheduler stopped");
    },

    runOnce() {
      if (stopped) {
        return Promise.resolve({ status: "skipped", reason: "stopped" });
      }
      if (activeRun) {
        return Promise.resolve({
          status: "skipped",
          reason: "already-running",
        });
      }
      const run = executeRun();
      activeRun = run;
      void run.finally(() => {
        if (activeRun === run) {
          activeRun = undefined;
        }
      });
      return run;
    },
  };

  return scheduler;
}
