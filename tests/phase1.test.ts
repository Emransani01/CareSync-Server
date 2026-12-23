import type { Server } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { app } from "../src/app.js";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const listeningServer = app.listen(0, () => resolve(listeningServer));
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP port.");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
});

describe("Phase 1 HTTP behavior regression", () => {
  it("returns the health response envelope", async () => {
    const response = await fetch(`${baseUrl}/api/v1/health`);
    const body = (await response.json()) as {
      success: boolean;
      data: {
        status: string;
        database: string;
        uptimeSeconds: number;
        timestamp: string;
      };
    };

    // Readiness: no database is connected in this HTTP-only test.
    expect(response.status).toBe(503);
    expect(body.success).toBe(false);
    expect(body.data.status).toBe("degraded");
    expect(body.data.database).toBe("disconnected");
    expect(typeof body.data.uptimeSeconds).toBe("number");
    expect(Number.isNaN(Date.parse(body.data.timestamp))).toBe(false);
  });

  it("returns the standardized 404 envelope", async () => {
    const response = await fetch(`${baseUrl}/api/v1/not-a-route`);
    const body = (await response.json()) as unknown;

    expect(response.status).toBe(404);
    expect(body).toEqual({
      success: false,
      error: {
        code: "NOT_FOUND",
        message: "The requested route was not found.",
      },
    });
  });

  it("returns the standardized invalid JSON error", async () => {
    const response = await fetch(`${baseUrl}/api/v1/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    const body = (await response.json()) as unknown;

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false,
      error: {
        code: "INVALID_JSON",
        message: "Request body contains invalid JSON.",
      },
    });
  });
});
