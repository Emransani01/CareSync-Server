import { describe, expect, it, vi } from "vitest";

import {
  createStaleHoldScheduler,
  type StaleHoldSchedulerOptions,
} from "../src/appointments/staleHoldScheduler.js";
import { loadStaleHoldSchedulerConfig } from "../src/appointments/staleHoldSchedulerConfig.js";
import type { SchedulerLeaseStore } from "../src/scheduling/schedulerLease.js";
import { createMongoSchedulerLeaseStore } from "../src/scheduling/schedulerLease.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTarget(
  handler?: (options?: { limit?: number }) => Promise<{
    checked: number;
    expired: number;
    skipped: number;
  }>,
) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async expireStaleHolds(options?: { limit?: number }) {
      calls += 1;
      if (handler) {
        return handler(options);
      }
      return { checked: 0, expired: 0, skipped: 0 };
    },
  };
}

function makeLease(overrides: Partial<SchedulerLeaseStore> = {}) {
  const lease: SchedulerLeaseStore = {
    acquire: vi.fn(async () => true),
    renew: vi.fn(async () => true),
    release: vi.fn(async () => undefined),
    ...overrides,
  };
  return lease;
}

describe("stale hold scheduler configuration", () => {
  it("is disabled by default and parses an explicit opt-in", () => {
    expect(loadStaleHoldSchedulerConfig({})).toEqual({
      enabled: false,
      intervalMs: 300_000,
      leaseTtlMs: 120_000,
      batchSize: 100,
      maxBatches: 10,
    });

    const enabled = loadStaleHoldSchedulerConfig({
      STALE_HOLD_SCHEDULER_ENABLED: " TRUE ",
      STALE_HOLD_SCHEDULER_INTERVAL_MS: "60000",
      STALE_HOLD_SCHEDULER_LEASE_TTL_MS: "45000",
      STALE_HOLD_SWEEP_BATCH_SIZE: "25",
      STALE_HOLD_SWEEP_MAX_BATCHES: "4",
    });
    expect(enabled).toEqual({
      enabled: true,
      intervalMs: 60_000,
      leaseTtlMs: 45_000,
      batchSize: 25,
      maxBatches: 4,
    });
  });

  it("rejects invalid values without echoing raw values", () => {
    expect(() =>
      loadStaleHoldSchedulerConfig({
        STALE_HOLD_SCHEDULER_ENABLED: "secret-value",
      }),
    ).toThrow(/STALE_HOLD_SCHEDULER_ENABLED/);
    try {
      loadStaleHoldSchedulerConfig({
        STALE_HOLD_SCHEDULER_INTERVAL_MS: "1",
      });
      throw new Error("Expected configuration failure");
    } catch (error) {
      expect(String(error)).not.toContain("1;");
      expect(String(error)).toContain("STALE_HOLD_SCHEDULER_INTERVAL_MS");
    }
  });
});

describe("stale hold scheduler", () => {
  it("runs immediately, repeats after the interval, and stops cleanly", async () => {
    const target = makeTarget();
    const scheduler = createStaleHoldScheduler({
      target,
      intervalMs: 15,
    });

    scheduler.start();
    await vi.waitFor(() => expect(target.calls).toBeGreaterThanOrEqual(2), {
      timeout: 2_000,
    });
    await scheduler.stop();
    const callsAfterStop = target.calls;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(target.calls).toBe(callsAfterStop);
  });

  it("never overlaps runs in the same process", async () => {
    const gate = deferred<{ checked: number; expired: number; skipped: number }>();
    const target = makeTarget(() => gate.promise);
    const scheduler = createStaleHoldScheduler({
      target,
      intervalMs: 60_000,
      initialDelayMs: 60_000,
      maxBatches: 1,
    });

    const first = scheduler.runOnce();
    const second = await scheduler.runOnce();
    expect(second).toEqual({ status: "skipped", reason: "already-running" });
    expect(target.calls).toBe(1);

    gate.resolve({ checked: 2, expired: 1, skipped: 1 });
    const result = await first;
    expect(result.status).toBe("completed");
    expect(target.calls).toBe(1);
  });

  it("skips when another instance holds the lease", async () => {
    const target = makeTarget();
    const lease = makeLease({
      acquire: vi.fn(async () => false),
    });
    const scheduler = createStaleHoldScheduler({
      target,
      intervalMs: 60_000,
      lease,
      leaseTtlMs: 60_000,
    });

    const result = await scheduler.runOnce();
    expect(result).toEqual({ status: "skipped", reason: "lease-not-acquired" });
    expect(target.calls).toBe(0);
    expect(lease.release).not.toHaveBeenCalled();
  });

  it("allows only one of two workers to process while a shared lease is held", async () => {
    const gate = deferred<{ checked: number; expired: number; skipped: number }>();
    let held = false;
    const lease: SchedulerLeaseStore = {
      acquire: vi.fn(async () => {
        if (held) return false;
        held = true;
        return true;
      }),
      renew: vi.fn(async () => held),
      release: vi.fn(async () => {
        held = false;
      }),
    };
    const firstTarget = makeTarget(() => gate.promise);
    const secondTarget = makeTarget();
    const first = createStaleHoldScheduler({ target: firstTarget, lease });
    const second = createStaleHoldScheduler({ target: secondTarget, lease });

    const firstRun = first.runOnce();
    await vi.waitFor(() => expect(firstTarget.calls).toBe(1));
    expect(await second.runOnce()).toEqual({
      status: "skipped",
      reason: "lease-not-acquired",
    });
    expect(secondTarget.calls).toBe(0);
    gate.resolve({ checked: 0, expired: 0, skipped: 0 });
    expect((await firstRun).status).toBe("completed");
    expect(lease.release).toHaveBeenCalledTimes(1);
  });

  it("acquires and releases the lease around a completed run", async () => {
    const target = makeTarget(async () => ({
      checked: 1,
      expired: 1,
      skipped: 0,
    }));
    const lease = makeLease();
    const scheduler = createStaleHoldScheduler({
      target,
      intervalMs: 60_000,
      lease,
      leaseTtlMs: 60_000,
    });

    const result = await scheduler.runOnce();
    expect(result.status).toBe("completed");
    expect(lease.acquire).toHaveBeenCalledWith(
      expect.objectContaining({ key: "stale-hold-sweep", ttlMs: 60_000 }),
    );
    expect(lease.release).toHaveBeenCalledWith(
      expect.objectContaining({ key: "stale-hold-sweep" }),
    );
  });

  it("catches sweep failures, releases the lease, and allows the next run", async () => {
    let shouldFail = true;
    const target = makeTarget(async () => {
      if (shouldFail) {
        throw new Error("database unavailable");
      }
      return { checked: 0, expired: 0, skipped: 0 };
    });
    const lease = makeLease();
    const scheduler = createStaleHoldScheduler({
      target,
      intervalMs: 60_000,
      lease,
      leaseTtlMs: 60_000,
    });

    const failed = await scheduler.runOnce();
    expect(failed.status).toBe("failed");
    expect(lease.release).toHaveBeenCalledTimes(1);

    shouldFail = false;
    const retried = await scheduler.runOnce();
    expect(retried.status).toBe("completed");
    expect(lease.release).toHaveBeenCalledTimes(2);
  });

  it("treats lease-store errors as a skipped run instead of crashing", async () => {
    const target = makeTarget();
    const lease = makeLease({
      acquire: vi.fn(async () => {
        throw new Error("lease store down");
      }),
    });
    const scheduler = createStaleHoldScheduler({
      target,
      intervalMs: 60_000,
      lease,
      leaseTtlMs: 60_000,
    });

    expect(await scheduler.runOnce()).toEqual({
      status: "skipped",
      reason: "lease-not-acquired",
    });
    expect(target.calls).toBe(0);
  });

  it("waits for an active sweep during graceful shutdown", async () => {
    const gate = deferred<{ checked: number; expired: number; skipped: number }>();
    const target = makeTarget(() => gate.promise);
    const scheduler = createStaleHoldScheduler({
      target,
      intervalMs: 60_000,
      initialDelayMs: 60_000,
    });

    const run = scheduler.runOnce();
    let stopped = false;
    const stopPromise = scheduler.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(stopped).toBe(false);
    expect(scheduler.running).toBe(true);

    gate.resolve({ checked: 0, expired: 0, skipped: 0 });
    await run;
    await stopPromise;
    expect(stopped).toBe(true);
    expect(scheduler.running).toBe(false);
    expect(await scheduler.runOnce()).toEqual({
      status: "skipped",
      reason: "stopped",
    });
  });

  it("stops before another batch after distributed lease ownership is lost", async () => {
    const gate = deferred<{ checked: number; expired: number; skipped: number }>();
    const target = makeTarget(async () => {
      if (target.calls === 1) return gate.promise;
      return { checked: 0, expired: 0, skipped: 0 };
    });
    let renewals = 0;
    const lease = makeLease({
      renew: vi.fn(async () => {
        renewals += 1;
        return renewals === 1;
      }),
    });
    const scheduler = createStaleHoldScheduler({
      target,
      lease,
      leaseTtlMs: 30,
      intervalMs: 60_000,
      maxBatches: 2,
    });

    const run = scheduler.runOnce();
    await vi.waitFor(() => expect(renewals).toBeGreaterThanOrEqual(2));
    gate.resolve({ checked: 1, expired: 1, skipped: 0 });
    const result = await run;
    expect(result.status).toBe("failed");
    expect(target.calls).toBe(1);
    expect(lease.release).toHaveBeenCalledTimes(1);
  });

  it("validates scheduler options", () => {
    const target = makeTarget();
    const invalid = (overrides: Partial<StaleHoldSchedulerOptions>) =>
      createStaleHoldScheduler({
        target,
        intervalMs: 60_000,
        ...overrides,
      });
    expect(() => invalid({ intervalMs: 0 })).toThrow(RangeError);
    expect(() => invalid({ leaseTtlMs: -1 })).toThrow(RangeError);
    expect(() => invalid({ initialDelayMs: -1 })).toThrow(RangeError);
    expect(() => invalid({ initialDelayMs: 0 })).not.toThrow();
  });
});

describe("Mongo scheduler lease store", () => {
  it("uses an atomic expired-or-same-owner takeover and owner-scoped renew/release", async () => {
    const updateOne = vi.fn(async () => ({ modifiedCount: 1 }));
    const deleteOne = vi.fn(async () => ({}));
    const insertOne = vi.fn(async () => ({}));
    const store = createMongoSchedulerLeaseStore(() => ({
      updateOne,
      insertOne,
      deleteOne,
    }));
    const now = new Date("2026-08-01T10:00:00.000Z");

    expect(await store.acquire({ key: "stale-hold-sweep", ownerId: "worker-a", ttlMs: 30_000, now })).toBe(true);
    expect(updateOne).toHaveBeenNthCalledWith(
      1,
      { _id: "stale-hold-sweep", $or: [{ expiresAt: { $lte: now } }, { ownerId: "worker-a" }] },
      { $set: { ownerId: "worker-a", expiresAt: new Date(now.getTime() + 30_000), updatedAt: now } },
    );
    expect(await store.renew({ key: "stale-hold-sweep", ownerId: "worker-a", ttlMs: 30_000, now })).toBe(true);
    expect(updateOne).toHaveBeenNthCalledWith(
      2,
      { _id: "stale-hold-sweep", ownerId: "worker-a" },
      expect.any(Object),
    );
    await store.release({ key: "stale-hold-sweep", ownerId: "worker-a" });
    expect(deleteOne).toHaveBeenCalledWith({ _id: "stale-hold-sweep", ownerId: "worker-a" });
  });

  it("treats a duplicate insert as another live worker holding the lease", async () => {
    const duplicateKey = Object.assign(new Error("duplicate"), { code: 11000 });
    const store = createMongoSchedulerLeaseStore(() => ({
      updateOne: async () => ({ modifiedCount: 0 }),
      insertOne: async () => { throw duplicateKey; },
      deleteOne: async () => ({}),
    }));
    expect(await store.acquire({
      key: "stale-hold-sweep",
      ownerId: "worker-b",
      ttlMs: 30_000,
      now: new Date("2026-08-01T10:00:00.000Z"),
    })).toBe(false);
  });
});
