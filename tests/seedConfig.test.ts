import { describe, expect, it } from "vitest";

import { loadSeedConfig } from "../src/seed/seedConfig.js";
import { SeedError } from "../src/seed/seedError.js";
import { runSyntheticSeedFromEnvironment } from "../src/seed/seedRunner.js";
import { InMemorySeedStore } from "./helpers/inMemorySeedStore.js";

// Format-valid local placeholder used only for isolated config tests.
// No connection is opened by these tests.
const SAFE_LOCAL_URI = "mongodb://127.0.0.1:27017/caresync_seed_test";

async function captureSeedError(
  action: () => unknown | Promise<unknown>,
): Promise<SeedError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(SeedError);
    return error as SeedError;
  }
  throw new Error("Expected seed execution to fail with SeedError.");
}

function validEnv(
  overrides: Partial<NodeJS.ProcessEnv> = {},
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "development",
    SEED_ENABLED: "true",
    MONGODB_URI: SAFE_LOCAL_URI,
    ...overrides,
  };
}

describe("synthetic seed configuration safeguards", () => {
  it("blocks production before creating a store or performing writes", async () => {
    for (const env of [
      validEnv({ NODE_ENV: "production" }),
      validEnv({
        NODE_ENV: "production",
        SEED_ENABLED: undefined,
        MONGODB_URI: undefined,
      }),
    ]) {
      const store = new InMemorySeedStore();
      let factoryCalled = false;

      const error = await captureSeedError(() =>
        runSyntheticSeedFromEnvironment(env, () => {
          factoryCalled = true;
          return store;
        }),
      );

      expect(error.code).toBe("SEED_PRODUCTION_BLOCKED");
      expect(error.message).toContain("NODE_ENV=production");
      expect(factoryCalled).toBe(false);
      expect(store.upsertCalls).toHaveLength(0);
      expect(store.totalCount()).toBe(0);
    }
  });

  it("blocks when the explicit seed-enable flag is missing or not true", async () => {
    for (const seedEnabled of [undefined, "", "false", "0", "yes", "1"]) {
      const store = new InMemorySeedStore();
      let factoryCalled = false;
      const env = validEnv();
      if (seedEnabled === undefined) {
        delete env.SEED_ENABLED;
      } else {
        env.SEED_ENABLED = seedEnabled;
      }

      const error = await captureSeedError(() =>
        runSyntheticSeedFromEnvironment(env, () => {
          factoryCalled = true;
          return store;
        }),
      );

      expect(error.code).toBe("SEED_NOT_ENABLED");
      expect(error.message).toContain("SEED_ENABLED=true");
      expect(factoryCalled).toBe(false);
      expect(store.upsertCalls).toHaveLength(0);
      expect(store.totalCount()).toBe(0);
    }
  });

  it("blocks invalid configuration before creating a store or writing", async () => {
    const invalidInputs: Array<Partial<NodeJS.ProcessEnv>> = [
      { MONGODB_URI: undefined },
      { MONGODB_URI: "   " },
      { MONGODB_URI: "not-a-mongodb-uri-sensitive-token-value" },
      { NODE_ENV: "staging" },
    ];

    for (const overrides of invalidInputs) {
      const store = new InMemorySeedStore();
      let factoryCalled = false;

      const error = await captureSeedError(() =>
        runSyntheticSeedFromEnvironment(validEnv(overrides), () => {
          factoryCalled = true;
          return store;
        }),
      );

      expect(error.code).toBe("SEED_INVALID_CONFIGURATION");
      expect(error.message).not.toContain("sensitive-token-value");
      expect(error.message).not.toContain(SAFE_LOCAL_URI);
      expect(factoryCalled).toBe(false);
      expect(store.upsertCalls).toHaveLength(0);
      expect(store.totalCount()).toBe(0);
    }
  });

  it("returns a frozen validated config for development and test", () => {
    for (const nodeEnv of ["development", "test"] as const) {
      const config = loadSeedConfig(validEnv({ NODE_ENV: nodeEnv }));

      expect(config.nodeEnv).toBe(nodeEnv);
      expect(config.mongodbUri).toBe(SAFE_LOCAL_URI);
      expect(Object.isFrozen(config)).toBe(true);
    }

    expect(loadSeedConfig({ SEED_ENABLED: " TRUE ", MONGODB_URI: SAFE_LOCAL_URI })).toEqual({
      nodeEnv: "development",
      mongodbUri: SAFE_LOCAL_URI,
      mongodbDbName: "caresync",
    });
  });

  it("validates MONGODB_DB_NAME without exposing the supplied value", () => {
    // Missing variable keeps the approved default.
    expect(loadSeedConfig(validEnv()).mongodbDbName).toBe("caresync");
    // Valid explicit name is accepted.
    expect(
      loadSeedConfig(validEnv({ MONGODB_DB_NAME: "caresync_staging-1" }))
        .mongodbDbName,
    ).toBe("caresync_staging-1");

    const invalidValue = "SENTINEL/invalid db name";
    let caught: unknown;
    try {
      loadSeedConfig(validEnv({ MONGODB_DB_NAME: invalidValue }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SeedError);
    expect((caught as SeedError).code).toBe("SEED_INVALID_CONFIGURATION");
    expect((caught as Error).message).toContain("MONGODB_DB_NAME");
    expect((caught as Error).message).not.toContain(invalidValue);
    expect((caught as Error).message).not.toContain("SENTINEL");
    expect((caught as Error).message).not.toContain(SAFE_LOCAL_URI);
  });
});
