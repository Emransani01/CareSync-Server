import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AdminClinicDto } from "../src/clinics/clinicDtos.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryClinicRepository } from "./helpers/inMemoryClinicRepository.js";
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
  clinicRepository: InMemoryClinicRepository;
}

async function startTestApp(): Promise<TestContext> {
  const authRepository = new InMemoryAuthRepository(() => NOW);
  const clinicRepository = new InMemoryClinicRepository();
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
    clinicRepository,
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
    clinicRepository,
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

function dataOf<T>(result: HttpResult): T {
  expect(result.status).toBeLessThan(300);
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

function expectError(
  result: HttpResult,
  status: number,
  code: string,
): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({
    success: false,
    error: { code },
  });
}

function clinicPayload(overrides: Record<string, unknown> = {}) {
  return {
    name: "Synthetic Clinic",
    address: "12 Synthetic Road",
    city: "Dhaka",
    division: "dhaka",
    district: "dhaka",
    location: { type: "Point", coordinates: [90.4125, 23.8103] },
    departmentIds: [],
    amenities: ["Parking"],
    ...overrides,
  };
}

const CLINICS_PATH = "/api/v1/admin/clinics";

describe("admin clinic management", () => {
  it("creates a clinic with structured location and records an audit entry", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const departmentId = new Types.ObjectId().toHexString();
    context.clinicRepository.departmentIds.add(departmentId);

    const created = await request(context.baseUrl, "POST", CLINICS_PATH, {
      token: admin.token,
      body: clinicPayload({
        name: "  Test Chamber  ",
        departmentIds: [departmentId],
      }),
    });
    const { clinic } = dataOf<{ clinic: AdminClinicDto }>(created);

    expect(created.status).toBe(201);
    expect(clinic.name).toBe("Test Chamber");
    expect(clinic.slug).toBe("test-chamber");
    expect(clinic.division).toBe("dhaka");
    expect(clinic.district).toBe("dhaka");
    expect(clinic.location).toEqual({
      type: "Point",
      coordinates: [90.4125, 23.8103],
    });
    expect(clinic.departmentIds).toEqual([departmentId]);
    expect(clinic.verificationStatus).toBe("pending");
    expect(clinic.verifiedAt).toBeUndefined();

    expect(context.clinicRepository.audits).toContainEqual(
      expect.objectContaining({
        action: "clinic.created",
        entityType: "Clinic",
        entityId: clinic.id,
      }),
    );

    const detail = await request(
      context.baseUrl,
      "GET",
      `${CLINICS_PATH}/${clinic.id}`,
      { token: admin.token },
    );
    expect(dataOf<{ clinic: AdminClinicDto }>(detail).clinic.id).toBe(
      clinic.id,
    );
  });

  it("rejects invalid location pairs, unknown departments, and malformed payloads", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");

    expectError(
      await request(context.baseUrl, "POST", CLINICS_PATH, {
        token: admin.token,
        body: clinicPayload({ district: "khulna" }),
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", CLINICS_PATH, {
        token: admin.token,
        body: clinicPayload({ division: "dhaka", district: "khulna" }),
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", CLINICS_PATH, {
        token: admin.token,
        body: clinicPayload({ division: "atlantis" }),
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", CLINICS_PATH, {
        token: admin.token,
        body: clinicPayload({
          departmentIds: [new Types.ObjectId().toHexString()],
        }),
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", CLINICS_PATH, {
        token: admin.token,
        body: clinicPayload({ address: "" }),
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("updates editable fields but never verification status", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const clinicId = context.clinicRepository.addClinic({
      name: "Editable Clinic",
      slug: "editable-clinic",
    });

    const updated = await request(
      context.baseUrl,
      "PATCH",
      `${CLINICS_PATH}/${clinicId}`,
      {
        token: admin.token,
        body: {
          name: "Renamed Clinic",
          city: "Chattogram",
          division: "chattogram",
          district: "chattogram",
          amenities: ["Parking", "Pharmacy"],
        },
      },
    );
    const { clinic } = dataOf<{ clinic: AdminClinicDto }>(updated);
    expect(clinic.name).toBe("Renamed Clinic");
    expect(clinic.city).toBe("Chattogram");
    expect(clinic.division).toBe("chattogram");
    expect(clinic.amenities).toEqual(["Parking", "Pharmacy"]);

    expectError(
      await request(context.baseUrl, "PATCH", `${CLINICS_PATH}/${clinicId}`, {
        token: admin.token,
        body: { verificationStatus: "verified" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expect(
      context.clinicRepository.clinics.find((item) => item.id === clinicId)
        ?.verificationStatus,
    ).toBe("pending");
  });

  it("lists, searches, filters, and paginates clinics", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    context.clinicRepository.addClinic({
      name: "Dhaka Heart Clinic",
      slug: "dhaka-heart-clinic",
      city: "Dhaka",
      division: "dhaka",
      district: "dhaka",
      verificationStatus: "verified",
    });
    context.clinicRepository.addClinic({
      name: "Khulna Skin Clinic",
      slug: "khulna-skin-clinic",
      city: "Khulna",
      division: "khulna",
      district: "khulna",
      verificationStatus: "pending",
    });
    context.clinicRepository.addClinic({
      name: "Dhaka Neuro Clinic",
      slug: "dhaka-neuro-clinic",
      city: "Dhaka",
      division: "dhaka",
      district: "gazipur",
      verificationStatus: "pending",
    });

    const all = dataOf<{
      items: AdminClinicDto[];
      pagination: { totalItems: number; totalPages: number };
    }>(
      await request(context.baseUrl, "GET", `${CLINICS_PATH}?page=1&limit=2`, {
        token: admin.token,
      }),
    );
    expect(all.items).toHaveLength(2);
    expect(all.pagination.totalItems).toBe(3);
    expect(all.pagination.totalPages).toBe(2);

    const byDivision = dataOf<{ items: AdminClinicDto[] }>(
      await request(context.baseUrl, "GET", `${CLINICS_PATH}?division=dhaka`, {
        token: admin.token,
      }),
    );
    expect(byDivision.items.map((item) => item.slug).sort()).toEqual([
      "dhaka-heart-clinic",
      "dhaka-neuro-clinic",
    ]);

    const byDistrict = dataOf<{ items: AdminClinicDto[] }>(
      await request(
        context.baseUrl,
        "GET",
        `${CLINICS_PATH}?division=dhaka&district=gazipur`,
        { token: admin.token },
      ),
    );
    expect(byDistrict.items.map((item) => item.slug)).toEqual([
      "dhaka-neuro-clinic",
    ]);

    const byStatus = dataOf<{ items: AdminClinicDto[] }>(
      await request(
        context.baseUrl,
        "GET",
        `${CLINICS_PATH}?verificationStatus=verified`,
        { token: admin.token },
      ),
    );
    expect(byStatus.items.map((item) => item.slug)).toEqual([
      "dhaka-heart-clinic",
    ]);

    const bySearch = dataOf<{ items: AdminClinicDto[] }>(
      await request(context.baseUrl, "GET", `${CLINICS_PATH}?q=skin`, {
        token: admin.token,
      }),
    );
    expect(bySearch.items.map((item) => item.slug)).toEqual([
      "khulna-skin-clinic",
    ]);

    const byCity = dataOf<{ items: AdminClinicDto[] }>(
      await request(context.baseUrl, "GET", `${CLINICS_PATH}?city=khul`, {
        token: admin.token,
      }),
    );
    expect(byCity.items.map((item) => item.slug)).toEqual([
      "khulna-skin-clinic",
    ]);

    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${CLINICS_PATH}?division=dhaka&district=khulna`,
        { token: admin.token },
      ),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("verifies and unverifies clinics as an audited admin-only transition", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const clinicId = context.clinicRepository.addClinic({
      name: "Verify Me Clinic",
      slug: "verify-me-clinic",
    });

    const verified = await request(
      context.baseUrl,
      "POST",
      `${CLINICS_PATH}/${clinicId}/verify`,
      { token: admin.token, body: { reason: "Reviewed license" } },
    );
    const verifiedClinic = dataOf<{ clinic: AdminClinicDto }>(verified).clinic;
    expect(verifiedClinic.verificationStatus).toBe("verified");
    expect(verifiedClinic.verifiedAt).toBeDefined();
    expect(verifiedClinic.verifiedBy).toBe(admin.id);

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${CLINICS_PATH}/${clinicId}/verify`,
        { token: admin.token },
      ),
      409,
      "CLINIC_VERIFICATION_INVALID_TRANSITION",
    );

    const unverified = await request(
      context.baseUrl,
      "POST",
      `${CLINICS_PATH}/${clinicId}/unverify`,
      { token: admin.token, body: { reason: "License expired" } },
    );
    const unverifiedClinic =
      dataOf<{ clinic: AdminClinicDto }>(unverified).clinic;
    expect(unverifiedClinic.verificationStatus).toBe("pending");
    expect(unverifiedClinic.verifiedAt).toBeUndefined();
    expect(unverifiedClinic.verifiedBy).toBeUndefined();

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${CLINICS_PATH}/${clinicId}/unverify`,
        { token: admin.token },
      ),
      409,
      "CLINIC_VERIFICATION_INVALID_TRANSITION",
    );

    const actions = context.clinicRepository.audits.map((audit) => audit.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "clinic.verification.approved",
        "clinic.verification.revoked",
      ]),
    );
  });

  it("rejects unauthenticated, patient, and operator callers", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");
    const clinicId = context.clinicRepository.addClinic({
      name: "Protected Clinic",
      slug: "protected-clinic",
    });

    expectError(
      await request(context.baseUrl, "GET", CLINICS_PATH),
      401,
      "AUTH_REQUIRED",
    );

    for (const token of [patient.token, operator.token]) {
      expectError(
        await request(context.baseUrl, "GET", CLINICS_PATH, { token }),
        403,
        "AUTH_FORBIDDEN",
      );
      expectError(
        await request(context.baseUrl, "POST", CLINICS_PATH, {
          token,
          body: clinicPayload(),
        }),
        403,
        "AUTH_FORBIDDEN",
      );
      expectError(
        await request(
          context.baseUrl,
          "POST",
          `${CLINICS_PATH}/${clinicId}/verify`,
          { token },
        ),
        403,
        "AUTH_FORBIDDEN",
      );
    }

    expect(
      context.clinicRepository.clinics.find((item) => item.id === clinicId)
        ?.verificationStatus,
    ).toBe("pending");
  });

  it("keeps legacy clinics without structured location readable", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const legacyId = context.clinicRepository.addClinic({
      name: "Legacy Clinic",
      slug: "legacy-clinic",
      city: "Dhaka",
    });

    const detail = await request(
      context.baseUrl,
      "GET",
      `${CLINICS_PATH}/${legacyId}`,
      { token: admin.token },
    );
    const { clinic } = dataOf<{ clinic: AdminClinicDto }>(detail);
    expect(clinic.division).toBeUndefined();
    expect(clinic.district).toBeUndefined();

    const list = dataOf<{ items: AdminClinicDto[] }>(
      await request(context.baseUrl, "GET", CLINICS_PATH, {
        token: admin.token,
      }),
    );
    expect(list.items.map((item) => item.id)).toContain(legacyId);
  });

  it("validates clinic identifiers", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");

    expectError(
      await request(context.baseUrl, "GET", `${CLINICS_PATH}/not-an-id`, {
        token: admin.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${CLINICS_PATH}/${new Types.ObjectId().toHexString()}`,
        { token: admin.token },
      ),
      404,
      "CLINIC_NOT_FOUND",
    );
  });
});
