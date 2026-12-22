import type { Server } from "node:http";

import express from "express";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { createApiRateLimiter } from "../src/middleware/rateLimit.js";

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
});
