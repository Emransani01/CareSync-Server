import { logger } from "../utils/logger.js";
import {
  planIndexBootstrap,
  type IndexBootstrapPlan,
} from "./indexBootstrap.js";

export type IndexReadinessStatus =
  | "ready"
  | "missing"
  | "conflict"
  | "blocked"
  | "unknown";

export interface IndexReadinessSummary {
  status: IndexReadinessStatus;
  declaredIndexes: number;
  present: number;
  missing: number;
  conflicts: number;
  duplicateBlockers: number;
  checkedAt: string;
}

export interface IndexReadinessCheckerOptions {
  /** How long a successful read-only plan is reused (default 30 seconds). */
  ttlMs?: number;
  /** Short backoff for failed checks so health probes do not hammer MongoDB. */
  failureTtlMs?: number;
  /** Upper bound for one plan run before reporting `unknown`. */
  timeoutMs?: number;
  /** Injectable planner/clock for deterministic tests. */
  plan?: () => Promise<IndexBootstrapPlan>;
  now?: () => number;
}

export interface IndexReadinessChecker {
  check(options?: { force?: boolean }): Promise<IndexReadinessSummary>;
  reset(): void;
}

export const INDEX_READINESS_CACHE_TTL_MS = 30_000;
export const INDEX_READINESS_FAILURE_TTL_MS = 5_000;
export const INDEX_READINESS_TIMEOUT_MS = 5_000;

function summarizePlan(
  plan: IndexBootstrapPlan,
  checkedAtMs: number,
): IndexReadinessSummary {
  let status: IndexReadinessStatus;
  if (plan.conflicts.length > 0) {
    status = "conflict";
  } else if (plan.duplicateBlockers.length > 0) {
    status = "blocked";
  } else if (plan.missing.length > 0) {
    status = "missing";
  } else {
    status = "ready";
  }
  return {
    status,
    declaredIndexes: plan.totals.declaredIndexes,
    present: plan.totals.present,
    missing: plan.totals.missing,
    conflicts: plan.totals.conflicts,
    duplicateBlockers: plan.totals.duplicateBlockers,
    checkedAt: new Date(checkedAtMs).toISOString(),
  };
}

function unknownSummary(checkedAtMs: number): IndexReadinessSummary {
  return {
    status: "unknown",
    declaredIndexes: 0,
    present: 0,
    missing: 0,
    conflicts: 0,
    duplicateBlockers: 0,
    checkedAt: new Date(checkedAtMs).toISOString(),
  };
}

function positiveDuration(value: number | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError("Index readiness durations must be positive numbers.");
  }
  return value;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Index readiness check timed out."));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Cached, read-only index readiness verifier.
 *
 * It reuses `planIndexBootstrap()` which never creates, modifies, or drops an
 * index. Results are cached to keep health probes cheap, concurrent calls
 * share one in-flight plan, and failures degrade to `unknown` without exposing
 * driver errors or connection details.
 */
export function createIndexReadinessChecker(
  options: IndexReadinessCheckerOptions = {},
): IndexReadinessChecker {
  const ttlMs = positiveDuration(options.ttlMs, INDEX_READINESS_CACHE_TTL_MS);
  const failureTtlMs = positiveDuration(
    options.failureTtlMs,
    INDEX_READINESS_FAILURE_TTL_MS,
  );
  const timeoutMs = positiveDuration(
    options.timeoutMs,
    INDEX_READINESS_TIMEOUT_MS,
  );
  const plan = options.plan ?? planIndexBootstrap;
  const now = options.now ?? Date.now;

  let cached: { expiresAt: number; summary: IndexReadinessSummary } | undefined;
  let inFlight: Promise<IndexReadinessSummary> | undefined;

  return {
    async check(checkOptions = {}) {
      const current = now();
      if (
        checkOptions.force !== true &&
        cached !== undefined &&
        current < cached.expiresAt
      ) {
        return cached.summary;
      }
      if (inFlight) {
        return inFlight;
      }

      const run = (async (): Promise<IndexReadinessSummary> => {
        try {
          const result = await withTimeout(plan(), timeoutMs);
          const summary = summarizePlan(result, now());
          cached = { expiresAt: now() + ttlMs, summary };
          return summary;
        } catch (error) {
          logger.warn("Index readiness check failed", {
            errorName: error instanceof Error ? error.name : "UnknownError",
          });
          const summary = unknownSummary(now());
          cached = { expiresAt: now() + failureTtlMs, summary };
          return summary;
        } finally {
          inFlight = undefined;
        }
      })();

      inFlight = run;
      return run;
    },
    reset() {
      cached = undefined;
      inFlight = undefined;
    },
  };
}

const defaultIndexReadinessChecker = createIndexReadinessChecker();

/**
 * Returns the current read-only index readiness summary. Application startup
 * must not import this module eagerly because it loads the reviewed index
 * catalog; health checks import it lazily on the first connected probe.
 */
export async function getIndexReadiness(): Promise<IndexReadinessSummary> {
  return defaultIndexReadinessChecker.check();
}

export function resetIndexReadinessCache(): void {
  defaultIndexReadinessChecker.reset();
}
