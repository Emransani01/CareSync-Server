import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import type { DepartmentAdminDto } from "../src/departments/departmentDtos.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDepartmentRepository } from "./helpers/inMemoryDepartmentRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const config: AuthConfig = makeTestAuthConfig();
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

interface TestContext {
  baseUrl: string;
  authRepository: InMemoryAuthRepository;
  departmentRepository: InMemoryDepartmentRepository;
  discoveryRepository: InMemoryDiscoveryRepository;
}

async function startTestApp(): Promise<TestContext> {
  const authRepository = new InMemoryAuthRepository(() => NOW);
  const departmentRepository = new InMemoryDepartmentRepository(() => NOW);
  const discoveryRepository = new InMemoryDiscoveryRepository();
  const authService = new AuthService({
    repository: authRepository,
    config,
    now: () => NOW,
  });

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    discoveryRepository,
    departmentRepository,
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
    departmentRepository,
    discoveryRepository,
  };
}

async function seedUser(
  context: TestContext,
  role: "admin" | "operator" | "patient",
): Promise<{ id: string; token: string }> {
  const suffix = new Types.ObjectId().toHexString();
  const user = await context.authRepository.createUser({
    name: `Synthetic ${role}`,
    email: `${role}-${suffix}@example.test`,
    role,
    status: "active",
    emailVerified: true,
  });
  const authService = new AuthService({
    repository: context.authRepository,
    config,
    now: () => NOW,
  });
  const issued = await authService.issueSessionForUser(user);
  return { id: user.id, token: issued.accessToken };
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
  expect(result.body).toMatchObject({ success: false, error: { code } });
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

const ADMIN_PATH = "/api/v1/admin/departments";

describe("admin department management authorization", () => {
  it("requires authentication for every department management route", async () => {
    const { baseUrl } = await startTestApp();
    const id = new Types.ObjectId().toHexString();
    for (const [method, path, body] of [
      ["GET", ADMIN_PATH, undefined],
      ["POST", ADMIN_PATH, { name: "Cardiology" }],
      ["GET", `${ADMIN_PATH}/${id}`, undefined],
      ["PATCH", `${ADMIN_PATH}/${id}`, { name: "Cardiology" }],
      ["POST", `${ADMIN_PATH}/${id}/activate`, {}],
      ["POST", `${ADMIN_PATH}/${id}/deactivate`, {}],
    ] as const) {
      const result = await request(baseUrl, method, path, {
        ...(body !== undefined ? { body } : {}),
      });
      expectError(result, 401, "AUTH_REQUIRED");
    }
  });

  it("blocks patients and operators from department management", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");

    for (const actor of [patient, operator]) {
      expectError(
        await request(context.baseUrl, "GET", ADMIN_PATH, {
          token: actor.token,
        }),
        403,
        "AUTH_FORBIDDEN",
      );
      expectError(
        await request(context.baseUrl, "POST", ADMIN_PATH, {
          token: actor.token,
          body: { name: "Cardiology" },
        }),
        403,
        "AUTH_FORBIDDEN",
      );
    }
    expect(context.departmentRepository.audits).toHaveLength(0);
  });
});

describe("admin department CRUD", () => {
  it("creates, lists, searches, and updates departments with audit records", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");

    const created = await request(context.baseUrl, "POST", ADMIN_PATH, {
      token: admin.token,
      body: {
        name: "Cardiology",
        description: "Heart and cardiovascular care",
        icon: "heart-pulse",
      },
    });
    expect(created.status).toBe(201);
    const cardiology = dataOf<{ department: DepartmentAdminDto }>(created)
      .department;
    expect(cardiology).toMatchObject({
      name: "Cardiology",
      slug: "cardiology",
      description: "Heart and cardiovascular care",
      icon: "heart-pulse",
      isActive: true,
    });
    expect(cardiology).not.toHaveProperty("__v");

    const general = await request(context.baseUrl, "POST", ADMIN_PATH, {
      token: admin.token,
      body: {
        name: "General Medicine",
        slug: "general-medicine",
        description: "General adult care",
      },
    });
    expect(general.status).toBe(201);

    const list = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_PATH}?q=cardio&page=1&limit=10`,
      { token: admin.token },
    );
    expect(list.status).toBe(200);
    const page = dataOf<{
      items: DepartmentAdminDto[];
      pagination: { totalItems: number };
    }>(list);
    expect(page.items.map((item) => item.id)).toEqual([cardiology.id]);
    expect(page.pagination.totalItems).toBe(1);

    const updated = await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${cardiology.id}`,
      {
        token: admin.token,
        body: {
          name: "Heart and Vascular",
          slug: "heart-vascular",
          description: null,
          icon: null,
        },
      },
    );
    expect(updated.status).toBe(200);
    const updatedDepartment = dataOf<{ department: DepartmentAdminDto }>(
      updated,
    ).department;
    expect(updatedDepartment).toMatchObject({
      id: cardiology.id,
      name: "Heart and Vascular",
      slug: "heart-vascular",
    });
    expect(updatedDepartment.description).toBeUndefined();
    expect(updatedDepartment.icon).toBeUndefined();

    const detail = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_PATH}/${cardiology.id}`,
      { token: admin.token },
    );
    expect(dataOf<{ department: DepartmentAdminDto }>(detail).department.name)
      .toBe("Heart and Vascular");

    expect(context.departmentRepository.audits.map((audit) => audit.action))
      .toEqual([
        "department.created",
        "department.created",
        "department.updated",
      ]);
    expect(
      context.departmentRepository.audits.every(
        (audit) => audit.actorRole === "admin" && audit.entityType === "Department",
      ),
    ).toBe(true);
  });

  it("prevents duplicate names and slugs", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");

    const first = await request(context.baseUrl, "POST", ADMIN_PATH, {
      token: admin.token,
      body: { name: "Cardiology", slug: "cardiology" },
    });
    expect(first.status).toBe(201);

    expectError(
      await request(context.baseUrl, "POST", ADMIN_PATH, {
        token: admin.token,
        body: { name: "cardiology", slug: "heart" },
      }),
      409,
      "DEPARTMENT_NAME_ALREADY_EXISTS",
    );
    expectError(
      await request(context.baseUrl, "POST", ADMIN_PATH, {
        token: admin.token,
        body: { name: "Heart Care", slug: "cardiology" },
      }),
      409,
      "DEPARTMENT_SLUG_ALREADY_EXISTS",
    );

    const second = await request(context.baseUrl, "POST", ADMIN_PATH, {
      token: admin.token,
      body: { name: "Neurology", slug: "neurology" },
    });
    expect(second.status).toBe(201);
    const neurologyId = dataOf<{ department: DepartmentAdminDto }>(second)
      .department.id;

    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `${ADMIN_PATH}/${neurologyId}`,
        {
          token: admin.token,
          body: { name: "CARDIOLOGY" },
        },
      ),
      409,
      "DEPARTMENT_NAME_ALREADY_EXISTS",
    );
  });

  it("validates department input and identifiers", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");

    expectError(
      await request(context.baseUrl, "POST", ADMIN_PATH, {
        token: admin.token,
        body: { name: "Cardiology", slug: "Not A Slug" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", ADMIN_PATH, {
        token: admin.token,
        body: { name: "Cardiology", isActive: false },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", ADMIN_PATH, {
        token: admin.token,
        body: { name: "" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${ADMIN_PATH}/not-an-object-id`,
        { token: admin.token },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${ADMIN_PATH}/${new Types.ObjectId().toHexString()}`,
        { token: admin.token },
      ),
      404,
      "DEPARTMENT_NOT_FOUND",
    );
  });

  it("activates and deactivates departments with transition protection", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const created = await request(context.baseUrl, "POST", ADMIN_PATH, {
      token: admin.token,
      body: { name: "Pediatrics" },
    });
    const department = dataOf<{ department: DepartmentAdminDto }>(created)
      .department;

    const deactivated = await request(
      context.baseUrl,
      "POST",
      `${ADMIN_PATH}/${department.id}/deactivate`,
      { token: admin.token, body: { reason: "Seasonal closure" } },
    );
    expect(deactivated.status).toBe(200);
    expect(
      dataOf<{ department: DepartmentAdminDto }>(deactivated).department
        .isActive,
    ).toBe(false);

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${ADMIN_PATH}/${department.id}/deactivate`,
        { token: admin.token, body: {} },
      ),
      409,
      "DEPARTMENT_STATUS_INVALID_TRANSITION",
    );

    const filtered = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_PATH}?isActive=false`,
      { token: admin.token },
    );
    expect(
      dataOf<{ items: DepartmentAdminDto[] }>(filtered).items.map(
        (item) => item.id,
      ),
    ).toEqual([department.id]);

    const reactivated = await request(
      context.baseUrl,
      "POST",
      `${ADMIN_PATH}/${department.id}/activate`,
      { token: admin.token, body: {} },
    );
    expect(reactivated.status).toBe(200);
    expect(
      dataOf<{ department: DepartmentAdminDto }>(reactivated).department
        .isActive,
    ).toBe(true);
  });
});

describe("public department visibility", () => {
  it("hides inactive departments from the existing public API", async () => {
    const context = await startTestApp();
    const activeId = context.discoveryRepository.addDepartment({
      name: "Cardiology",
      slug: "cardiology",
    });
    const inactiveId = context.discoveryRepository.addDepartment({
      name: "Retired Department",
      slug: "retired-department",
      isActive: false,
    });

    const list = await request(
      context.baseUrl,
      "GET",
      "/api/v1/departments?limit=50",
    );
    expect(list.status).toBe(200);
    const body = dataOf<{ items: Array<{ id: string }> }>(list);
    expect(body.items.map((item) => item.id)).toEqual([activeId]);
    expect(JSON.stringify(body)).not.toContain(inactiveId);

    expectError(
      await request(context.baseUrl, "GET", `/api/v1/departments/${inactiveId}`),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });
});
