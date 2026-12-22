import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { AuditLogService } from "../src/audit/auditService.js";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuditLogRepository } from "./helpers/inMemoryAuditLogRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) continue;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

interface TestContext {
  baseUrl: string;
  auditRepository: InMemoryAuditLogRepository;
  seedUser: (role: "admin" | "operator" | "patient") => Promise<{ id: string; token: string }>;
}

async function startTestApp(): Promise<TestContext> {
  let tick = 0;
  const now = () => new Date(Date.parse("2026-09-03T10:00:00.000Z") + tick++ * 1000);
  const authRepository = new InMemoryAuthRepository(now);
  const auditRepository = new InMemoryAuditLogRepository(now);
  const auditService = new AuditLogService({ repository: auditRepository, now });
  const authService = new AuthService({ repository: authRepository, config, now });
  const app = createApp({
    config,
    repository: authRepository,
    authService,
    auditLogRepository: auditRepository,
    auditLogService: auditService,
    authRateLimit: { limit: 10_000, windowMs: 60_000 },
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  openServers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP port.");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    auditRepository,
    seedUser: async (role) => {
      const suffix = new Types.ObjectId().toHexString();
      const user = await authRepository.createUser({
        name: `Synthetic ${role} ${suffix}`,
        email: `${role}-${suffix}@example.test`,
        role,
        status: "active",
        emailVerified: true,
      });
      const session = await authService.issueSessionForUser(user);
      return { id: user.id, token: session.accessToken };
    },
  };
}

interface HttpResult {
  status: number;
  body: unknown;
  text: string;
}

async function request(
  baseUrl: string,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: text.length > 0 ? JSON.parse(text) : undefined, text };
}

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({ success: false, error: { code } });
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

describe("admin audit log HTTP endpoints", () => {
  it("restricts audit inspection and corrections to administrators", async () => {
    const context = await startTestApp();
    const admin = await context.seedUser("admin");
    const patient = await context.seedUser("patient");
    const operator = await context.seedUser("operator");
    const entityId = new Types.ObjectId().toHexString();
    const seeded = await context.auditRepository.append({
      actorType: "user",
      actorId: admin.id,
      actorRole: "admin",
      action: "account.suspended",
      entityType: "User",
      entityId,
      redactedSummary: "Account suspended; password=SuperSecret1!",
    });

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/admin/audit-logs"),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/admin/audit-logs", {
        token: patient.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", `/api/v1/admin/audit-logs/${seeded.id}`, {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", `/api/v1/admin/audit-logs/${seeded.id}/corrections`, {
        token: operator.token,
        body: { reason: "Not allowed" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expect(seeded.redactedSummary).not.toContain("SuperSecret1!");
  });

  it("lists, filters, reads, and appends corrections-as-new-events without exposing update or delete routes", async () => {
    const context = await startTestApp();
    const admin = await context.seedUser("admin");
    const entityId = new Types.ObjectId().toHexString();
    const first = await context.auditRepository.append({
      actorType: "user",
      actorId: admin.id,
      actorRole: "admin",
      action: "account.suspended",
      entityType: "User",
      entityId,
      redactedSummary: "Account suspended",
    });
    await context.auditRepository.append({
      actorType: "system",
      action: "appointment.hold_expired",
      entityType: "Appointment",
      entityId: new Types.ObjectId().toHexString(),
      redactedSummary: "Appointment hold expired",
    });

    const listed = await request(
      context.baseUrl,
      "GET",
      `/api/v1/admin/audit-logs?entityId=${entityId}&page=1&limit=10`,
      { token: admin.token },
    );
    expect(listed.status).toBe(200);
    const listedData = dataOf<{
      items: Array<{ id: string; summary: string }>;
      pagination: { totalItems: number; page: number; limit: number };
    }>(listed);
    expect(listedData.items).toEqual([
      expect.objectContaining({ id: first.id, summary: "Account suspended" }),
    ]);
    expect(listedData.pagination).toMatchObject({ totalItems: 1, page: 1, limit: 10 });
    expect(listed.text).not.toContain("SuperSecret");

    const fetched = await request(
      context.baseUrl,
      "GET",
      `/api/v1/admin/audit-logs/${first.id}`,
      { token: admin.token },
    );
    expect(fetched.status).toBe(200);
    expect(dataOf<{ auditLog: { id: string; action: string } }>(fetched).auditLog).toMatchObject({
      id: first.id,
      action: "account.suspended",
    });

    const correctionResult = await request(
      context.baseUrl,
      "POST",
      `/api/v1/admin/audit-logs/${first.id}/corrections`,
      {
        token: admin.token,
        body: { reason: "Corrected context; token=plain-token" },
      },
    );
    expect(correctionResult.status).toBe(201);
    const correction = dataOf<{ auditLog: { id: string; action: string; entityType: string; entityId: string; summary: string } }>(
      correctionResult,
    ).auditLog;
    expect(correction.id).not.toBe(first.id);
    expect(correction.action).toBe("audit.correction_recorded");
    expect(correction.entityType).toBe("AuditLog");
    expect(correction.entityId).toBe(first.id);
    expect(correction.summary).not.toContain("plain-token");
    expect(context.auditRepository.records).toHaveLength(3);

    const original = await request(
      context.baseUrl,
      "GET",
      `/api/v1/admin/audit-logs/${first.id}`,
      { token: admin.token },
    );
    expect(dataOf<{ auditLog: { summary: string } }>(original).auditLog.summary).toBe(
      "Account suspended",
    );

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/admin/audit-logs/bad-id", {
        token: admin.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        "/api/v1/admin/audit-logs/64d000000000000000000099",
        { token: admin.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/admin/audit-logs/${first.id}/corrections`,
        { token: admin.token, body: { reason: "   " } },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/admin/audit-logs/${first.id}/corrections`,
        { token: admin.token, body: { reason: "Valid", unexpected: true } },
      ),
      400,
      "VALIDATION_ERROR",
    );
    for (const method of ["PATCH", "PUT", "DELETE"]) {
      expectError(
        await request(context.baseUrl, method, `/api/v1/admin/audit-logs/${first.id}`, {
          token: admin.token,
        }),
        404,
        "NOT_FOUND",
      );
    }
  });
});
