import type { Server } from "node:http";

import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "../src/middleware/errorHandler.js";

const state = vi.hoisted(() => ({ database: "connected" }));

vi.mock("../src/config/database.js", () => ({
  getDatabaseConnectionState: () => state.database,
}));

import { healthRouter } from "../src/routes/health.routes.js";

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

async function startHealthApp(): Promise<string> {
  const app = express();
  app.use("/api/v1/health", healthRouter);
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
  it("returns 200 ok when the database is connected", async () => {
    state.database = "connected";
    const baseUrl = await startHealthApp();
    const response = await fetch(`${baseUrl}/api/v1/health`);
    const body = (await response.json()) as {
      success: boolean;
      data: { status: string; database: string };
    };
    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      status: "ok",
      database: "connected",
    });
  });

  it("returns 503 degraded when the database is disconnected", async () => {
    state.database = "disconnected";
    const baseUrl = await startHealthApp();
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
});
