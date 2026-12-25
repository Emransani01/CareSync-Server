import type { Server } from "node:http";

import express from "express";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { createApiRateLimiter } from "../src/middleware/rateLimit.js";
import { createCorsMiddleware } from "../src/middleware/security.js";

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

describe("app security configuration", () => {
  it("configures trust proxy from deployment settings", () => {
    expect(createApp().get("trust proxy")).toBe(0);
    expect(createApp({ trustProxyHops: 2 }).get("trust proxy")).toBe(2);
  });

  it("rate-limits requests with the standard error envelope", async () => {
    const app = express();
    app.use(
      createApiRateLimiter({
        limit: 1,
        windowMs: 60_000,
        code: "TEST_RATE_LIMITED",
        message: "Limited.",
      }),
    );
    app.get("/ping", (_request, response) => {
      response.json({ ok: true });
    });
    app.use(errorHandler);

    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    openServers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Test server did not expose a TCP port.");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    expect((await fetch(`${baseUrl}/ping`)).status).toBe(200);
    const limited = await fetch(`${baseUrl}/ping`);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({
      success: false,
      error: { code: "TEST_RATE_LIMITED", message: "Limited." },
    });
  });

  it("allows Idempotency-Key in CORS preflight without widening origins", async () => {
    const origin = "https://client.caresync.test";
    const app = express();
    app.use(createCorsMiddleware([origin]));
    app.post("/ping", (_request, response) => {
      response.json({ ok: true });
    });
    app.use(errorHandler);
    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    openServers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Test server did not expose a TCP port.");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const preflight = await fetch(`${baseUrl}/ping`, {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "Idempotency-Key",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
    expect(preflight.headers.get("access-control-allow-credentials")).toBe(
      "true",
    );
    expect(preflight.headers.get("access-control-allow-headers")).toContain(
      "Idempotency-Key",
    );

    const denied = await fetch(`${baseUrl}/ping`, {
      method: "OPTIONS",
      headers: {
        origin: "https://evil.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": "Idempotency-Key",
      },
    });
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("applies the general API limiter to the analytics compatibility alias", async () => {
    const app = createApp({ rateLimits: { api: { limit: 2 } } });
    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    openServers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Test server did not expose a TCP port.");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    expect((await fetch(`${baseUrl}/api/analytics/operator`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/analytics/operator`)).status).toBe(401);
    const limited = await fetch(`${baseUrl}/api/analytics/operator`);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({
      success: false,
      error: { code: "RATE_LIMITED" },
    });
  });

  it("applies the general API limiter to unversioned compatibility aliases", async () => {
    const app = createApp({ rateLimits: { api: { limit: 3 } } });
    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    openServers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Test server did not expose a TCP port.");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    expect((await fetch(`${baseUrl}/api/appointments`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/admin/operators`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/appointments`)).status).toBe(401);
    const limited = await fetch(`${baseUrl}/api/admin/operators`);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({
      success: false,
      error: { code: "RATE_LIMITED" },
    });
  });
});
