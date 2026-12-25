import { describe, expect, it } from "vitest";

import type { IndexBootstrapPlan } from "../src/indexes/indexBootstrap.js";
import {
  createIndexReadinessChecker,
  type IndexReadinessCheckerOptions,
} from "../src/indexes/indexReadiness.js";

function makePlan(overrides: {
  present?: number;
  missing?: number;
  conflicts?: number;
  duplicateBlockers?: number;
} = {}): IndexBootstrapPlan {
  const present = overrides.present ?? 82;
  const missing = overrides.missing ?? 0;
  const conflicts = overrides.conflicts ?? 0;
  const duplicateBlockers = overrides.duplicateBlockers ?? 0;
  return {
    entries: [],
    missing: Array.from({ length: missing }, () => ({})) as IndexBootstrapPlan["missing"],
    duplicateBlockers: Array.from(
      { length: duplicateBlockers },
      () => ({}),
    ) as IndexBootstrapPlan["duplicateBlockers"],
    conflicts: Array.from(
      { length: conflicts },
      () => ({}),
    ) as IndexBootstrapPlan["conflicts"],
    retainedExisting: [],
    totals: {
      models: 24,
      declaredIndexes: 83,
      present,
      missing,
      conflicts,
      duplicateBlockers,
      retainedExisting: 0,
    },
  };
}

describe("index readiness checker", () => {
  it("reports ready, missing, conflict, and blocked states from a read-only plan", async () => {
    const cases = [
      { plan: makePlan(), status: "ready" },
      { plan: makePlan({ present: 81, missing: 1 }), status: "missing" },
      { plan: makePlan({ conflicts: 1, present: 81 }), status: "conflict" },
      {
        plan: makePlan({
          present: 81,
          missing: 1,
          duplicateBlockers: 1,
        }),
        status: "blocked",
      },
    ] as const;

    for (const entry of cases) {
      const checker = createIndexReadinessChecker({ plan: async () => entry.plan });
      const summary = await checker.check();
      expect(summary.status).toBe(entry.status);
      expect(summary.declaredIndexes).toBe(83);
    }
  });

  it("caches results, shares in-flight checks, and supports forced refresh", async () => {
    let calls = 0;
    let clock = 1_000;
    const checker = createIndexReadinessChecker({
      ttlMs: 1_000,
      plan: async () => {
        calls += 1;
        return makePlan({ present: calls === 1 ? 81 : 82, missing: calls === 1 ? 1 : 0 });
      },
      now: () => clock,
    });

    const [first, second] = await Promise.all([checker.check(), checker.check()]);
    expect(calls).toBe(1);
    expect(first).toEqual(second);
    expect(first.status).toBe("missing");

    clock += 500;
    expect((await checker.check()).status).toBe("missing");
    expect(calls).toBe(1);

    const forced = await checker.check({ force: true });
    expect(calls).toBe(2);
    expect(forced.status).toBe("ready");

    clock += 1_001;
    await checker.check();
    expect(calls).toBe(3);
  });

  it("degrades to unknown on planner failure and caches the failure briefly", async () => {
    let calls = 0;
    let clock = 1_000;
    const checker = createIndexReadinessChecker({
      ttlMs: 10_000,
      failureTtlMs: 500,
      plan: async () => {
        calls += 1;
        throw new Error("mongodb://secret-connection-string");
      },
      now: () => clock,
    });

    const failed = await checker.check();
    expect(failed.status).toBe("unknown");
    expect(JSON.stringify(failed)).not.toContain("mongodb://");
    expect(failed.declaredIndexes).toBe(0);

    await checker.check();
    expect(calls).toBe(1);

    clock += 501;
    await checker.check();
    expect(calls).toBe(2);
  });

  it("degrades to unknown when the plan exceeds the timeout", async () => {
    const checker = createIndexReadinessChecker({
      timeoutMs: 10,
      plan: () => new Promise<IndexBootstrapPlan>(() => undefined),
    });
    const summary = await checker.check();
    expect(summary.status).toBe("unknown");
  });

  it("rejects invalid durations instead of silently disabling caching", () => {
    const invalid: IndexReadinessCheckerOptions = { ttlMs: 0 };
    expect(() => createIndexReadinessChecker(invalid)).toThrow(RangeError);
  });
});
