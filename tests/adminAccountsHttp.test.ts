import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { AccountAdminService } from "../src/accounts/accountAdminService.js";
import { AuditLogService } from "../src/audit/auditService.js";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAccountAdminRepository } from "./helpers/inMemoryAccountAdminRepository.js";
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
  authRepository: InMemoryAuthRepository;
  auditRepository: InMemoryAuditLogRepository;
  authService: AuthService;
  seedUser: (
    role: "admin" | "operator" | "patient",
    options?: { withOperatorProfile?: boolean },
  ) => Promise<{ id: string; token: string; refreshToken: string }>;
}

async function startTestApp(): Promise<TestContext> {
  let tick = 0;
  const now = () => new Date(Date.parse("2026-09-04T06:00:00.000Z") + tick++ * 1000);
  const authRepository = new InMemoryAuthRepository(now);
  const auditRepository = new InMemoryAuditLogRepository(now);
  const accountRepository = new InMemoryAccountAdminRepository(
    authRepository,
    auditRepository,
    now,
  );
  const auditService = new AuditLogService({ repository: auditRepository, now });
  const accountService = new AccountAdminService({ repository: accountRepository, now });
  const authService = new AuthService({ repository: authRepository, config, now });
  const app = createApp({
    config,
    repository: authRepository,
    authService,
    auditLogRepository: auditRepository,
    auditLogService: auditService,
    accountAdminRepository: accountRepository,
    accountAdminService: accountService,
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
    authRepository,
    auditRepository,
    authService,
    seedUser: async (role, options = {}) => {
      const suffix = new Types.ObjectId().toHexString();
      const user = await authRepository.createUser({
        name: `Synthetic ${role} ${suffix}`,
        email: `${role}-${suffix}@example.test`,
        role,
        status: "active",
        emailVerified: true,
      });
      if (options.withOperatorProfile) {
        await authRepository.createOperatorProfile({
          userId: user.id,
          licenseNumber: `SYN-${suffix.slice(-8)}`,
          departmentId: new Types.ObjectId().toHexString(),
          clinicIds: [],
          verificationStatus: "pending",
        });
      }
      const session = await authService.issueSessionForUser(user);
      return {
        id: user.id,
        token: session.accessToken,
        refreshToken: session.refreshToken,
      };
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

describe("admin account lifecycle HTTP endpoints", () => {
  it("restricts account management to administrators and supports listing and filtering", async () => {
    const context = await startTestApp();
    const admin = await context.seedUser("admin");
    const patient = await context.seedUser("patient");
    const operator = await context.seedUser("operator", { withOperatorProfile: true });
    const otherPatient = await context.seedUser("patient");

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/admin/accounts"),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/admin/accounts", {
        token: patient.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", `/api/v1/admin/accounts/${otherPatient.id}`, {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );

    const listed = await request(context.baseUrl, "GET", "/api/v1/admin/accounts?limit=2", {
      token: admin.token,
    });
    expect(listed.status).toBe(200);
    const listData = dataOf<{
      items: Array<{ id: string }>;
      pagination: { totalItems: number; totalPages: number };
    }>(listed);
    expect(listData.items).toHaveLength(2);
    expect(listData.pagination).toMatchObject({ totalItems: 4, totalPages: 2 });
    expect(listed.text).not.toContain("password");

    const patients = await request(
      context.baseUrl,
      "GET",
      "/api/v1/admin/accounts?role=patient&limit=10",
      { token: admin.token },
    );
    expect(
      dataOf<{ items: Array<{ id: string; role: string }> }>(patients).items.map(
        (item) => item.id,
      ),
    ).toEqual([otherPatient.id, patient.id]);

    const detail = await request(
      context.baseUrl,
      "GET",
      `/api/v1/admin/accounts/${operator.id}`,
      { token: admin.token },
    );
    expect(detail.status).toBe(200);
    expect(dataOf<{ account: { id: string; role: string } }>(detail).account).toMatchObject({
      id: operator.id,
      role: "operator",
    });
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/admin/accounts/bad-id", {
        token: admin.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        "/api/v1/admin/accounts/64e000000000000000000099",
        { token: admin.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/admin/accounts?role=owner", {
        token: admin.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("suspends, revokes sessions, blocks stale access, and reactivates accounts with audit records", async () => {
    const context = await startTestApp();
    const admin = await context.seedUser("admin");
    const patient = await context.seedUser("patient");
    await context.authService.issueSessionForUser(
      (await context.authRepository.findUserById(patient.id))!,
    );

    const suspended = await request(
      context.baseUrl,
      "POST",
      `/api/v1/admin/accounts/${patient.id}/suspend`,
      {
        token: admin.token,
        body: { reason: "Policy review; token=should-not-leak" },
      },
    );
    expect(suspended.status).toBe(200);
    expect(dataOf<{ account: { status: string } }>(suspended).account.status).toBe(
      "suspended",
    );
    const sessions = context.authRepository
      .allSessions()
      .filter((session) => session.userId === patient.id);
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(sessions.every((session) => session.revokedAt instanceof Date)).toBe(true);
    await expect(
      context.authService.refresh(patient.refreshToken),
    ).rejects.toMatchObject({ code: "AUTH_REFRESH_REUSED", statusCode: 401 });

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/auth/me", {
        token: patient.token,
      }),
      403,
      "AUTH_ACCOUNT_SUSPENDED",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/admin/accounts/${patient.id}/suspend`,
        { token: admin.token, body: {} },
      ),
      409,
      "ACCOUNT_INVALID_TRANSITION",
    );

    const reactivated = await request(
      context.baseUrl,
      "POST",
      `/api/v1/admin/accounts/${patient.id}/reactivate`,
      { token: admin.token, body: { reason: "Review complete" } },
    );
    expect(reactivated.status).toBe(200);
    expect(dataOf<{ account: { status: string } }>(reactivated).account.status).toBe(
      "active",
    );
    expect(
      context.authRepository
        .allSessions()
        .filter((session) => session.userId === patient.id)
        .every((session) => session.revokedAt instanceof Date),
    ).toBe(true);
    const refreshedList = await request(
      context.baseUrl,
      "GET",
      `/api/v1/auth/me`,
      { token: patient.token },
    );
    expect(refreshedList.status).toBe(200);

    const auditList = await request(
      context.baseUrl,
      "GET",
      `/api/v1/admin/audit-logs?entityId=${patient.id}&limit=10`,
      { token: admin.token },
    );
    expect(auditList.status).toBe(200);
    const auditItems = dataOf<{ items: Array<{ action: string; summary: string }> }>(
      auditList,
    ).items;
    expect(auditItems.map((item) => item.action)).toEqual([
      "account.reactivated",
      "account.suspended",
    ]);
    expect(auditList.text).not.toContain("should-not-leak");
  });

  it("changes roles with operator-profile checks, revokes old sessions, and invalidates stale role tokens", async () => {
    const context = await startTestApp();
    const admin = await context.seedUser("admin");
    const operator = await context.seedUser("operator", { withOperatorProfile: true });
    const patient = await context.seedUser("patient");

    const demotedResult = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/admin/accounts/${operator.id}/role`,
      { token: admin.token, body: { role: "patient", reason: "Offline review" } },
    );
    expect(demotedResult.status).toBe(200);
    expect(dataOf<{ account: { role: string } }>(demotedResult).account.role).toBe(
      "patient",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/auth/me", {
        token: operator.token,
      }),
      401,
      "AUTH_INVALID_TOKEN",
    );
    expect(
      context.authRepository
        .allSessions()
        .filter((session) => session.userId === operator.id)
        .every((session) => session.revokedAt instanceof Date),
    ).toBe(true);
    await expect(
      context.authService.refresh(operator.refreshToken),
    ).rejects.toMatchObject({ code: "AUTH_REFRESH_REUSED" });

    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `/api/v1/admin/accounts/${patient.id}/role`,
        { token: admin.token, body: { role: "operator" } },
      ),
      409,
      "ACCOUNT_OPERATOR_PROFILE_REQUIRED",
    );
    await context.authRepository.createOperatorProfile({
      userId: patient.id,
      licenseNumber: "SYN-PROMOTED-1",
      departmentId: new Types.ObjectId().toHexString(),
      clinicIds: [],
      verificationStatus: "pending",
    });
    const promoted = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/admin/accounts/${patient.id}/role`,
      { token: admin.token, body: { role: "operator", reason: "Credentials checked" } },
    );
    expect(promoted.status).toBe(200);
    expect(dataOf<{ account: { role: string } }>(promoted).account.role).toBe("operator");
    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `/api/v1/admin/accounts/${patient.id}/role`,
        { token: admin.token, body: { role: "admin" } },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `/api/v1/admin/accounts/${patient.id}/role`,
        { token: admin.token, body: { role: "operator" } },
      ),
      409,
      "ACCOUNT_INVALID_TRANSITION",
    );
  });

  it("prohibits administrator suspension, role change, session revocation, and deletion", async () => {
    const context = await startTestApp();
    const admin = await context.seedUser("admin");
    const otherAdmin = await context.seedUser("admin");

    expectError(
      await request(context.baseUrl, "POST", `/api/v1/admin/accounts/${otherAdmin.id}/suspend`, {
        token: admin.token,
        body: {},
      }),
      403,
      "ADMIN_ACCOUNT_PROTECTED",
    );
    expectError(
      await request(context.baseUrl, "POST", `/api/v1/admin/accounts/${otherAdmin.id}/reactivate`, {
        token: admin.token,
        body: {},
      }),
      403,
      "ADMIN_ACCOUNT_PROTECTED",
    );
    expectError(
      await request(context.baseUrl, "PATCH", `/api/v1/admin/accounts/${otherAdmin.id}/role`, {
        token: admin.token,
        body: { role: "patient" },
      }),
      403,
      "ADMIN_ACCOUNT_PROTECTED",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/admin/accounts/${otherAdmin.id}/revoke-sessions`,
        { token: admin.token, body: {} },
      ),
      403,
      "ADMIN_ACCOUNT_PROTECTED",
    );
    expectError(
      await request(context.baseUrl, "DELETE", `/api/v1/admin/accounts/${otherAdmin.id}`, {
        token: admin.token,
      }),
      404,
      "NOT_FOUND",
    );
    expect((await context.authRepository.findUserById(otherAdmin.id))?.role).toBe("admin");
    expect((await context.authRepository.findUserById(otherAdmin.id))?.status).toBe("active");
    expect(
      context.authRepository
        .allSessions()
        .filter((session) => session.userId === otherAdmin.id)
        .every((session) => session.revokedAt === undefined),
    ).toBe(true);
    expect(context.auditRepository.records).toHaveLength(0);

    const patient = await context.seedUser("patient");
    await context.authService.issueSessionForUser(
      (await context.authRepository.findUserById(patient.id))!,
    );
    const revoked = await request(
      context.baseUrl,
      "POST",
      `/api/v1/admin/accounts/${patient.id}/revoke-sessions`,
      { token: admin.token, body: { reason: "Security review" } },
    );
    expect(revoked.status).toBe(200);
    expect(dataOf<{ revokedCount: number; account: { id: string } }>(revoked)).toMatchObject({
      revokedCount: 2,
      account: { id: patient.id },
    });
  });
});
