import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  runStaleHoldSweep,
  type StaleHoldSweepTarget,
} from "../src/appointments/staleHoldSweep.js";
import { loadStaleHoldSweepConfig } from "../src/appointments/staleHoldSweepConfig.js";
import { parseStaleHoldSweepArgs } from "../src/scripts/runStaleHoldSweep.js";
import { AppError } from "../src/utils/appError.js";

interface SweepBatch {
  checked: number;
  expired: number;
  skipped: number;
}

class FakeSweepTarget implements StaleHoldSweepTarget {
  public readonly limits: number[] = [];

  constructor(
    private readonly results: Array<SweepBatch | Error>,
  ) {}

  async expireStaleHolds(options: { limit?: number } = {}): Promise<SweepBatch> {
    this.limits.push(options.limit ?? 0);
    const next = this.results.shift();
    if (!next) {
      return { checked: 0, expired: 0, skipped: 0 };
    }
    if (next instanceof Error) {
      throw next;
    }
    return next;
  }
}

const EMPTY: SweepBatch = { checked: 0, expired: 0, skipped: 0 };

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("stale hold sweep worker", () => {
  it("processes bounded batches until no candidates remain", async () => {
    const target = new FakeSweepTarget([
      { checked: 2, expired: 2, skipped: 0 },
      { checked: 1, expired: 1, skipped: 0 },
      EMPTY,
    ]);

    const summary = await runStaleHoldSweep(target, {
      batchSize: 50,
      maxBatches: 10,
    });

    expect(summary).toMatchObject({
      batches: 3,
      checked: 3,
      expired: 3,
      skipped: 0,
      exhausted: false,
    });
    expect(target.limits).toEqual([50, 50, 50]);
    expect(console.info).toHaveBeenCalled();
  });

  it("stops at the configured batch limit and reports a possible backlog", async () => {
    const target = new FakeSweepTarget([
      { checked: 2, expired: 1, skipped: 1 },
      { checked: 2, expired: 1, skipped: 1 },
      { checked: 2, expired: 1, skipped: 1 },
    ]);

    const summary = await runStaleHoldSweep(target, {
      batchSize: 10,
      maxBatches: 2,
    });

    expect(summary).toMatchObject({
      batches: 2,
      checked: 4,
      expired: 2,
      skipped: 2,
      exhausted: true,
    });
    expect(console.warn).toHaveBeenCalled();
  });

  it("is safe when repeated after all holds are already expired", async () => {
    const first = new FakeSweepTarget([{ checked: 1, expired: 1, skipped: 0 }]);
    expect(await runStaleHoldSweep(first)).toMatchObject({
      batches: 2,
      expired: 1,
      exhausted: false,
    });

    const second = new FakeSweepTarget([]);
    expect(await runStaleHoldSweep(second)).toMatchObject({
      batches: 1,
      checked: 0,
      expired: 0,
      exhausted: false,
    });
  });

  it("aggregates skipped candidates and keeps going", async () => {
    const target = new FakeSweepTarget([
      { checked: 2, expired: 0, skipped: 2 },
      EMPTY,
    ]);
    const summary = await runStaleHoldSweep(target);
    expect(summary).toMatchObject({
      batches: 2,
      checked: 2,
      expired: 0,
      skipped: 2,
    });
    expect(console.warn).toHaveBeenCalled();
  });

  it("propagates an unhandled sweep failure", async () => {
    const target = new FakeSweepTarget([
      { checked: 1, expired: 1, skipped: 0 },
      new Error("Synthetic database failure"),
    ]);
    await expect(runStaleHoldSweep(target)).rejects.toThrow(
      "Synthetic database failure",
    );
    expect(console.error).toHaveBeenCalled();
  });

  it("rejects invalid bounds before sweeping", async () => {
    const target = new FakeSweepTarget([]);
    await expect(
      runStaleHoldSweep(target, { batchSize: 0 }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      runStaleHoldSweep(target, { maxBatches: 101 }),
    ).rejects.toBeInstanceOf(RangeError);
    expect(target.limits).toHaveLength(0);
  });
});

describe("stale hold sweep configuration", () => {
  const base = {
    MONGODB_URI: "mongodb://127.0.0.1:27017/caresync_test",
    STALE_HOLD_SWEEP_ENABLED: "true",
  };

  it("loads defaults and explicit bounds without echoing values", () => {
    expect(loadStaleHoldSweepConfig(base)).toEqual({
      mongodbUri: base.MONGODB_URI,
      mongodbDbName: "caresync",
      batchSize: 100,
      maxBatches: 10,
    });
    expect(
      loadStaleHoldSweepConfig({
        ...base,
        STALE_HOLD_SWEEP_BATCH_SIZE: "25",
        STALE_HOLD_SWEEP_MAX_BATCHES: "3",
      }),
    ).toMatchObject({ batchSize: 25, maxBatches: 3 });
  });

  it("fails closed on missing or invalid settings without printing values", () => {
    for (const env of [
      { ...base, MONGODB_URI: undefined },
      { ...base, STALE_HOLD_SWEEP_ENABLED: undefined },
      { ...base, STALE_HOLD_SWEEP_ENABLED: "false" },
      { ...base, STALE_HOLD_SWEEP_BATCH_SIZE: "0" },
      { ...base, STALE_HOLD_SWEEP_MAX_BATCHES: "501" },
      { ...base, MONGODB_DB_NAME: "bad.name" },
    ]) {
      let caught: unknown;
      try {
        loadStaleHoldSweepConfig(env);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).code).toBe("INVALID_ENVIRONMENT");
      expect((caught as Error).message).not.toContain("mongodb://");
    }
  });
});

describe("stale hold sweep CLI arguments", () => {
  it("accepts no arguments and rejects everything else before connecting", () => {
    expect(() => parseStaleHoldSweepArgs([])).not.toThrow();
    for (const argv of [["--apply"], ["--dry-run"], ["extra"]]) {
      expect(() => parseStaleHoldSweepArgs(argv)).toThrowError(AppError);
    }
  });
});
