import type { Server } from "node:http";

import express from "express";
import { afterEach, describe, expect, it } from "vitest";

import type { HealthReadinessSnapshot } from "../src/health/readiness.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { createHealthRouter } from "../src/routes/health.routes.js";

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

function readySnapshot(
  overrides: Partial<HealthReadinessSnapshot> = {},
): HealthReadinessSnapshot {
  return {
    database: "connected",
    topology: { topology: "replica_set", writablePrimary: true },
    indexes: {
      status: "ready",
      declaredIndexes: 83,
      present: 82,
      missing: 0,
      conflicts: 0,
      duplicateBlockers: 0,
      checkedAt: "2026-12-25T00:00:00.000Z",
    },
    ready: true,
    ...overrides,
  };
}

async function startHealthApp(
  snapshot: HealthReadinessSnapshot | (() => Promise<HealthReadinessSnapshot>),
): Promise<string> {
  const app = express();
  app.use(
    "/api/v1/health",
    createHealthRouter({
      readinessProbe:
        typeof snapshot === "function" ? snapshot : async () => snapshot,
    }),
  );
  app.use(errorHandler);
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

describe("health readiness", () => {
  it("returns 200 ok when connected to a writable replica set with all indexes", async () => {
    const baseUrl = await startHealthApp(readySnapshot());
    const response = await fetch(`${baseUrl}/api/v1/health`);
    const body = (await response.json()) as {
      success: boolean;
      data: {
        status: string;
        database: string;
        topology: { topology: string; writablePrimary: boolean };
        indexes: { status: string; missing: number };
      };
    };
    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      status: "ok",
      database: "connected",
      topology: { topology: "replica_set", writablePrimary: true },
      indexes: { status: "ready", missing: 0 },
    });
  });

  it("returns 503 degraded when the database is disconnected", async () => {
    const baseUrl = await startHealthApp(
      readySnapshot({
        database: "disconnected",
        topology: { topology: "unknown", writablePrimary: false },
        indexes: {
          status: "unknown",
          declaredIndexes: 0,
          present: 0,
          missing: 0,
          conflicts: 0,
          duplicateBlockers: 0,
          checkedAt: "2026-12-25T00:00:00.000Z",
        },
        ready: false,
      }),
    );
    const response = await fetch(`${baseUrl}/api/v1/health`);
    const body = (await response.json()) as {
      success: boolean;
      data: { status: string; database: string };
    };
    expect(response.status).toBe(503);
    expect(body.success).toBe(false);
    expect(body.data).toMatchObject({
      status: "degraded",
      database: "disconnected",
    });
    // No connection string, host or credential is exposed.
    expect(JSON.stringify(body)).not.toMatch(/mongodb(\+srv)?:\/\//);
  });

  it("returns 503 when declared indexes are missing", async () => {
    const baseUrl = await startHealthApp(
      readySnapshot({
        indexes: {
          status: "missing",
          declaredIndexes: 83,
          present: 80,
          missing: 2,
          conflicts: 0,
          duplicateBlockers: 0,
          checkedAt: "2026-12-25T00:00:00.000Z",
        },
        ready: false,
      }),
    );
    const response = await fetch(`${baseUrl}/api/v1/health`);
    const body = (await response.json()) as {
      success: boolean;
      data: { status: string; indexes: { status: string; missing: number } };
    };
    expect(response.status).toBe(503);
    expect(body.success).toBe(false);
    expect(body.data).toMatchObject({
      status: "degraded",
      indexes: { status: "missing", missing: 2 },
    });
  });

  it("returns 503 when MongoDB is standalone or a non-writable replica member", async () => {
    const baseUrl = await startHealthApp(
      readySnapshot({
        topology: { topology: "standalone", writablePrimary: true },
        ready: false,
      }),
    );
    const standalone = await fetch(`${baseUrl}/api/v1/health`);
    expect(standalone.status).toBe(503);
    const body = (await standalone.json()) as {
      data: { topology: { topology: string; writablePrimary: boolean } };
    };
    expect(body.data.topology).toEqual({
      topology: "standalone",
      writablePrimary: true,
    });
  });

  it("degrades safely when the readiness probe throws", async () => {
    const baseUrl = await startHealthApp(async () => {
      throw new Error("probe failure with mongodb://secret");
    });
    const response = await fetch(`${baseUrl}/api/v1/health`);
    const body = (await response.json()) as {
      success: boolean;
      data: { status: string; database: string; indexes: { status: string } };
    };
    expect(response.status).toBe(503);
    expect(body.success).toBe(false);
    expect(body.data).toMatchObject({
      status: "degraded",
      database: "unknown",
      indexes: { status: "unknown" },
    });
    expect(JSON.stringify(body)).not.toContain("mongodb://");
  });
});
