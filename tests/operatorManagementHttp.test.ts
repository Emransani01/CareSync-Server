import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";
import {
  InMemoryOperatorRepository,
} from "./helpers/inMemoryOperatorRepository.js";
import { InMemoryVerificationDocumentRepository } from "./helpers/inMemoryVerificationDocumentRepository.js";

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
  verificationDocumentRepository: InMemoryVerificationDocumentRepository;
  discoveryRepository: InMemoryDiscoveryRepository;
  authService: AuthService;
}

async function startTestApp(): Promise<TestContext> {
  const authRepository = new InMemoryAuthRepository(() => NOW);
  const operatorRepository = new InMemoryOperatorRepository(
    authRepository,
    () => NOW,
  );
  const verificationDocumentRepository =
    new InMemoryVerificationDocumentRepository();
  const discoveryRepository = new InMemoryDiscoveryRepository();
  const authService = new AuthService({
    repository: authRepository,
    config,
    now: () => NOW,
    operatorDirectoryNameInvalidator: operatorRepository,
  });

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    discoveryRepository,
    operatorRepository,
    verificationDocumentRepository,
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
    verificationDocumentRepository,
    discoveryRepository,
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
  profileId: string;
}

async function seedOperator(
  context: TestContext,
  input: {
    verificationStatus?: "pending" | "verified" | "rejected";
    clinicIds?: string[];
    licenseNumber?: string;
  } = {},
): Promise<SeededOperator> {
  const departmentId = context.operatorRepository.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
    icon: "heart",
  });
  const user = await seedUser(context, "operator");
  const profile = context.operatorRepository.addProfile({
    userId: user.id,
    departmentId,
    clinicIds: input.clinicIds ?? [],
    verificationStatus: input.verificationStatus ?? "pending",
    licenseNumber: input.licenseNumber ?? "SENTINEL-LICENSE-VALUE",
  });
  return {
    ...user,
    departmentId,
    profileId: profile.id,
  };
}

function seedVerificationDocument(
  context: TestContext,
  operatorId: string,
  documentType:
    | "medical_license"
    | "degree_certificate"
    | "other" = "medical_license",
  deletedAt?: Date,
): string {
  const id = new Types.ObjectId().toHexString();
  context.verificationDocumentRepository.records.push({
    id,
    operatorId,
    uploadedBy: operatorId,
    documentType,
    title: `Synthetic ${documentType}`,
    storageProvider: "mock-private-storage",
    storageKey: `mock-private/${id}`,
    mimeType: "application/pdf",
    sizeBytes: 42,
    ...(deletedAt ? { deletedAt } : {}),
    createdAt: NOW,
    updatedAt: NOW,
  });
  return id;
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
  const body = result.body as {
    error: { message: string };
  };
  expect(typeof body.error.message).toBe("string");
  expect(body.error.message.length).toBeGreaterThan(0);
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

interface ProfileBody {
  profile: {
    userId: string;
    name: string;
    email: string;
    phone?: string;
    avatarUrl?: string;
    bio?: string;
    qualifications: string[];
    professionalTitle?: string;
    experienceYears?: number;
    department: { id: string; name: string; slug: string } | null;
    specialties: Array<{ id: string; name: string; slug: string }>;
    clinics: Array<{ id: string; publiclyVisible: boolean }>;
    verificationStatus: string;
    verificationSubmittedAt?: string;
    verificationRejectionReason?: string;
    accountStatus: string;
    licenseNumber?: string;
    verifiedBy?: string;
    verifiedAt?: string;
    verificationDocumentIds?: string[];
    profileProvenance?: Array<{ id: string }>;
  };
}

const PROFILE_PATH = "/api/v1/operators/me";
const ADMIN_PATH = "/api/v1/admin/operators";

describe("Phase 5 authentication and role boundaries", () => {
  it("returns 401 for unauthenticated management requests", async () => {
    const { baseUrl } = await startTestApp();
    for (const [method, path] of [
      ["GET", PROFILE_PATH],
      ["PATCH", PROFILE_PATH],
      ["GET", `${PROFILE_PATH}/public-profile`],
      ["PUT", `${PROFILE_PATH}/clinics/${new Types.ObjectId().toHexString()}`],
      ["GET", ADMIN_PATH],
      ["GET", "/api/admin/operators"],
    ] as const) {
      const result = await request(baseUrl, method, path, {
        ...(method === "PATCH" ? { body: { bio: "x" } } : {}),
      });
      expectError(result, 401, "AUTH_REQUIRED");
    }
  });

  it("blocks patients and admins from operator self-service and blocks operators from admin management", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "verified",
    });

    expectError(
      await request(context.baseUrl, "GET", PROFILE_PATH, {
        token: patient.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", PROFILE_PATH, {
        token: admin.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );

    for (const [method, path, body] of [
      ["GET", ADMIN_PATH, undefined],
      ["GET", "/api/admin/operators", undefined],
      ["GET", `${ADMIN_PATH}/${operator.id}`, undefined],
      [
        "PATCH",
        `${ADMIN_PATH}/${operator.id}/provenance/${new Types.ObjectId().toHexString()}`,
        { decision: "accepted" },
      ],
      [
        "PATCH",
        `${ADMIN_PATH}/${operator.id}/directory-review`,
        { decision: "rejected", reason: "Synthetic reason" },
      ],
      [
        "PATCH",
        `${ADMIN_PATH}/${operator.id}/verification`,
        { decision: "verified" },
      ],
      ["POST", `${ADMIN_PATH}/${operator.id}/suspend`, {}],
      ["POST", `${ADMIN_PATH}/${operator.id}/reactivate`, {}],
      ["GET", `${ADMIN_PATH}/${operator.id}/audit-history`, undefined],
    ] as const) {
      const result = await request(context.baseUrl, method, path, {
        token: operator.token,
        ...(body !== undefined ? { body } : {}),
      });
      expectError(result, 403, "AUTH_FORBIDDEN");
    }

    const aliasAdmin = await request(
      context.baseUrl,
      "GET",
      "/api/admin/operators",
      { token: admin.token },
    );
    expect(aliasAdmin.status).toBe(200);
  });

  it("does not let operators approve, reject, suspend, or reactivate themselves", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);

    expectError(
      await request(context.baseUrl, "PATCH", PROFILE_PATH, {
        token: operator.token,
        body: { verificationStatus: "verified" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "PATCH", PROFILE_PATH, {
        token: operator.token,
        body: { status: "suspended" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `${ADMIN_PATH}/${operator.id}/verification`,
        { token: operator.token, body: { decision: "verified" } },
      ),
      403,
      "AUTH_FORBIDDEN",
    );
    expect(
      context.operatorRepository.profileFor(operator.id)?.verificationStatus,
    ).toBe("pending");
    expect(
      context.authRepository.userById(operator.id)?.status,
    ).toBe("active");
  });
});

describe("Phase 5 operator profile management", () => {
  it("returns an allowlisted own profile without private verification or auth data", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context, {
      verificationStatus: "pending",
    });

    const result = await request(context.baseUrl, "GET", PROFILE_PATH, {
      token: operator.token,
    });
    expect(result.status).toBe(200);
    const { profile } = dataOf<ProfileBody>(result);
    expect(Object.keys(profile).sort()).toEqual(
      [
        "accountStatus",
        "bmdcRegistration",
        "clinics",
        "createdAt",
        "department",
        "directoryRecordType",
        "directoryReviewHistory",
        "directoryReviewStatus",
        "email",
        "name",
        "profileProvenance",
        "qualifications",
        "specialties",
        "updatedAt",
        "userId",
        "verificationStatus",
      ].sort(),
    );
    for (const forbidden of [
      "licenseNumber",
      "verificationDocumentIds",
      "verifiedBy",
      "verifiedAt",
      "passwordHash",
      "googleId",
      "emailVerified",
      "verificationSubmittedAt",
    ]) {
      expect(profile).not.toHaveProperty(forbidden);
    }
    expect(result.text).not.toContain("SENTINEL-LICENSE-VALUE");
    expect(profile.userId).toBe(operator.id);
    expect(profile.verificationStatus).toBe("pending");
    expect(profile.accountStatus).toBe("active");
  });

  it("updates only permitted fields and preserves admin-controlled data", async () => {
    const context = await startTestApp();
    const clinicId = context.operatorRepository.addClinic({
      name: "Alpha Clinic",
      slug: "alpha-clinic",
      city: "Dhaka",
      address: "1 Alpha Road",
      verificationStatus: "verified",
    });
    const operator = await seedOperator(context, { clinicIds: [clinicId] });
    const newDepartment = context.operatorRepository.addDepartment({
      name: "Dermatology",
      slug: "dermatology",
    });
    const before = context.operatorRepository.profileFor(operator.id);

    const result = await request(context.baseUrl, "PATCH", PROFILE_PATH, {
      token: operator.token,
      body: {
        bio: "  Updated synthetic bio  ",
        qualifications: ["MBBS", "DDV"],
        experienceYears: 9,
        departmentId: newDepartment,
      },
    });
    expect(result.status).toBe(200);
    const { profile } = dataOf<ProfileBody>(result);
    expect(profile.bio).toBe("Updated synthetic bio");
    expect(profile.qualifications).toEqual(["MBBS", "DDV"]);
    expect(profile.experienceYears).toBe(9);
    expect(profile.department?.id).toBe(newDepartment);

    const stored = context.operatorRepository.profileFor(operator.id);
    expect(stored?.licenseNumber).toBe(before?.licenseNumber);
    expect(stored?.verificationStatus).toBe("pending");
    expect(stored?.clinicIds).toEqual([clinicId]);
  });

  it("rejects mass assignment attempts and leaves the profile unchanged", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context, {
      verificationStatus: "pending",
    });
    const before = context.operatorRepository.profileFor(operator.id);

    for (const body of [
      { verificationStatus: "verified" },
      { role: "admin" },
      { status: "suspended" },
      { licenseNumber: "INJECTED-LICENSE" },
      { clinicIds: [new Types.ObjectId().toHexString()] },
      { verifiedBy: new Types.ObjectId().toHexString() },
      { verificationDocumentIds: [new Types.ObjectId().toHexString()] },
    ]) {
      const result = await request(context.baseUrl, "PATCH", PROFILE_PATH, {
        token: operator.token,
        body,
      });
      expectError(result, 400, "VALIDATION_ERROR");
    }

    const after = context.operatorRepository.profileFor(operator.id);
    expect(after).toEqual(before);
    expect(context.authRepository.userById(operator.id)?.role).toBe("operator");
    expect(context.authRepository.userById(operator.id)?.status).toBe("active");
  });

  it("clears optional fields with explicit null and validates department references", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    await context.operatorRepository.updateProfileByUserId(operator.id, {
      set: { bio: "Temporary bio", experienceYears: 4 },
      unset: [],
    });

    const cleared = await request(context.baseUrl, "PATCH", PROFILE_PATH, {
      token: operator.token,
      body: { bio: null, experienceYears: null },
    });
    expect(cleared.status).toBe(200);
    const { profile } = dataOf<ProfileBody>(cleared);
    expect(profile).not.toHaveProperty("bio");
    expect(profile).not.toHaveProperty("experienceYears");

    const missingDepartment = await request(
      context.baseUrl,
      "PATCH",
      PROFILE_PATH,
      {
        token: operator.token,
        body: { departmentId: new Types.ObjectId().toHexString() },
      },
    );
    expectError(missingDepartment, 400, "VALIDATION_ERROR");
  });

  it("supports distinct active additional specialties and validates Department references", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const additionalDepartmentId = context.operatorRepository.addDepartment({
      name: "Neurology",
      slug: "neurology",
      icon: "brain",
    });

    const updated = await request(context.baseUrl, "PATCH", PROFILE_PATH, {
      token: operator.token,
      body: {
        professionalTitle: "Consultant",
        specialtyDepartmentIds: [additionalDepartmentId],
      },
    });
    expect(updated.status).toBe(200);
    expect(dataOf<ProfileBody>(updated).profile).toMatchObject({
      professionalTitle: "Consultant",
      specialties: expect.arrayContaining([
        expect.objectContaining({ id: operator.departmentId }),
        expect.objectContaining({ id: additionalDepartmentId }),
      ]),
    });

    for (const specialtyDepartmentIds of [
      [operator.departmentId],
      [new Types.ObjectId().toHexString()],
      [additionalDepartmentId, additionalDepartmentId],
    ]) {
      expectError(
        await request(context.baseUrl, "PATCH", PROFILE_PATH, {
          token: operator.token,
          body: { specialtyDepartmentIds },
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
    expect(
      context.operatorRepository.profileFor(operator.id)?.specialtyDepartmentIds,
    ).toEqual([additionalDepartmentId]);
  });

  it("scopes self-service updates to the authenticated operator", async () => {
    const context = await startTestApp();
    const first = await seedOperator(context);
    const second = await seedOperator(context);
    const secondBefore = context.operatorRepository.profileFor(second.id);

    const result = await request(context.baseUrl, "PATCH", PROFILE_PATH, {
      token: first.token,
      body: { bio: "Only mine" },
    });
    expect(result.status).toBe(200);

    expect(context.operatorRepository.profileFor(first.id)?.bio).toBe(
      "Only mine",
    );
    expect(context.operatorRepository.profileFor(second.id)).toEqual(
      secondBefore,
    );
  });

  it("updates personal account fields, clears them with null, and never exposes them publicly", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "verified",
    });

    const updated = await request(context.baseUrl, "PATCH", PROFILE_PATH, {
      token: operator.token,
      body: {
        name: "  Dr. Updated Name  ",
        phone: " +880 1700-000000 ",
        avatarUrl: "https://images.example.test/operator.png",
      },
    });
    expect(updated.status).toBe(200);
    const { profile } = dataOf<ProfileBody>(updated);
    expect(profile).toMatchObject({
      name: "Dr. Updated Name",
      phone: "+880 1700-000000",
      avatarUrl: "https://images.example.test/operator.png",
    });

    expect(context.authRepository.userById(operator.id)).toMatchObject({
      name: "Dr. Updated Name",
      phone: "+880 1700-000000",
      avatarUrl: "https://images.example.test/operator.png",
      role: "operator",
      status: "active",
    });

    const publicProfile = await request(
      context.baseUrl,
      "GET",
      `${PROFILE_PATH}/public-profile`,
      { token: operator.token },
    );
    expect(publicProfile.status).toBe(200);
    const publicBody = dataOf<{
      profile: Record<string, unknown>;
    }>(publicProfile);
    expect(publicBody.profile).not.toHaveProperty("phone");
    expect(publicBody.profile).not.toHaveProperty("email");
    expect(publicProfile.text).not.toContain("+880 1700-000000");

    const cleared = await request(context.baseUrl, "PATCH", PROFILE_PATH, {
      token: operator.token,
      body: { phone: null, avatarUrl: null },
    });
    expect(cleared.status).toBe(200);
    const clearedBody = dataOf<ProfileBody>(cleared);
    expect(clearedBody.profile).not.toHaveProperty("phone");
    expect(clearedBody.profile).not.toHaveProperty("avatarUrl");
    expect(context.authRepository.userById(operator.id)?.phone).toBeUndefined();

    // Admin detail remains available to admins only.
    const adminDetail = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_PATH}/${operator.id}`,
      { token: admin.token },
    );
    expect(adminDetail.status).toBe(200);
  });
});

describe("Phase 5 multi-clinic associations", () => {
  it("associates existing clinics, keeps deterministic order, and marks public visibility", async () => {
    const context = await startTestApp();
    const verifiedClinic = context.operatorRepository.addClinic({
      name: "Verified Clinic",
      slug: "verified-clinic",
      city: "Dhaka",
      address: "1 Verified Road",
      verificationStatus: "verified",
    });
    const pendingClinic = context.operatorRepository.addClinic({
      name: "Pending Clinic",
      slug: "pending-clinic",
      city: "Chattogram",
      address: "2 Pending Road",
      verificationStatus: "pending",
    });
    const operator = await seedOperator(context);

    for (const clinicId of [verifiedClinic, pendingClinic]) {
      const result = await request(
        context.baseUrl,
        "PUT",
        `${PROFILE_PATH}/clinics/${clinicId}`,
        { token: operator.token },
      );
      expect(result.status).toBe(200);
    }

    const listed = await request(context.baseUrl, "GET", PROFILE_PATH, {
      token: operator.token,
    });
    const { profile } = dataOf<ProfileBody>(listed);
    expect(profile.clinics).toEqual([
      { id: verifiedClinic, publiclyVisible: true, name: expect.any(String), slug: expect.any(String), city: expect.any(String), address: expect.any(String) },
      { id: pendingClinic, publiclyVisible: false, name: expect.any(String), slug: expect.any(String), city: expect.any(String), address: expect.any(String) },
    ]);

    // Association must never change clinic verification status.
    expect(
      context.operatorRepository.clinics.find(
        (clinic) => clinic.id === pendingClinic,
      )?.verificationStatus,
    ).toBe("pending");
  });

  it("rejects duplicates and missing clinics and supports removal", async () => {
    const context = await startTestApp();
    const clinicId = context.operatorRepository.addClinic({
      name: "Alpha Clinic",
      slug: "alpha-clinic",
      city: "Dhaka",
      address: "1 Alpha Road",
      verificationStatus: "verified",
    });
    const operator = await seedOperator(context);

    expect(
      (
        await request(
          context.baseUrl,
          "PUT",
          `${PROFILE_PATH}/clinics/${clinicId}`,
          { token: operator.token },
        )
      ).status,
    ).toBe(200);

    expectError(
      await request(
        context.baseUrl,
        "PUT",
        `${PROFILE_PATH}/clinics/${clinicId}`,
        { token: operator.token },
      ),
      409,
      "OPERATOR_CLINIC_ALREADY_ASSOCIATED",
    );

    const missingClinic = new Types.ObjectId().toHexString();
    expectError(
      await request(
        context.baseUrl,
        "PUT",
        `${PROFILE_PATH}/clinics/${missingClinic}`,
        { token: operator.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    expectError(
      await request(
        context.baseUrl,
        "DELETE",
        `${PROFILE_PATH}/clinics/${missingClinic}`,
        { token: operator.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const removed = await request(
      context.baseUrl,
      "DELETE",
      `${PROFILE_PATH}/clinics/${clinicId}`,
      { token: operator.token },
    );
    expect(removed.status).toBe(200);
    expect(context.operatorRepository.profileFor(operator.id)?.clinicIds).toEqual(
      [],
    );

    expectError(
      await request(
        context.baseUrl,
        "DELETE",
        `${PROFILE_PATH}/clinics/${clinicId}`,
        { token: operator.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("does not let one operator change another operator's associations", async () => {
    const context = await startTestApp();
    const clinicId = context.operatorRepository.addClinic({
      name: "Alpha Clinic",
      slug: "alpha-clinic",
      city: "Dhaka",
      address: "1 Alpha Road",
      verificationStatus: "verified",
    });
    const first = await seedOperator(context);
    const second = await seedOperator(context, { clinicIds: [clinicId] });

    await request(
      context.baseUrl,
      "PUT",
      `${PROFILE_PATH}/clinics/${clinicId}`,
      { token: first.token },
    );
    await request(
      context.baseUrl,
      "DELETE",
      `${PROFILE_PATH}/clinics/${clinicId}`,
      { token: first.token },
    );

    expect(context.operatorRepository.profileFor(first.id)?.clinicIds).toEqual(
      [],
    );
    expect(
      context.operatorRepository.profileFor(second.id)?.clinicIds,
    ).toEqual([clinicId]);
  });

  it("enforces the 50-clinic maximum and keeps duplicate behavior at the limit", async () => {
    const context = await startTestApp();
    const clinicIds = Array.from({ length: 51 }, (_, index) =>
      context.operatorRepository.addClinic({
        name: `Clinic ${index + 1}`,
        slug: `clinic-${index + 1}`,
        city: "Dhaka",
        address: `${index + 1} Synthetic Road`,
        verificationStatus: index % 2 === 0 ? "verified" : "pending",
      }),
    );
    const operator = await seedOperator(context, {
      clinicIds: clinicIds.slice(0, 48),
    });

    // 49th association: below the limit.
    expect(
      (
        await request(
          context.baseUrl,
          "PUT",
          `${PROFILE_PATH}/clinics/${clinicIds[48]}`,
          { token: operator.token },
        )
      ).status,
    ).toBe(200);

    // 50th association: exactly at the limit.
    expect(
      (
        await request(
          context.baseUrl,
          "PUT",
          `${PROFILE_PATH}/clinics/${clinicIds[49]}`,
          { token: operator.token },
        )
      ).status,
    ).toBe(200);
    expect(
      context.operatorRepository.profileFor(operator.id)?.clinicIds,
    ).toHaveLength(50);

    // An existing association at the limit still reports the duplicate error.
    expectError(
      await request(
        context.baseUrl,
        "PUT",
        `${PROFILE_PATH}/clinics/${clinicIds[0]}`,
        { token: operator.token },
      ),
      409,
      "OPERATOR_CLINIC_ALREADY_ASSOCIATED",
    );

    // Attempted 51st association is rejected without changing the profile.
    expectError(
      await request(
        context.baseUrl,
        "PUT",
        `${PROFILE_PATH}/clinics/${clinicIds[50]}`,
        { token: operator.token },
      ),
      409,
      "OPERATOR_CLINIC_ASSOCIATION_LIMIT_REACHED",
    );
    expect(
      context.operatorRepository.profileFor(operator.id)?.clinicIds,
    ).toHaveLength(50);
    expect(
      context.operatorRepository.profileFor(operator.id)?.clinicIds,
    ).not.toContain(clinicIds[50]);

    // Removing one association frees a slot for a new association.
    expect(
      (
        await request(
          context.baseUrl,
          "DELETE",
          `${PROFILE_PATH}/clinics/${clinicIds[0]}`,
          { token: operator.token },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await request(
          context.baseUrl,
          "PUT",
          `${PROFILE_PATH}/clinics/${clinicIds[50]}`,
          { token: operator.token },
        )
      ).status,
    ).toBe(200);
  });
});

describe("Phase 5 admin verification workflow", () => {
  it("allows admins to verify, rejects invalid transitions, and records audits", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "pending",
    });
    const licenseId = seedVerificationDocument(context, operator.id);

    const approved = await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [licenseId],
        },
      },
    );
    expect(approved.status).toBe(200);
    const stored = context.operatorRepository.profileFor(operator.id);
    expect(stored?.verificationStatus).toBe("verified");
    expect(stored?.verifiedBy).toBe(admin.id);
    expect(stored?.verifiedAt).toBeInstanceOf(Date);
    expect(context.operatorRepository.audits).toHaveLength(1);
    expect(context.operatorRepository.audits[0]).toMatchObject({
      actorType: "user",
      actorId: admin.id,
      actorRole: "admin",
      action: "operator.verification.approved",
      entityType: "OperatorProfile",
      entityId: operator.profileId,
    });
    expect(
      JSON.stringify(context.operatorRepository.audits),
    ).not.toMatch(/password|token|SENTINEL-LICENSE/i);

    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `${ADMIN_PATH}/${operator.id}/verification`,
        { token: admin.token, body: { decision: "verified" } },
      ),
      409,
      "OPERATOR_VERIFICATION_INVALID_TRANSITION",
    );

    const rejected = await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: { decision: "rejected", reason: "License unreadable" },
      },
    );
    expect(rejected.status).toBe(200);
    const afterReject = context.operatorRepository.profileFor(operator.id);
    expect(afterReject?.verificationStatus).toBe("rejected");
    expect(afterReject?.verifiedAt).toBeUndefined();
    expect(afterReject?.verifiedBy).toBeUndefined();
    expect(context.operatorRepository.audits).toHaveLength(2);

    const reverified = await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [licenseId],
        },
      },
    );
    expect(reverified.status).toBe(200);
  });

  it("requires a reason to reject and validates decision input", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context);

    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `${ADMIN_PATH}/${operator.id}/verification`,
        { token: admin.token, body: { decision: "rejected" } },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `${ADMIN_PATH}/${operator.id}/verification`,
        { token: admin.token, body: {} },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `${ADMIN_PATH}/${operator.id}/verification`,
        {
          token: admin.token,
          body: { decision: "verified", verifiedBy: admin.id },
        },
      ),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("returns 404 for non-operator targets instead of disclosing their role", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const patient = await seedUser(context, "patient");

    for (const [method, path, body] of [
      ["GET", `${ADMIN_PATH}/${patient.id}`, undefined],
      [
        "PATCH",
        `${ADMIN_PATH}/${patient.id}/verification`,
        { decision: "verified" },
      ],
      ["POST", `${ADMIN_PATH}/${patient.id}/suspend`, {}],
      ["GET", `${ADMIN_PATH}/${patient.id}/audit-history`, undefined],
    ] as const) {
      const result = await request(context.baseUrl, method, path, {
        token: admin.token,
        ...(body !== undefined ? { body } : {}),
      });
      expectError(result, 404, "RESOURCE_NOT_FOUND");
    }
  });

  it("returns 404 when an admin targets their own account id", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");

    for (const [method, path, body] of [
      ["GET", `${ADMIN_PATH}/${admin.id}`, undefined],
      [
        "PATCH",
        `${ADMIN_PATH}/${admin.id}/verification`,
        { decision: "verified" },
      ],
      ["POST", `${ADMIN_PATH}/${admin.id}/suspend`, {}],
      ["POST", `${ADMIN_PATH}/${admin.id}/reactivate`, {}],
      ["GET", `${ADMIN_PATH}/${admin.id}/audit-history`, undefined],
    ] as const) {
      const result = await request(context.baseUrl, method, path, {
        token: admin.token,
        ...(body !== undefined ? { body } : {}),
      });
      expectError(result, 404, "RESOURCE_NOT_FOUND");
    }
    expect(
      context.authRepository.userById(admin.id)?.status,
    ).toBe("active");
    expect(context.operatorRepository.audits).toHaveLength(0);
  });

  it("validates verification document references and links owned documents", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "pending",
    });
    const otherOperator = await seedOperator(context, {
      verificationStatus: "pending",
    });

    const record = (
      operatorId: string,
    ): (typeof context.verificationDocumentRepository.records)[number] => ({
      id: new Types.ObjectId().toHexString(),
      operatorId,
      uploadedBy: operatorId,
      documentType: "medical_license",
      title: "Synthetic medical license",
      storageProvider: "mock-private-storage",
      storageKey: `mock-private/${new Types.ObjectId().toHexString()}`,
      mimeType: "application/pdf",
      sizeBytes: 42,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const foreignDocument = record(otherOperator.id);
    const ownDocument = record(operator.id);
    const ownDegree: typeof ownDocument = {
      ...record(operator.id),
      documentType: "degree_certificate",
      title: "Synthetic degree certificate",
    };
    context.verificationDocumentRepository.records.push(
      foreignDocument,
      ownDocument,
      ownDegree,
    );

    for (const verificationDocumentIds of [
      [new Types.ObjectId().toHexString()],
      [foreignDocument.id],
      [ownDegree.id],
    ]) {
      expectError(
        await request(
          context.baseUrl,
          "PATCH",
          `${ADMIN_PATH}/${operator.id}/verification`,
          {
            token: admin.token,
            body: { decision: "verified", verificationDocumentIds },
          },
        ),
        400,
        "VALIDATION_ERROR",
      );
    }

    const stored = context.operatorRepository.profileFor(operator.id);
    expect(stored?.verificationStatus).toBe("pending");
    expect(stored?.verifiedAt).toBeUndefined();
    expect(stored?.verifiedBy).toBeUndefined();
    expect(context.operatorRepository.audits).toHaveLength(0);

    const approved = await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [ownDocument.id],
        },
      },
    );
    expect(approved.status).toBe(200);
    expect(
      context.operatorRepository.profileFor(operator.id)?.verificationStatus,
    ).toBe("verified");
    expect(approved.text).not.toContain(ownDocument.id);
    expect(approved.text).not.toContain(ownDocument.storageKey);
  });

  it("keeps pending and rejected operators out of verified-only actions", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "pending",
    });
    const licenseId = seedVerificationDocument(context, operator.id);

    expectError(
      await request(context.baseUrl, "GET", `${PROFILE_PATH}/public-profile`, {
        token: operator.token,
      }),
      403,
      "OPERATOR_NOT_VERIFIED",
    );

    await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [licenseId],
        },
      },
    );
    const verified = await request(
      context.baseUrl,
      "GET",
      `${PROFILE_PATH}/public-profile`,
      { token: operator.token },
    );
    expect(verified.status).toBe(200);

    await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: { decision: "rejected", reason: "Revoked" },
      },
    );
    expectError(
      await request(context.baseUrl, "GET", `${PROFILE_PATH}/public-profile`, {
        token: operator.token,
      }),
      403,
      "OPERATOR_NOT_VERIFIED",
    );
  });

  it("exposes public profile summaries for verified clinics only", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const verifiedClinic = context.operatorRepository.addClinic({
      name: "Verified Clinic",
      slug: "verified-clinic",
      city: "Dhaka",
      address: "1 Verified Road",
      verificationStatus: "verified",
    });
    const pendingClinic = context.operatorRepository.addClinic({
      name: "Pending Clinic",
      slug: "pending-clinic",
      city: "Dhaka",
      address: "2 Pending Road",
      verificationStatus: "pending",
    });
    const operator = await seedOperator(context, {
      verificationStatus: "verified",
      clinicIds: [verifiedClinic, pendingClinic],
    });

    const result = await request(
      context.baseUrl,
      "GET",
      `${PROFILE_PATH}/public-profile`,
      { token: operator.token },
    );
    expect(result.status).toBe(200);
    const body = dataOf<{
      profile: { clinics: Array<{ id: string }> };
    }>(result);
    expect(body.profile.clinics.map((clinic) => clinic.id)).toEqual([
      verifiedClinic,
    ]);
    expect(result.text).not.toContain(pendingClinic);
    expect(result.text).not.toContain("SENTINEL-LICENSE-VALUE");

    // Admin detail is the management view and is not reachable by operators.
    expectError(
      await request(context.baseUrl, "GET", `${ADMIN_PATH}/${operator.id}`, {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    const adminDetail = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_PATH}/${operator.id}`,
      { token: admin.token },
    );
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.text).toContain("SENTINEL-LICENSE-VALUE");
  });
});

describe("Phase 5 suspension and reactivation", () => {
  it("suspends and reactivates operators with audit records and blocks suspended access", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "verified",
    });

    const suspended = await request(
      context.baseUrl,
      "POST",
      `${ADMIN_PATH}/${operator.id}/suspend`,
      { token: admin.token, body: { reason: "Policy review" } },
    );
    expect(suspended.status).toBe(200);
    expect(context.authRepository.userById(operator.id)?.status).toBe(
      "suspended",
    );
    const operatorSessions = context.authRepository
      .allSessions()
      .filter((session) => session.userId === operator.id);
    expect(operatorSessions.length).toBeGreaterThan(0);
    expect(
      operatorSessions.every((session) => session.revokedAt instanceof Date),
    ).toBe(true);
    expect(context.operatorRepository.audits.at(-1)).toMatchObject({
      action: "operator.account.suspended",
      actorId: admin.id,
      entityType: "User",
      entityId: operator.id,
      redactedSummary: "Operator account suspended; reason: Policy review",
    });

    expectError(
      await request(context.baseUrl, "GET", PROFILE_PATH, {
        token: operator.token,
      }),
      403,
      "AUTH_ACCOUNT_SUSPENDED",
    );

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${ADMIN_PATH}/${operator.id}/suspend`,
        { token: admin.token, body: {} },
      ),
      409,
      "OPERATOR_ACCOUNT_INVALID_TRANSITION",
    );

    const reactivated = await request(
      context.baseUrl,
      "POST",
      `${ADMIN_PATH}/${operator.id}/reactivate`,
      { token: admin.token, body: {} },
    );
    expect(reactivated.status).toBe(200);
    expect(context.authRepository.userById(operator.id)?.status).toBe("active");
    expect(
      (await request(context.baseUrl, "GET", PROFILE_PATH, {
        token: operator.token,
      })).status,
    ).toBe(200);

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${ADMIN_PATH}/${operator.id}/reactivate`,
        { token: admin.token, body: {} },
      ),
      409,
      "OPERATOR_ACCOUNT_INVALID_TRANSITION",
    );
  });

  it("still requires verification after reactivation", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "rejected",
    });

    await request(
      context.baseUrl,
      "POST",
      `${ADMIN_PATH}/${operator.id}/suspend`,
      { token: admin.token, body: {} },
    );
    await request(
      context.baseUrl,
      "POST",
      `${ADMIN_PATH}/${operator.id}/reactivate`,
      { token: admin.token, body: {} },
    );

    expectError(
      await request(context.baseUrl, "GET", `${PROFILE_PATH}/public-profile`, {
        token: operator.token,
      }),
      403,
      "OPERATOR_NOT_VERIFIED",
    );
  });

  it("does not report success when the audit append fails", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context);

    context.operatorRepository.failNextAuditAppend = true;
    const result = await request(
      context.baseUrl,
      "POST",
      `${ADMIN_PATH}/${operator.id}/suspend`,
      { token: admin.token, body: {} },
    );
    expect(result.status).toBe(500);
    expect(context.authRepository.userById(operator.id)?.status).toBe("active");
    expect(context.operatorRepository.audits).toHaveLength(0);
  });

  it("lists operators with filters and pagination for admins", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const verified = await seedOperator(context, {
      verificationStatus: "verified",
    });
    const pending = await seedOperator(context, { verificationStatus: "pending" });
    const suspended = await seedOperator(context, {
      verificationStatus: "verified",
    });
    context.authRepository.setUserStatus(suspended.id, "suspended");

    const all = await request(context.baseUrl, "GET", ADMIN_PATH, {
      token: admin.token,
    });
    expect(all.status).toBe(200);
    const allBody = dataOf<{
      items: Array<{ userId: string }>;
      pagination: { totalItems: number; totalPages: number };
    }>(all);
    expect(allBody.pagination.totalItems).toBe(3);
    expect(allBody.items.map((item) => item.userId).sort()).toEqual(
      [verified.id, pending.id, suspended.id].sort(),
    );

    const filtered = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_PATH}?accountStatus=suspended`,
      { token: admin.token },
    );
    const filteredBody = dataOf<{ items: Array<{ userId: string }> }>(filtered);
    expect(filteredBody.items.map((item) => item.userId)).toEqual([
      suspended.id,
    ]);

    const paged = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_PATH}?page=2&limit=2`,
      { token: admin.token },
    );
    const pagedBody = dataOf<{
      items: unknown[];
      pagination: { page: number; totalPages: number; hasNextPage: boolean; hasPreviousPage: boolean };
    }>(paged);
    expect(pagedBody.items).toHaveLength(1);
    expect(pagedBody.pagination).toMatchObject({
      page: 2,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    expectError(
      await request(context.baseUrl, "GET", `${ADMIN_PATH}?limit=51`, {
        token: admin.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("counts only existing clinics and reports profile timestamps in the admin list", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const existingClinicId = context.operatorRepository.addClinic({
      name: "Existing Clinic",
      slug: "existing-clinic",
      city: "Dhaka",
      address: "1 Existing Road",
      verificationStatus: "verified",
    });
    const danglingClinicId = new Types.ObjectId().toHexString();
    const operator = await seedOperator(context, {
      verificationStatus: "verified",
      clinicIds: [existingClinicId, danglingClinicId],
    });
    const profileCreatedAt = new Date("2025-01-01T00:00:00.000Z");
    const profileUpdatedAt = new Date("2025-01-02T00:00:00.000Z");
    const stored = context.operatorRepository.profiles.find(
      (profile) => profile.userId === operator.id,
    );
    if (!stored) {
      throw new Error("Expected seeded operator profile.");
    }
    stored.createdAt = profileCreatedAt;
    stored.updatedAt = profileUpdatedAt;

    const result = await request(context.baseUrl, "GET", ADMIN_PATH, {
      token: admin.token,
    });
    expect(result.status).toBe(200);
    const body = dataOf<{
      items: Array<
        Record<string, unknown> & {
          userId: string;
          clinicCount: number;
          createdAt: string;
          updatedAt: string;
        }
      >;
    }>(result);
    const item = body.items.find((entry) => entry.userId === operator.id);
    expect(item?.clinicCount).toBe(1);
    expect(item?.createdAt).toBe(profileCreatedAt.toISOString());
    expect(item?.updatedAt).toBe(profileUpdatedAt.toISOString());
    expect(item).not.toHaveProperty("clinicIds");
    expect(item).not.toHaveProperty("verificationDocumentIds");
  });

  it("returns audit history to admins only, newest first, without secrets", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context);
    const licenseId = seedVerificationDocument(context, operator.id);

    await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [licenseId],
        },
      },
    );
    await request(
      context.baseUrl,
      "POST",
      `${ADMIN_PATH}/${operator.id}/suspend`,
      { token: admin.token, body: { reason: "Synthetic check" } },
    );

    const history = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_PATH}/${operator.id}/audit-history`,
      { token: admin.token },
    );
    expect(history.status).toBe(200);
    const body = dataOf<{
      history: Array<{ action: string; actorId?: string; summary: string }>;
    }>(history);
    expect(body.history.map((entry) => entry.action)).toEqual([
      "operator.account.suspended",
      "operator.verification.approved",
    ]);
    expect(body.history[0]?.actorId).toBe(admin.id);
    expect(history.text).not.toMatch(/password|token|SENTINEL-LICENSE/i);
  });
});

describe("Phase 5 doctor directory provenance and approval", () => {
  it("requires current accepted provenance and admin duplicate review, preserves history, and keeps BM&DC separate", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, { verificationStatus: "verified" });
    const accountName = context.authRepository.userById(operator.id)?.name;
    if (!accountName) {
      throw new Error("Expected seeded operator name.");
    }

    const nameSource = {
      field: "name",
      claimKey: accountName,
      sourceType: "hospital_website",
      sourceUrl: "https://hospital.example.test/doctors/synthetic",
      checkedAt: NOW.toISOString(),
      pageLocator: "Doctor profile heading",
    };
    const departmentSource = {
      field: "departmentId",
      claimKey: operator.departmentId,
      sourceType: "hospital_website",
      sourceUrl: "https://hospital.example.test/doctors/synthetic/specialty",
      checkedAt: NOW.toISOString(),
      pageLocator: "Specialty section",
    };

    expectError(
      await request(context.baseUrl, "POST", `${PROFILE_PATH}/provenance`, {
        token: operator.token,
        body: { ...nameSource, sourceUrl: "http://hospital.example.test/profile" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    const submittedName = await request(
      context.baseUrl,
      "POST",
      `${PROFILE_PATH}/provenance`,
      { token: operator.token, body: nameSource },
    );
    expect(submittedName.status).toBe(201);
    const nameSourceId = dataOf<ProfileBody>(submittedName).profile.profileProvenance?.[0]?.id;
    expect(nameSourceId).toBeTruthy();

    const submittedDepartment = await request(
      context.baseUrl,
      "POST",
      `${PROFILE_PATH}/provenance`,
      { token: operator.token, body: departmentSource },
    );
    expect(submittedDepartment.status).toBe(201);
    const departmentSourceId =
      dataOf<ProfileBody>(submittedDepartment).profile.profileProvenance?.[1]?.id;
    expect(departmentSourceId).toBeTruthy();

    const approvePath = `${ADMIN_PATH}/${operator.id}/directory-review`;
    expectError(
      await request(context.baseUrl, "PATCH", approvePath, {
        token: admin.token,
        body: { decision: "approved", reason: "Reviewed" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "PATCH", `${ADMIN_PATH}/${operator.id}/provenance/${nameSourceId}`, {
        token: operator.token,
        body: { decision: "accepted" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );

    for (const [sourceId, reason] of [
      [nameSourceId!, "Name matches the cited institutional page."],
      [departmentSourceId!, "Department matches the cited profile section."],
    ]) {
      const reviewed = await request(
        context.baseUrl,
        "PATCH",
        `${ADMIN_PATH}/${operator.id}/provenance/${sourceId}`,
        { token: admin.token, body: { decision: "accepted", reason } },
      );
      expect(reviewed.status).toBe(200);
    }

    const possibleDuplicate = await seedOperator(context, {
      verificationStatus: "verified",
    });
    expect(possibleDuplicate.id).not.toBe(operator.id);

    expectError(
      await request(context.baseUrl, "PATCH", approvePath, {
        token: admin.token,
        body: {
          decision: "approved",
          reason: "Reviewed the current source references.",
        },
      }),
      400,
      "VALIDATION_ERROR",
    );

    const approved = await request(context.baseUrl, "PATCH", approvePath, {
      token: admin.token,
      body: {
        decision: "approved",
        duplicateCheckCompleted: true,
        reason: "Compared both same-name records; the directory source distinguishes the intended account.",
      },
    });
    expect(approved.status).toBe(200);
    const stored = context.operatorRepository.profileFor(operator.id);
    expect(stored).toMatchObject({
      directoryRecordType: "real",
      directoryReviewStatus: "approved",
      directoryReviewedBy: admin.id,
    });
    expect(stored?.directoryReviewHistory).toHaveLength(1);
    expect(stored?.profileProvenance[0]?.reviewHistory).toHaveLength(1);
    expect(stored?.profileProvenance[1]?.reviewHistory).toHaveLength(1);
    expect(stored?.bmdcConfirmationStatus).toBe("not_submitted");

    const publicOwnProfile = await request(
      context.baseUrl,
      "GET",
      `${PROFILE_PATH}/public-profile`,
      { token: operator.token },
    );
    expect(publicOwnProfile.status).toBe(200);
    expect(publicOwnProfile.text).toContain('"directoryRecordType":"real"');
    expect(publicOwnProfile.text).not.toContain("hospital.example.test");
    expect(publicOwnProfile.text).not.toContain("directoryReviewHistory");
    expect(publicOwnProfile.text).not.toContain("BM&DC registration number");

    const rejected = await request(context.baseUrl, "PATCH", approvePath, {
      token: admin.token,
      body: {
        decision: "rejected",
        reason: "The duplicate check did not establish sufficient identity confidence.",
      },
    });
    expect(rejected.status).toBe(200);
    const afterReject = context.operatorRepository.profileFor(operator.id);
    expect(afterReject?.directoryReviewStatus).toBe("rejected");
    expect(afterReject?.directoryReviewHistory.map((entry) => entry.decision)).toEqual([
      "approved",
      "rejected",
    ]);
    expect(afterReject?.bmdcConfirmationStatus).toBe("not_submitted");
    expectError(
      await request(context.baseUrl, "GET", `${PROFILE_PATH}/public-profile`, {
        token: operator.token,
      }),
      403,
      "DOCTOR_DIRECTORY_APPROVAL_REQUIRED",
    );
  });

  it("invalidates an approved real-directory listing when the account name changes through /auth/me", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, { verificationStatus: "verified" });
    const profile = context.operatorRepository.profileFor(operator.id);
    if (!profile) {
      throw new Error("Expected seeded operator profile.");
    }
    const approvalExpiresAt = new Date("2099-01-01T00:00:00.000Z");
    profile.directoryRecordType = "real";
    profile.directoryReviewStatus = "approved";
    profile.directoryReviewedAt = NOW;
    profile.directoryReviewedBy = admin.id;
    profile.directoryApprovalExpiresAt = approvalExpiresAt;
    profile.directoryReviewReason = "Initial directory approval.";
    profile.directoryReviewHistory = [
      {
        decision: "approved",
        decidedAt: NOW,
        decidedBy: admin.id,
        reason: "Initial directory approval.",
      },
    ];
    profile.bmdcRegistrationNumber = "A-12345";
    profile.bmdcConfirmationStatus = "officially_confirmed";
    profile.bmdcConfirmedAt = NOW;
    profile.bmdcReviewHistory = [];
    context.operatorRepository.profiles[
      context.operatorRepository.profiles.findIndex((entry) => entry.userId === operator.id)
    ] = profile;

    const visibleBefore = await request(
      context.baseUrl,
      "GET",
      `${PROFILE_PATH}/public-profile`,
      { token: operator.token },
    );
    expect(visibleBefore.status).toBe(200);

    const renamed = await request(context.baseUrl, "PATCH", "/api/v1/auth/me", {
      token: operator.token,
      body: { name: "Dr Synthetic Renamed" },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({
      success: true,
      data: { user: { id: operator.id, name: "Dr Synthetic Renamed" } },
    });

    const afterRename = context.operatorRepository.profileFor(operator.id);
    expect(afterRename).toMatchObject({
      directoryRecordType: "real",
      directoryReviewStatus: "pending",
      bmdcRegistrationNumber: "A-12345",
      bmdcConfirmationStatus: "officially_confirmed",
      bmdcConfirmedAt: NOW,
    });
    expect(afterRename?.directoryReviewedAt).toBeUndefined();
    expect(afterRename?.directoryReviewedBy).toBeUndefined();
    expect(afterRename?.directoryApprovalExpiresAt).toBeUndefined();
    expect(afterRename?.directoryReviewReason).toBeUndefined();
    expect(afterRename?.directoryReviewHistory).toEqual([
      {
        decision: "approved",
        decidedAt: NOW,
        decidedBy: admin.id,
        reason: "Initial directory approval.",
      },
    ]);

    expectError(
      await request(context.baseUrl, "GET", `${PROFILE_PATH}/public-profile`, {
        token: operator.token,
      }),
      403,
      "DOCTOR_DIRECTORY_APPROVAL_REQUIRED",
    );
  });

  it("invalidates an approved real-directory decision when public profile claims change", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, { verificationStatus: "verified" });
    const profile = context.operatorRepository.profileFor(operator.id);
    if (!profile) {
      throw new Error("Expected seeded operator profile.");
    }
    profile.directoryRecordType = "real";
    profile.directoryReviewStatus = "approved";
    profile.directoryReviewedAt = NOW;
    profile.directoryReviewedBy = admin.id;
    context.operatorRepository.profiles[
      context.operatorRepository.profiles.findIndex((entry) => entry.userId === operator.id)
    ] = profile;

    const changed = await request(context.baseUrl, "PATCH", PROFILE_PATH, {
      token: operator.token,
      body: { professionalTitle: "Consultant" },
    });
    expect(changed.status).toBe(200);
    expect(context.operatorRepository.profileFor(operator.id)).toMatchObject({
      directoryRecordType: "real",
      directoryReviewStatus: "pending",
    });
    expectError(
      await request(context.baseUrl, "GET", `${PROFILE_PATH}/public-profile`, {
        token: operator.token,
      }),
      403,
      "DOCTOR_DIRECTORY_APPROVAL_REQUIRED",
    );
  });

  it("retains an approved real-directory listing after a no-op professional profile update", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, { verificationStatus: "verified" });
    const specialtyDepartmentId = context.operatorRepository.addDepartment({
      name: "Neurology",
      slug: "neurology",
    });
    const profile = context.operatorRepository.profileFor(operator.id);
    if (!profile) {
      throw new Error("Expected seeded operator profile.");
    }
    const approvalExpiresAt = new Date("2099-01-01T00:00:00.000Z");
    const history = [
      {
        decision: "approved" as const,
        decidedAt: NOW,
        decidedBy: admin.id,
        reason: "Initial directory approval.",
      },
    ];
    profile.bio = "Experienced cardiologist.";
    profile.professionalTitle = "Consultant";
    profile.qualifications = ["MBBS", "FCPS"];
    profile.experienceYears = 12;
    profile.specialtyDepartmentIds = [specialtyDepartmentId];
    profile.directoryRecordType = "real";
    profile.directoryReviewStatus = "approved";
    profile.directoryReviewedAt = NOW;
    profile.directoryReviewedBy = admin.id;
    profile.directoryApprovalExpiresAt = approvalExpiresAt;
    profile.directoryReviewReason = "Initial directory approval.";
    profile.directoryReviewHistory = history;
    context.operatorRepository.profiles[
      context.operatorRepository.profiles.findIndex((entry) => entry.userId === operator.id)
    ] = profile;

    const unchanged = await request(context.baseUrl, "PATCH", PROFILE_PATH, {
      token: operator.token,
      body: {
        name: "Synthetic operator",
        phone: "+8801700000000",
        bio: "Experienced cardiologist.",
        professionalTitle: "Consultant",
        qualifications: ["FCPS", "MBBS"],
        experienceYears: 12,
        departmentId: operator.departmentId,
        specialtyDepartmentIds: [specialtyDepartmentId],
      },
    });
    expect(unchanged.status).toBe(200);

    const after = context.operatorRepository.profileFor(operator.id);
    expect(after).toMatchObject({
      directoryRecordType: "real",
      directoryReviewStatus: "approved",
      directoryReviewedAt: NOW,
      directoryReviewedBy: admin.id,
      directoryApprovalExpiresAt: approvalExpiresAt,
      directoryReviewReason: "Initial directory approval.",
      directoryReviewHistory: history,
    });

    const visible = await request(
      context.baseUrl,
      "GET",
      `${PROFILE_PATH}/public-profile`,
      { token: operator.token },
    );
    expect(visible.status).toBe(200);
  });
});

describe("Phase 2 operator application lifecycle", () => {
  it("persists a rejection reason and resubmits a rejected application to pending", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "pending",
    });
    const licenseId = seedVerificationDocument(context, operator.id);

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${PROFILE_PATH}/verification/resubmit`,
        { token: operator.token, body: {} },
      ),
      409,
      "OPERATOR_RESUBMISSION_NOT_ALLOWED",
    );

    const rejected = await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: {
          decision: "rejected",
          reason: "License image is unreadable",
        },
      },
    );
    expect(rejected.status).toBe(200);
    expect(
      dataOf<{ operator: ProfileBody["profile"] }>(rejected).operator
        .verificationRejectionReason,
    ).toBe("License image is unreadable");

    const resubmitted = await request(
      context.baseUrl,
      "POST",
      `${PROFILE_PATH}/verification/resubmit`,
      { token: operator.token, body: {} },
    );
    expect(resubmitted.status).toBe(200);
    const resubmittedProfile = dataOf<ProfileBody>(resubmitted).profile;
    expect(resubmittedProfile.verificationStatus).toBe("pending");
    expect(resubmittedProfile.verificationRejectionReason).toBeUndefined();
    expect(resubmittedProfile.verificationSubmittedAt).toBeTruthy();

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${PROFILE_PATH}/verification/resubmit`,
        { token: operator.token, body: {} },
      ),
      409,
      "OPERATOR_RESUBMISSION_NOT_ALLOWED",
    );

    const verified = await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [licenseId],
        },
      },
    );
    expect(verified.status).toBe(200);
    expect(
      dataOf<{ operator: ProfileBody["profile"] }>(verified).operator
        .verificationStatus,
    ).toBe("verified");
    expect(
      dataOf<{ operator: ProfileBody["profile"] }>(verified).operator
        .verificationRejectionReason,
    ).toBeUndefined();
  });

  it("blocks pending and rejected operators from verified-only professional routes while keeping status access", async () => {
    const context = await startTestApp();
    const pending = await seedOperator(context, {
      verificationStatus: "pending",
    });
    const rejected = await seedOperator(context, {
      verificationStatus: "rejected",
    });

    const protectedPaths = [
      "/api/v1/operators/me/appointments/queue",
      "/api/v1/analytics/operator",
      `/api/v1/operators/me/patients/${new Types.ObjectId().toHexString()}/clinical-records`,
    ];
    for (const operator of [pending, rejected]) {
      for (const path of protectedPaths) {
        expectError(
          await request(context.baseUrl, "GET", path, {
            token: operator.token,
          }),
          403,
          "OPERATOR_NOT_VERIFIED",
        );
      }
    }

    // Application-status and profile-completion routes remain available.
    expect(
      (
        await request(context.baseUrl, "GET", PROFILE_PATH, {
          token: pending.token,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(context.baseUrl, "PATCH", PROFILE_PATH, {
          token: rejected.token,
          body: { bio: "Updated while rejected" },
        })
      ).status,
    ).toBe(200);
  });

  it("authenticates an operator /me request once across stacked routers", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context, {
      verificationStatus: "verified",
    });
    const spy = vi.spyOn(context.authService, "getActiveUser");

    const response = await request(
      context.baseUrl,
      "POST",
      `${PROFILE_PATH}/appointments/not-an-id/consultation-notes`,
      { token: operator.token, body: {} },
    );
    expect(response.status).toBe(400);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("requires active medical-license evidence before approval", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "pending",
    });
    const other = await seedOperator(context, {
      verificationStatus: "pending",
    });

    const degree = seedVerificationDocument(
      context,
      operator.id,
      "degree_certificate",
    );
    const foreignLicense = seedVerificationDocument(
      context,
      other.id,
      "medical_license",
    );
    const deletedLicense = seedVerificationDocument(
      context,
      operator.id,
      "medical_license",
      NOW,
    );

    for (const body of [
      { decision: "verified" },
      { decision: "verified", verificationDocumentIds: [] },
      { decision: "verified", verificationDocumentIds: [degree] },
      { decision: "verified", verificationDocumentIds: [foreignLicense] },
      { decision: "verified", verificationDocumentIds: [deletedLicense] },
      {
        decision: "verified",
        verificationDocumentIds: [new Types.ObjectId().toHexString()],
      },
    ]) {
      expectError(
        await request(
          context.baseUrl,
          "PATCH",
          `${ADMIN_PATH}/${operator.id}/verification`,
          { token: admin.token, body },
        ),
        400,
        "VALIDATION_ERROR",
      );
    }
    expect(
      context.operatorRepository.profileFor(operator.id)?.verificationStatus,
    ).toBe("pending");
    expect(context.operatorRepository.audits).toHaveLength(0);

    const license = seedVerificationDocument(context, operator.id);
    const approved = await request(
      context.baseUrl,
      "PATCH",
      `${ADMIN_PATH}/${operator.id}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [license],
        },
      },
    );
    expect(approved.status).toBe(200);
    expect(
      context.operatorRepository.profileFor(operator.id)
        ?.verificationEvidenceHistory.at(-1),
    ).toMatchObject({
      decision: "verified",
      documentIds: [license],
    });
  });
});
