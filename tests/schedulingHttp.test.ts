import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { SchedulingService } from "../src/scheduling/schedulingService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const MONDAY_0900 = "2026-08-03T03:00:00.000Z";
const MONDAY_0930 = "2026-08-03T03:30:00.000Z";
const MONDAY_1000 = "2026-08-03T04:00:00.000Z";
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
});

interface TestContext {
  baseUrl: string;
  authRepository: InMemoryAuthRepository;
  operatorRepository: InMemoryOperatorRepository;
  schedulingRepository: InMemorySchedulingRepository;
  lockService: ScheduleLockService;
  authService: AuthService;
}

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const operatorRepository = new InMemoryOperatorRepository(
    authRepository,
    now,
  );
  const discoveryRepository = new InMemoryDiscoveryRepository();
  const schedulingRepository = new InMemorySchedulingRepository(now);
  const authService = new AuthService({
    repository: authRepository,
    config,
    now,
  });
  const lockService = new ScheduleLockService({
    repository: schedulingRepository,
    now,
  });
  const schedulingService = new SchedulingService({
    repository: schedulingRepository,
    lockService,
    now,
  });

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    discoveryRepository,
    operatorRepository,
    schedulingRepository,
    scheduleLockService: lockService,
    schedulingService,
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
    operatorRepository,
    schedulingRepository,
    lockService,
    authService,
  };
}

interface SeededUser {
  id: string;
  token: string;
}

async function seedUser(
  context: TestContext,
  role: "admin" | "operator" | "patient",
  status: "active" | "suspended" = "active",
): Promise<SeededUser> {
  const suffix = new Types.ObjectId().toHexString();
  const user = await context.authRepository.createUser({
    name: `Synthetic ${role}`,
    email: `${role}-${suffix}@example.test`,
    role,
    status,
    emailVerified: true,
  });
  const session = await context.authService.issueSessionForUser(user);
  return { id: user.id, token: session.accessToken };
}

interface SeededOperator extends SeededUser {
  departmentId: string;
  clinicId: string;
  unverifiedClinicId: string;
}

async function seedOperator(
  context: TestContext,
  input: {
    verificationStatus?: "pending" | "verified" | "rejected";
    status?: "active" | "suspended";
  } = {},
): Promise<SeededOperator> {
  const departmentId = context.schedulingRepository.addDepartment({
    name: `Cardiology-${new Types.ObjectId().toHexString()}`,
    slug: `cardiology-${new Types.ObjectId().toHexString()}`,
  });
  const clinicId = context.schedulingRepository.addClinic({
    name: "Synthetic Verified Clinic",
    city: "Dhaka",
    address: "1 Synthetic Road",
    verificationStatus: "verified",
  });
  const unverifiedClinicId = context.schedulingRepository.addClinic({
    name: "Synthetic Pending Clinic",
    city: "Dhaka",
    address: "2 Synthetic Road",
    verificationStatus: "pending",
  });
  const user = await seedUser(context, "operator", input.status ?? "active");
  context.schedulingRepository.addAccount({
    id: user.id,
    name: `Synthetic operator`,
    role: "operator",
    status: input.status ?? "active",
  });
  const verificationStatus = input.verificationStatus ?? "verified";
  context.schedulingRepository.addProfile({
    userId: user.id,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus,
  });
  context.operatorRepository.addProfile({
    userId: user.id,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus,
  });
  return {
    ...user,
    departmentId,
    clinicId,
    unverifiedClinicId,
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
      ...(options.token
        ? { authorization: `Bearer ${options.token}` }
        : {}),
      ...(options.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
    },
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });
  const text = await response.text();
  const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: response.status, body, text };
}

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({
    success: false,
    error: { code },
  });
  expect(result.text).not.toMatch(/SENTINEL|passwordHash|storageKey|ownerToken/i);
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

function rulePayload(
  operator: SeededOperator,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    clinicId: operator.clinicId,
    dayOfWeek: 1,
    startMinute: 540,
    endMinute: 720,
    slotDurationMinutes: 30,
    mode: "online",
    ...overrides,
  };
}

describe("scheduling HTTP endpoints", () => {
  it("enforces authentication and operator role on management endpoints", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const admin = await seedUser(context, "admin");

    const unauthenticated = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/availability-rules",
    );
    expectError(unauthenticated, 401, "AUTH_REQUIRED");

    const asPatient = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/slots",
      { token: patient.token },
    );
    expectError(asPatient, 403, "AUTH_FORBIDDEN");

    const asAdmin = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      { token: admin.token, body: {} },
    );
    expectError(asAdmin, 403, "AUTH_FORBIDDEN");
  });

  it("blocks unverified and profile-less operators at the scheduling router middleware", async () => {
    const context = await startTestApp();
    const pending = await seedOperator(context, { verificationStatus: "pending" });
    const rejected = await seedOperator(context, { verificationStatus: "rejected" });
    const suspended = await seedOperator(context);
    context.authRepository.setUserStatus(suspended.id, "suspended");
    const noProfile = await seedUser(context, "operator");

    for (const operator of [pending, rejected]) {
      for (const [method, path] of [
        ["GET", "/api/v1/operators/me/availability-rules"],
        ["POST", "/api/v1/operators/me/availability-rules"],
        ["GET", "/api/v1/operators/me/slots"],
        ["POST", "/api/v1/operators/me/slots"],
      ] as const) {
        expectError(
          await request(context.baseUrl, method, path, {
            token: operator.token,
            ...(method === "POST" ? { body: {} } : {}),
          }),
          403,
          "OPERATOR_NOT_VERIFIED",
        );
      }
    }

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/operators/me/slots", {
        token: noProfile.token,
      }),
      404,
      "OPERATOR_PROFILE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/operators/me/slots", {
        token: suspended.token,
      }),
      403,
      "AUTH_ACCOUNT_SUSPENDED",
    );
  });

  it("manages availability rules through HTTP with ownership hiding and validation", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const otherOperator = await seedOperator(context);

    const created = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      { token: operator.token, body: rulePayload(operator) },
    );
    expect(created.status).toBe(201);
    const createdBody = dataOf<{ rule: { id: string; startTime: string; endTime: string; active: boolean } }>(created);
    expect(createdBody.rule).toMatchObject({
      startTime: "09:00",
      endTime: "12:00",
      active: true,
    });

    const duplicate = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      {
        token: operator.token,
        body: rulePayload(operator, { startMinute: 600, endMinute: 780 }),
      },
    );
    expectError(duplicate, 409, "AVAILABILITY_RULE_OVERLAP");

    const invalid = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      {
        token: operator.token,
        body: rulePayload(operator, { startMinute: 700, endMinute: 600 }),
      },
    );
    expectError(invalid, 400, "VALIDATION_ERROR");

    const unknownField = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      {
        token: operator.token,
        body: { ...rulePayload(operator), operatorId: otherOperator.id },
      },
    );
    expectError(unknownField, 400, "VALIDATION_ERROR");

    const unverifiedClinic = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      {
        token: operator.token,
        body: rulePayload(operator, { clinicId: operator.unverifiedClinicId }),
      },
    );
    expectError(unverifiedClinic, 400, "VALIDATION_ERROR");

    const list = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/availability-rules",
      { token: operator.token },
    );
    expect(list.status).toBe(200);
    const listBody = dataOf<{ items: Array<{ id: string }> }>(list);
    expect(listBody.items.map((item) => item.id)).toEqual([
      createdBody.rule.id,
    ]);

    const updated = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/operators/me/availability-rules/${createdBody.rule.id}`,
      { token: operator.token, body: { endMinute: 780 } },
    );
    expect(updated.status).toBe(200);
    expect(dataOf<{ rule: { endMinute: number } }>(updated).rule.endMinute).toBe(780);

    const foreignUpdate = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/operators/me/availability-rules/${createdBody.rule.id}`,
      { token: otherOperator.token, body: { endMinute: 720 } },
    );
    expectError(foreignUpdate, 404, "RESOURCE_NOT_FOUND");

    const deactivated = await request(
      context.baseUrl,
      "DELETE",
      `/api/v1/operators/me/availability-rules/${createdBody.rule.id}`,
      { token: operator.token },
    );
    expect(deactivated.status).toBe(200);
    expect(dataOf<{ rule: { active: boolean } }>(deactivated).rule.active).toBe(false);

    const filtered = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/availability-rules?includeInactive=true",
      { token: operator.token },
    );
    expect(dataOf<{ items: unknown[] }>(filtered).items).toHaveLength(1);

    const badQuery = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/availability-rules?includeInactive=yes",
      { token: operator.token },
    );
    expectError(badQuery, 400, "VALIDATION_ERROR");
  });

  it("returns 403 for unverified operators and manages slots with lock safety", async () => {
    const context = await startTestApp();
    const unverified = await seedOperator(context, {
      verificationStatus: "pending",
    });
    const blocked = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      { token: unverified.token, body: rulePayload(unverified) },
    );
    expectError(blocked, 403, "OPERATOR_NOT_VERIFIED");

    const operator = await seedOperator(context);
    const otherOperator = await seedOperator(context);
    const ruleResult = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      { token: operator.token, body: rulePayload(operator) },
    );
    const ruleId = dataOf<{ rule: { id: string } }>(ruleResult).rule.id;

    const slotBody = {
      availabilityRuleId: ruleId,
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      feePoisha: 150_050,
    };

    // An externally held ScheduleLock blocks mutations with 409.
    const lease = await context.lockService.acquireLease(operator.id);
    const locked = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/slots",
      { token: operator.token, body: slotBody },
    );
    expectError(locked, 409, "SCHEDULE_LOCK_BUSY");
    await context.lockService.releaseLease(operator.id, lease.ownerToken);

    // Validation failure inside the locked section still releases the lock.
    const unaligned = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/slots",
      {
        token: operator.token,
        body: {
          ...slotBody,
          startsAt: "2026-08-03T03:15:00.000Z",
          endsAt: "2026-08-03T03:45:00.000Z",
        },
      },
    );
    expectError(unaligned, 400, "VALIDATION_ERROR");

    const created = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/slots",
      { token: operator.token, body: slotBody },
    );
    expect(created.status).toBe(201);
    const slot = dataOf<{
      slot: {
        id: string;
        startsAt: string;
        startsAtDhaka: string;
        fee: { amount: string; currency: string };
        status: string;
      };
    }>(created).slot;
    expect(slot).toMatchObject({
      startsAt: MONDAY_0900,
      startsAtDhaka: "2026-08-03T09:00:00+06:00",
      fee: { currency: "BDT", amount: "1,500.50" },
      status: "available",
    });

    const overlap = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/slots",
      { token: operator.token, body: slotBody },
    );
    expectError(overlap, 409, "SLOT_OVERLAP");

    const foreignPatch = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/operators/me/slots/${slot.id}`,
      { token: otherOperator.token, body: { feePoisha: 100 } },
    );
    expectError(foreignPatch, 404, "RESOURCE_NOT_FOUND");

    const repriced = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/operators/me/slots/${slot.id}`,
      { token: operator.token, body: { feePoisha: 200_000 } },
    );
    expect(repriced.status).toBe(200);
    expect(dataOf<{ slot: { fee: { amount: string } } }>(repriced).slot.fee.amount).toBe(
      "2,000.00",
    );

    const cancelled = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/operators/me/slots/${slot.id}/status`,
      { token: operator.token, body: { status: "cancelled" } },
    );
    expect(cancelled.status).toBe(200);
    expect(dataOf<{ slot: { status: string } }>(cancelled).slot.status).toBe(
      "cancelled",
    );

    const list = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/slots?status=cancelled&page=1&limit=10",
      { token: operator.token },
    );
    expect(list.status).toBe(200);
    const listBody = dataOf<{
      items: Array<{ id: string }>;
      pagination: { totalItems: number; page: number };
    }>(list);
    expect(listBody.items.map((item) => item.id)).toEqual([slot.id]);
    expect(listBody.pagination).toMatchObject({ totalItems: 1, page: 1 });

    const invalidStatus = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/operators/me/slots/${slot.id}/status`,
      { token: operator.token, body: { status: "booked" } },
    );
    expectError(invalidStatus, 400, "VALIDATION_ERROR");

    const invalidId = await request(
      context.baseUrl,
      "PATCH",
      "/api/v1/operators/me/slots/not-an-id",
      { token: operator.token, body: { feePoisha: 100 } },
    );
    expectError(invalidId, 400, "VALIDATION_ERROR");
  });

  it("edits and removes slots through HTTP with ownership and status safety", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const otherOperator = await seedOperator(context);
    const ruleResult = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      { token: operator.token, body: rulePayload(operator) },
    );
    const ruleId = dataOf<{ rule: { id: string } }>(ruleResult).rule.id;
    const created = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/slots",
      {
        token: operator.token,
        body: {
          availabilityRuleId: ruleId,
          startsAt: MONDAY_0900,
          endsAt: MONDAY_0930,
          feePoisha: 150_000,
        },
      },
    );
    const slotId = dataOf<{ slot: { id: string } }>(created).slot.id;
    const slotPath = `/api/v1/operators/me/slots/${slotId}`;

    expectError(
      await request(context.baseUrl, "DELETE", slotPath),
      401,
      "AUTH_REQUIRED",
    );

    const rescheduled = await request(context.baseUrl, "PATCH", slotPath, {
      token: operator.token,
      body: { startsAt: MONDAY_0930, endsAt: MONDAY_1000 },
    });
    expect(rescheduled.status).toBe(200);
    const rescheduledBody = dataOf<{
      slot: { startsAt: string; endsAt: string; startsAtDhaka: string };
    }>(rescheduled).slot;
    expect(rescheduledBody).toMatchObject({
      startsAt: MONDAY_0930,
      endsAt: MONDAY_1000,
      startsAtDhaka: "2026-08-03T09:30:00+06:00",
    });

    const modeChanged = await request(context.baseUrl, "PATCH", slotPath, {
      token: operator.token,
      body: { mode: "in_person" },
    });
    expect(modeChanged.status).toBe(200);
    expect(dataOf<{ slot: { mode: string } }>(modeChanged).slot.mode).toBe(
      "in_person",
    );

    const invalidInterval = await request(
      context.baseUrl,
      "PATCH",
      slotPath,
      {
        token: operator.token,
        body: { startsAt: MONDAY_1000, endsAt: MONDAY_0930 },
      },
    );
    expectError(invalidInterval, 400, "VALIDATION_ERROR");

    const foreignEdit = await request(context.baseUrl, "PATCH", slotPath, {
      token: otherOperator.token,
      body: { feePoisha: 100 },
    });
    expectError(foreignEdit, 404, "RESOURCE_NOT_FOUND");
    expectError(
      await request(context.baseUrl, "DELETE", slotPath, {
        token: otherOperator.token,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const stored = context.schedulingRepository.slots.find(
      (entry) => entry.id === slotId,
    );
    if (!stored) {
      throw new Error("Expected slot in repository.");
    }
    stored.status = "booked";
    expectError(
      await request(context.baseUrl, "DELETE", slotPath, {
        token: operator.token,
      }),
      409,
      "SLOT_NOT_MODIFIABLE",
    );
    stored.status = "available";

    const deleted = await request(context.baseUrl, "DELETE", slotPath, {
      token: operator.token,
    });
    expect(deleted.status).toBe(200);
    expect(dataOf<{ slot: { id: string; status: string } }>(deleted).slot).toMatchObject({
      id: slotId,
      status: "available",
    });
    expect(context.schedulingRepository.slots).toHaveLength(0);
    expect(context.schedulingRepository.audits.at(-1)?.action).toBe(
      "slot.deleted",
    );

    expectError(
      await request(context.baseUrl, "DELETE", slotPath, {
        token: operator.token,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("serves public slot discovery without authentication and hides unavailable slots", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const ruleResult = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/availability-rules",
      { token: operator.token, body: rulePayload(operator) },
    );
    const ruleId = dataOf<{ rule: { id: string } }>(ruleResult).rule.id;
    const created = await request(
      context.baseUrl,
      "POST",
      "/api/v1/operators/me/slots",
      {
        token: operator.token,
        body: {
          availabilityRuleId: ruleId,
          startsAt: MONDAY_0900,
          endsAt: MONDAY_0930,
          feePoisha: 150_000,
        },
      },
    );
    const slotId = dataOf<{ slot: { id: string } }>(created).slot.id;

    const list = await request(context.baseUrl, "GET", "/api/v1/slots");
    expect(list.status).toBe(200);
    const listBody = dataOf<{
      items: Array<{ id: string; startsAtDhaka: string; feePoisha: number }>;
      pagination: { totalItems: number };
    }>(list);
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0]).toMatchObject({
      id: slotId,
      startsAtDhaka: "2026-08-03T09:00:00+06:00",
      feePoisha: 150_000,
    });
    expect(listBody.pagination.totalItems).toBe(1);

    const aliasList = await request(context.baseUrl, "GET", "/api/slots");
    expect(aliasList.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string }> }>(aliasList).items.map(
        (item) => item.id,
      ),
    ).toEqual([slotId]);

    const filtered = await request(
      context.baseUrl,
      "GET",
      `/api/v1/slots?operatorId=${operator.id}&date=2026-08-03&mode=online`,
    );
    expect(filtered.status).toBe(200);
    expect(dataOf<{ items: unknown[] }>(filtered).items).toHaveLength(1);

    const wrongDate = await request(
      context.baseUrl,
      "GET",
      `/api/v1/slots?date=2026-08-04`,
    );
    expect(dataOf<{ items: unknown[] }>(wrongDate).items).toHaveLength(0);

    const detail = await request(
      context.baseUrl,
      "GET",
      `/api/v1/slots/${slotId}`,
    );
    expect(detail.status).toBe(200);
    expect(dataOf<{ slot: { id: string } }>(detail).slot.id).toBe(slotId);

    const badDetail = await request(
      context.baseUrl,
      "GET",
      `/api/v1/slots/not-an-id`,
    );
    expectError(badDetail, 400, "VALIDATION_ERROR");

    const missingDetail = await request(
      context.baseUrl,
      "GET",
      "/api/v1/slots/6500000000000000000000aa",
    );
    expectError(missingDetail, 404, "RESOURCE_NOT_FOUND");

    const badRange = await request(
      context.baseUrl,
      "GET",
      "/api/v1/slots?date=2026-08-03&from=2026-08-03T00:00:00.000Z",
    );
    expectError(badRange, 400, "VALIDATION_ERROR");

    // Cancel the slot and confirm it disappears from public endpoints.
    await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/operators/me/slots/${slotId}/status`,
      { token: operator.token, body: { status: "cancelled" } },
    );
    const afterCancel = await request(context.baseUrl, "GET", "/api/v1/slots");
    expect(dataOf<{ items: unknown[] }>(afterCancel).items).toHaveLength(0);
    const hiddenDetail = await request(
      context.baseUrl,
      "GET",
      `/api/v1/slots/${slotId}`,
    );
    expectError(hiddenDetail, 404, "RESOURCE_NOT_FOUND");
  });
});

