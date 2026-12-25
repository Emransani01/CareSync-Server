import type { Server } from "node:http";

import express from "express";
import { MemoryStore, type Store } from "express-rate-limit";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import {
  createApiRateLimiter,
  RATE_LIMIT_BUCKETS,
  type RateLimitStoreContext,
  type RateLimitStoreFactory,
} from "../src/middleware/rateLimit.js";

const openServers: Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

async function listen(app: express.Express): Promise<string> {
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  openServers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP port.");
  }
  return `http://127.0.0.1:${address.port}`;
}

interface BucketCounter {
  totalHits: number;
  resetTime: Date;
}

function createSharedStoreFactory(
  backing: Map<string, BucketCounter>,
): RateLimitStoreFactory {
  return (context: RateLimitStoreContext): Store => {
    const prefix = `${context.bucket}:`;
    return {
      prefix,
      localKeys: false,
      increment(key: string) {
        const namespaced = `${prefix}${key}`;
        const existing = backing.get(namespaced);
        const now = Date.now();
        const current =
          existing && existing.resetTime.getTime() > now
            ? existing
            : {
                totalHits: 0,
                resetTime: new Date(now + context.windowMs),
              };
        current.totalHits += 1;
        backing.set(namespaced, current);
        return {
          totalHits: current.totalHits,
          resetTime: current.resetTime,
        };
      },
      decrement(key: string) {
        const namespaced = `${prefix}${key}`;
        const existing = backing.get(namespaced);
        if (existing && existing.totalHits > 0) {
          existing.totalHits -= 1;
        }
      },
      resetKey(key: string) {
        backing.delete(`${prefix}${key}`);
      },
      resetAll() {
        for (const key of [...backing.keys()]) {
          if (key.startsWith(prefix)) {
            backing.delete(key);
          }
        }
      },
    };
  };
}

describe("rate limit store architecture", () => {
  it("uses the configured store factory for every app limiter bucket", () => {
    const contexts: RateLimitStoreContext[] = [];
    const app = createApp({
      rateLimitStoreFactory: (context) => {
        contexts.push(context);
        return new MemoryStore();
      },
    });
    expect(app).toBeDefined();
    expect(contexts.map((context) => context.bucket).sort()).toEqual(
      [...RATE_LIMIT_BUCKETS].sort(),
    );
    expect(contexts.every((context) => context.windowMs > 0 && context.limit > 0)).toBe(
      true,
    );
  });

  it("uses a factory-provided store and keeps the 429 envelope", async () => {
    const contexts: RateLimitStoreContext[] = [];
    const factory: RateLimitStoreFactory = (context) => {
      contexts.push(context);
      return new MemoryStore();
    };
    const app = express();
    app.use(
      createApiRateLimiter({
        limit: 1,
        windowMs: 60_000,
        code: "CUSTOM_LIMITED",
        message: "Limited.",
        bucket: "payment",
        storeFactory: factory,
      }),
    );
    app.get("/ping", (_request, response) => {
      response.json({ ok: true });
    });
    app.use(errorHandler);

    const baseUrl = await listen(app);
    expect((await fetch(`${baseUrl}/ping`)).status).toBe(200);
    const limited = await fetch(`${baseUrl}/ping`);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({
      success: false,
      error: { code: "CUSTOM_LIMITED", message: "Limited." },
    });
    expect(contexts).toEqual([
      { bucket: "payment", windowMs: 60_000, limit: 1 },
    ]);
  });

  it("shares counters across separate app instances through a shared store", async () => {
    const backing = new Map<string, BucketCounter>();
    const factory = createSharedStoreFactory(backing);

    const firstApp = express();
    firstApp.use(
      createApiRateLimiter({ limit: 1, windowMs: 60_000, storeFactory: factory }),
    );
    firstApp.get("/ping", (_request, response) => {
      response.json({ ok: true });
    });
    firstApp.use(errorHandler);

    const secondApp = express();
    secondApp.use(
      createApiRateLimiter({ limit: 1, windowMs: 60_000, storeFactory: factory }),
    );
    secondApp.get("/ping", (_request, response) => {
      response.json({ ok: true });
    });
    secondApp.use(errorHandler);

    const firstUrl = await listen(firstApp);
    const secondUrl = await listen(secondApp);
    expect((await fetch(`${firstUrl}/ping`)).status).toBe(200);
    const sharedLimited = await fetch(`${secondUrl}/ping`);
    expect(sharedLimited.status).toBe(429);
    expect(await sharedLimited.json()).toMatchObject({
      success: false,
      error: { code: "RATE_LIMITED" },
    });
  });

  it("fails closed with a standardized envelope when the store throws", async () => {
    let handlerCalled = false;
    const failingStore: Store = {
      increment() {
        throw new Error("shared store unavailable");
      },
      decrement() {},
      resetKey() {},
      resetAll() {},
    };
    const app = express();
    app.use(
      createApiRateLimiter({
        limit: 5,
        windowMs: 60_000,
        storeFactory: () => failingStore,
      }),
    );
    app.get("/ping", (_request, response) => {
      handlerCalled = true;
      response.json({ ok: true });
    });
    app.use(errorHandler);

    const baseUrl = await listen(app);
    const response = await fetch(`${baseUrl}/ping`);
    expect(response.status).toBe(500);
    const body = (await response.json()) as {
      success: boolean;
      error: { code: string; message: string };
    };
    expect(body).toEqual({
      success: false,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
    });
    expect(handlerCalled).toBe(false);
    expect(JSON.stringify(body)).not.toContain("shared store unavailable");
  });

  it("rejects a misconfigured factory instead of silently disabling limits", () => {
    expect(() =>
      createApiRateLimiter({
        storeFactory: () => undefined as unknown as Store,
      }),
    ).toThrow(/returned no store/);
  });
});
