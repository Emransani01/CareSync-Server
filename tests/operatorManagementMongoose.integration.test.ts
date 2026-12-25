import type { Server } from "node:http";

import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { createApp } from "../src/app.js";
import { hashPassword } from "../src/auth/password.js";
import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { Clinic } from "../src/models/Clinic.model.js";
import { Department } from "../src/models/Department.model.js";
import { MedicalDocument } from "../src/models/MedicalDocument.model.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { RefreshSession } from "../src/models/RefreshSession.model.js";
import { VerificationDocument } from "../src/models/VerificationDocument.model.js";
import type {
  AccountStatus,
  VerificationStatus,
} from "../src/models/shared/enums.js";
import { User } from "../src/models/User.model.js";
import { createMongooseOperatorRepository } from "../src/operators/mongooseOperatorRepository.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";

const TEST_DB_NAME = "caresync_operator_management_integration_test";
const LOCAL_HOST = "127.0.0.1";
const PASSWORD = "Synthetic-Password1!";
const ADMIN_PASSWORD = "Synthetic-Admin1!";
const VERIFIER_AT = new Date("2026-02-01T00:00:00.000Z");

interface HttpResult {
  status: number;
  body: unknown;
  text: string;
}

interface ErrorEnvelope {
  success: false;
  error: { code: string; message: string; details?: unknown };
}

let replSet: MongoMemoryReplSet | undefined;
let httpServer: Server | undefined;
let baseUrl = "";
let expectedMongoPort = 0;
let sequence = 0;
let adminPasswordHash = "";
const operatorRepository = createMongooseOperatorRepository();

function assertIsolatedTestConnection(): void {
  const connection = mongoose.connection;
  if (
    !replSet ||
    expectedMongoPort <= 0 ||
    connection.readyState !== 1 ||
    connection.name !== TEST_DB_NAME ||
    connection.host !== LOCAL_HOST ||
    connection.port !== expectedMongoPort
  ) {
    throw new Error(
      "Refusing to run operator management integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

function closeHttpServer(server: Server): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

async function clearTestCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await Promise.all([
    User.deleteMany({}),
    OperatorProfile.deleteMany({}),
    Clinic.deleteMany({}),
    Department.deleteMany({}),
    AuditLog.deleteMany({}),
    MedicalDocument.deleteMany({}),
    VerificationDocument.deleteMany({}),
    RefreshSession.deleteMany({}),
  ]);
  sequence = 0;
}

beforeAll(async () => {
  adminPasswordHash = await hashPassword(ADMIN_PASSWORD);
  replSet = await MongoMemoryReplSet.create({
    replSet: {
      count: 1,
      dbName: TEST_DB_NAME,
      storageEngine: "wiredTiger",
    },
  });

  const port = replSet.servers[0]?.instanceInfo?.port;
  if (!port) {
    throw new Error("In-memory MongoDB replica set did not expose a port.");
  }
  expectedMongoPort = port;

  await connectDatabase(replSet.getUri(TEST_DB_NAME));
  assertIsolatedTestConnection();

  const app = createApp({
    config: makeTestAuthConfig(),
    authRateLimit: { limit: 10_000, windowMs: 60_000 },
  });

  httpServer = await new Promise<Server>((resolve, reject) => {
    const server = app.listen(0, LOCAL_HOST, () => resolve(server));
    server.once("error", reject);
  });

  const address = httpServer.address();
  if (!address || typeof address === "string") {
    throw new Error("Integration test server did not expose a TCP port.");
  }
  baseUrl = `http://${LOCAL_HOST}:${address.port}`;
}, 180_000);

afterAll(async () => {
  const serverToClose = httpServer;
  const memoryServer = replSet;

  try {
    if (serverToClose) {
      await closeHttpServer(serverToClose);
    }
  } finally {
    try {
      if (
        memoryServer &&
        expectedMongoPort > 0 &&
        mongoose.connection.readyState === 1 &&
        mongoose.connection.name === TEST_DB_NAME &&
        mongoose.connection.host === LOCAL_HOST &&
        mongoose.connection.port === expectedMongoPort
      ) {
        await mongoose.connection.dropDatabase();
      }
    } finally {
      try {
        await disconnectDatabase();
      } finally {
        if (memoryServer) {
          await memoryServer.stop();
        }
      }
    }
  }
}, 60_000);

beforeEach(async () => {
  await clearTestCollections();
});

async function request(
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
  const body = result.body as ErrorEnvelope;
  expect(body.success).toBe(false);
  expect(body.error.code).toBe(code);
  expect(result.text).not.toMatch(/SENTINEL|passwordHash|storageKey/i);
}

async function login(email: string, password: string): Promise<string> {
  const result = await request("POST", "/api/v1/auth/login", {
    body: { email, password },
  });
  expect(result.status).toBe(200);
  const body = result.body as {
    data: { accessToken: string };
  };
  return body.data.accessToken;
}

async function createAdmin(): Promise<{ id: Types.ObjectId; token: string }> {
  const next = ++sequence;
  const email = `admin-${next}@example.test`;
  const document = await User.create({
    name: `Synthetic Admin ${next}`,
    email,
    passwordHash: adminPasswordHash,
    role: "admin",
    status: "active",
    emailVerified: true,
  });
  return {
    id: document._id,
    token: await login(email, ADMIN_PASSWORD),
  };
}

async function createDepartment(): Promise<Types.ObjectId> {
  const next = ++sequence;
  const document = await Department.create({
    name: `Department ${next}`,
    slug: `department-${next}`,
  });
  return document._id;
}

async function createClinic(input: {
  departmentId: Types.ObjectId;
  verificationStatus?: VerificationStatus;
}): Promise<Types.ObjectId> {
  const next = ++sequence;
  const verificationStatus = input.verificationStatus ?? "verified";
  const document = await Clinic.create({
    name: `Clinic ${next}`,
    slug: `clinic-${next}`,
    address: `${next} Synthetic Road`,
    city: "Dhaka",
    location: { type: "Point", coordinates: [90.4125, 23.8103] },
    departmentIds: [input.departmentId],
    amenities: ["Parking"],
    verificationStatus,
    ...(verificationStatus === "verified"
      ? { verifiedAt: VERIFIER_AT, verifiedBy: new Types.ObjectId() }
      : {}),
    verificationDocumentIds: [new Types.ObjectId()],
  });
  return document._id;
}

interface CreatedOperator {
  userId: Types.ObjectId;
  profileId: Types.ObjectId;
  email: string;
  token: string;
  licenseNumber: string;
}

async function createOperator(input: {
  departmentId: Types.ObjectId;
  clinicIds?: Types.ObjectId[];
  verificationStatus?: VerificationStatus;
  status?: AccountStatus;
}): Promise<CreatedOperator> {
  const next = ++sequence;
  const email = `operator-${next}@example.test`;
  const licenseNumber = `SENTINEL-LICENSE-${next}`;
  const user = await User.create({
    name: `Synthetic Operator ${next}`,
    email,
    passwordHash: adminPasswordHash,
    role: "operator",
    status: input.status ?? "active",
    emailVerified: true,
  });
  const verificationStatus = input.verificationStatus ?? "pending";
  const profile = await OperatorProfile.create({
    userId: user._id,
    licenseNumber,
    departmentId: input.departmentId,
    clinicIds: input.clinicIds ?? [],
    verificationStatus,
    ...(verificationStatus === "verified"
      ? { verifiedAt: VERIFIER_AT, verifiedBy: new Types.ObjectId() }
      : {}),
    verificationDocumentIds: [],
  });
  return {
    userId: user._id,
    profileId: profile._id,
    email,
    token: await login(email, ADMIN_PASSWORD),
    licenseNumber,
  };
}

async function createPatientMedicalDocument(input: {
  ownerId: Types.ObjectId;
}): Promise<Types.ObjectId> {
  const next = ++sequence;
  const document = await MedicalDocument.create({
    patientId: input.ownerId,
    uploadedBy: input.ownerId,
    documentType: "medical_record",
    title: `Synthetic patient document ${next}`,
    storageProvider: "synthetic-private-mock",
    storageKey: `SENTINEL-STORAGE-KEY-${next}`,
    mimeType: "application/pdf",
    sizeBytes: 1024,
  });
  return document._id;
}

async function createVerificationDocument(input: {
  operatorId: Types.ObjectId;
}): Promise<Types.ObjectId> {
  const next = ++sequence;
  const document = await VerificationDocument.create({
    operatorId: input.operatorId,
    uploadedBy: input.operatorId,
    documentType: "medical_license",
    title: `Synthetic verification license ${next}`,
    storageProvider: "synthetic-private-mock",
    storageKey: `SENTINEL-VERIFICATION-STORAGE-${next}`,
    mimeType: "application/pdf",
    sizeBytes: 1024,
  });
  return document._id;
}

describe("Mongoose operator management integration", () => {
  it("keeps public registration active-but-pending and blocks verified-only actions", async () => {
    const departmentId = await createDepartment();
    const clinicId = await createClinic({ departmentId });

    const registration = await request("POST", "/api/v1/auth/register/operator", {
      body: {
        name: "Synthetic Registered Operator",
        email: "registered-operator@example.test",
        password: PASSWORD,
        licenseNumber: "SENTINEL-REGISTERED-LICENSE",
        departmentId: departmentId.toHexString(),
        clinicIds: [clinicId.toHexString()],
      },
    });
    expect(registration.status).toBe(201);
    const token = (
      registration.body as { data: { accessToken: string } }
    ).data.accessToken;

    const user = await User.findOne({
      email: "registered-operator@example.test",
    }).exec();
    expect(user?.status).toBe("active");
    expect(user?.role).toBe("operator");
    const profile = await OperatorProfile.findOne({
      userId: user?._id,
    }).exec();
    expect(profile?.verificationStatus).toBe("pending");

    const own = await request("GET", "/api/v1/operators/me", { token });
    expect(own.status).toBe(200);
    expect(own.text).not.toContain("SENTINEL-REGISTERED-LICENSE");
    const ownBody = own.body as {
      data: { profile: { verificationStatus: string; accountStatus: string } };
    };
    expect(ownBody.data.profile).toMatchObject({
      verificationStatus: "pending",
      accountStatus: "active",
    });

    expectError(
      await request("GET", "/api/v1/operators/me/public-profile", { token }),
      403,
      "OPERATOR_NOT_VERIFIED",
    );

    expectError(
      await request("PATCH", "/api/v1/operators/me", {
        token,
        body: { verificationStatus: "verified" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    const unchanged = await OperatorProfile.findOne({
      userId: user?._id,
    }).exec();
    expect(unchanged?.verificationStatus).toBe("pending");
    expect(unchanged?.verifiedAt).toBeUndefined();
  });

  it("persists allowlisted profile updates only and enforces ownership", async () => {
    const departmentId = await createDepartment();
    const nextDepartmentId = await createDepartment();
    const clinicId = await createClinic({ departmentId });
    const first = await createOperator({
      departmentId,
      clinicIds: [clinicId],
    });
    const second = await createOperator({ departmentId });
    const secondBefore = await OperatorProfile.findById(second.profileId)
      .lean()
      .exec();

    const update = await request("PATCH", "/api/v1/operators/me", {
      token: first.token,
      body: {
        name: "Synthetic Updated Operator",
        phone: "+8801700000000",
        avatarUrl: "https://images.example.test/operator.png",
        bio: "Synthetic updated bio",
        qualifications: ["MBBS", "FCPS"],
        experienceYears: 11,
        departmentId: nextDepartmentId.toHexString(),
      },
    });
    expect(update.status).toBe(200);
    expect(update.text).not.toContain(first.licenseNumber);

    const firstUser = await User.findById(first.userId).lean().exec();
    expect(firstUser?.name).toBe("Synthetic Updated Operator");
    expect(firstUser?.phone).toBe("+8801700000000");
    expect(firstUser?.avatarUrl).toBe(
      "https://images.example.test/operator.png",
    );
    expect(firstUser?.role).toBe("operator");
    expect(firstUser?.status).toBe("active");

    const firstDocument = await OperatorProfile.findById(first.profileId)
      .lean()
      .exec();
    expect(firstDocument?.bio).toBe("Synthetic updated bio");
    expect(firstDocument?.qualifications).toEqual(["MBBS", "FCPS"]);
    expect(firstDocument?.experienceYears).toBe(11);
    expect(firstDocument?.departmentId.toString()).toBe(
      nextDepartmentId.toHexString(),
    );
    expect(firstDocument?.licenseNumber).toBe(first.licenseNumber);
    expect(firstDocument?.verificationStatus).toBe("pending");
    expect(firstDocument?.clinicIds.map(String)).toEqual([
      clinicId.toHexString(),
    ]);

    const secondAfter = await OperatorProfile.findById(second.profileId)
      .lean()
      .exec();
    expect(secondAfter?.bio).toBe(secondBefore?.bio);
    expect(secondAfter?.qualifications).toEqual(secondBefore?.qualifications);
    expect(secondAfter?.updatedAt).toEqual(secondBefore?.updatedAt);

    for (const body of [
      { role: "admin" },
      { status: "suspended" },
      { licenseNumber: "INJECTED" },
      { clinicIds: [] },
    ]) {
      expectError(
        await request("PATCH", "/api/v1/operators/me", {
          token: first.token,
          body,
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
  });

  it("manages multi-clinic associations safely and keeps public summaries verified-only", async () => {
    const departmentId = await createDepartment();
    const verifiedClinicId = await createClinic({ departmentId });
    const pendingClinicId = await createClinic({
      departmentId,
      verificationStatus: "pending",
    });
    const operator = await createOperator({
      departmentId,
      verificationStatus: "verified",
    });

    for (const clinicId of [verifiedClinicId, pendingClinicId]) {
      const result = await request(
        "PUT",
        `/api/v1/operators/me/clinics/${clinicId.toHexString()}`,
        { token: operator.token },
      );
      expect(result.status).toBe(200);
    }

    const stored = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(stored?.clinicIds.map(String)).toEqual([
      verifiedClinicId.toHexString(),
      pendingClinicId.toHexString(),
    ]);
    const pendingClinic = await Clinic.findById(pendingClinicId).lean().exec();
    expect(pendingClinic?.verificationStatus).toBe("pending");

    expectError(
      await request(
        "PUT",
        `/api/v1/operators/me/clinics/${verifiedClinicId.toHexString()}`,
        { token: operator.token },
      ),
      409,
      "OPERATOR_CLINIC_ALREADY_ASSOCIATED",
    );

    expectError(
      await request(
        "PUT",
        `/api/v1/operators/me/clinics/${new Types.ObjectId().toHexString()}`,
        { token: operator.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const publicDetail = await request(
      "GET",
      `/api/v1/operators/${operator.userId.toHexString()}`,
    );
    expect(publicDetail.status).toBe(200);
    const clinics = (
      publicDetail.body as {
        data: { operator: { clinics: Array<{ id: string }> } };
      }
    ).data.operator.clinics;
    expect(clinics.map((clinic) => clinic.id)).toEqual([
      verifiedClinicId.toHexString(),
    ]);
    expect(publicDetail.text).not.toContain(pendingClinicId.toHexString());

    const removal = await request(
      "DELETE",
      `/api/v1/operators/me/clinics/${verifiedClinicId.toHexString()}`,
      { token: operator.token },
    );
    expect(removal.status).toBe(200);
    const afterRemoval = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(afterRemoval?.clinicIds.map(String)).toEqual([
      pendingClinicId.toHexString(),
    ]);
  });

  it("enforces the clinic association maximum at the boundary", async () => {
    const departmentId = await createDepartment();
    const clinicIds: Types.ObjectId[] = [];
    for (let index = 0; index < 51; index += 1) {
      clinicIds.push(await createClinic({ departmentId }));
    }
    const operator = await createOperator({
      departmentId,
      clinicIds: clinicIds.slice(0, 48),
      verificationStatus: "verified",
    });
    const duplicateClinic = clinicIds[0];
    const belowLimitClinic = clinicIds[48];
    const atLimitClinic = clinicIds[49];
    const overLimitClinic = clinicIds[50];
    if (
      !duplicateClinic ||
      !belowLimitClinic ||
      !atLimitClinic ||
      !overLimitClinic
    ) {
      throw new Error("Expected synthetic clinics.");
    }
    const clinicPath = (clinicId: Types.ObjectId) =>
      `/api/v1/operators/me/clinics/${clinicId.toHexString()}`;

    // 49th association: below the limit.
    expect(
      (
        await request("PUT", clinicPath(belowLimitClinic), {
          token: operator.token,
        })
      ).status,
    ).toBe(200);

    // 50th association: exactly at the limit.
    expect(
      (
        await request("PUT", clinicPath(atLimitClinic), {
          token: operator.token,
        })
      ).status,
    ).toBe(200);

    // Existing association at the limit still reports the duplicate error.
    expectError(
      await request("PUT", clinicPath(duplicateClinic), {
        token: operator.token,
      }),
      409,
      "OPERATOR_CLINIC_ALREADY_ASSOCIATED",
    );

    // Attempted 51st association is rejected without changing the profile.
    expectError(
      await request("PUT", clinicPath(overLimitClinic), {
        token: operator.token,
      }),
      409,
      "OPERATOR_CLINIC_ASSOCIATION_LIMIT_REACHED",
    );
    const stored = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(stored?.clinicIds).toHaveLength(50);
    expect(stored?.clinicIds.map(String)).not.toContain(
      overLimitClinic.toHexString(),
    );
  });

  it("prevents concurrent clinic associations from exceeding the maximum", async () => {
    const departmentId = await createDepartment();
    const existingClinicIds: Types.ObjectId[] = [];
    for (let index = 0; index < 49; index += 1) {
      existingClinicIds.push(await createClinic({ departmentId }));
    }
    const firstNewClinic = await createClinic({ departmentId });
    const secondNewClinic = await createClinic({ departmentId });
    const operator = await createOperator({
      departmentId,
      clinicIds: existingClinicIds,
    });
    const clinicPath = (clinicId: Types.ObjectId) =>
      `/api/v1/operators/me/clinics/${clinicId.toHexString()}`;

    const results = await Promise.all([
      request("PUT", clinicPath(firstNewClinic), {
        token: operator.token,
      }),
      request("PUT", clinicPath(secondNewClinic), {
        token: operator.token,
      }),
    ]);
    const statuses = results.map((result) => result.status).sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const failed = results.find((result) => result.status === 409);
    expect(failed).toBeDefined();
    if (!failed) {
      return;
    }
    expectError(failed, 409, "OPERATOR_CLINIC_ASSOCIATION_LIMIT_REACHED");

    const stored = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(stored?.clinicIds).toHaveLength(50);
    expect(new Set(stored?.clinicIds.map(String)).size).toBe(50);
  });

  it("applies admin verification transitions and writes traceable audits", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({ departmentId });
    const licenseId = await createVerificationDocument({
      operatorId: operator.userId,
    });

    const approved = await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [licenseId.toHexString()],
        },
      },
    );
    expect(approved.status).toBe(200);

    const verified = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(verified?.verificationStatus).toBe("verified");
    expect(verified?.verifiedBy?.toString()).toBe(admin.id.toHexString());
    expect(verified?.verifiedAt).toBeInstanceOf(Date);

    const audits = await AuditLog.find({ entityId: operator.profileId })
      .lean()
      .exec();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorType: "user",
      actorRole: "admin",
      action: "operator.verification.approved",
      entityType: "OperatorProfile",
    });
    expect(audits[0]?.actorId?.toString()).toBe(admin.id.toHexString());
    expect(JSON.stringify(audits)).not.toMatch(
      /password|token|SENTINEL-STORAGE-KEY/i,
    );

    expectError(
      await request(
        "PATCH",
        `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
        { token: admin.token, body: { decision: "verified" } },
      ),
      409,
      "OPERATOR_VERIFICATION_INVALID_TRANSITION",
    );

    const rejected = await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
      {
        token: admin.token,
        body: { decision: "rejected", reason: "Synthetic revocation" },
      },
    );
    expect(rejected.status).toBe(200);
    const afterReject = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(afterReject?.verificationStatus).toBe("rejected");
    expect(afterReject?.verifiedAt).toBeUndefined();
    expect(afterReject?.verifiedBy).toBeUndefined();

    const history = await request(
      "GET",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/audit-history`,
      { token: admin.token },
    );
    expect(history.status).toBe(200);
    const historyBody = history.body as {
      data: { history: Array<{ action: string }> };
    };
    expect(historyBody.data.history.map((entry) => entry.action)).toEqual([
      "operator.verification.rejected",
      "operator.verification.approved",
    ]);
  });

  it("lists operators for admins with filters, pagination, and a private-safe detail DTO", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const first = await createOperator({
      departmentId,
      verificationStatus: "verified",
    });
    const second = await createOperator({ departmentId });
    const third = await createOperator({
      departmentId,
      verificationStatus: "verified",
    });

    const suspended = await request(
      "POST",
      `/api/v1/admin/operators/${third.userId.toHexString()}/suspend`,
      { token: admin.token, body: {} },
    );
    expect(suspended.status).toBe(200);

    const all = await request("GET", "/api/v1/admin/operators", {
      token: admin.token,
    });
    expect(all.status).toBe(200);
    const allBody = all.body as {
      data: {
        items: Array<{ userId: string }>;
        pagination: { totalItems: number };
      };
    };
    expect(allBody.data.pagination.totalItems).toBe(3);
    expect(allBody.data.items.map((item) => item.userId).sort()).toEqual(
      [first.userId, second.userId, third.userId]
        .map((id) => id.toHexString())
        .sort(),
    );

    const suspendedOnly = await request(
      "GET",
      "/api/v1/admin/operators?accountStatus=suspended",
      { token: admin.token },
    );
    const suspendedBody = suspendedOnly.body as {
      data: { items: Array<{ userId: string }> };
    };
    expect(suspendedBody.data.items.map((item) => item.userId)).toEqual([
      third.userId.toHexString(),
    ]);

    const paged = await request(
      "GET",
      "/api/v1/admin/operators?page=2&limit=2",
      { token: admin.token },
    );
    const pagedBody = paged.body as {
      data: {
        items: unknown[];
        pagination: {
          page: number;
          totalPages: number;
          hasNextPage: boolean;
          hasPreviousPage: boolean;
        };
      };
    };
    expect(pagedBody.data.items).toHaveLength(1);
    expect(pagedBody.data.pagination).toMatchObject({
      page: 2,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const detail = await request(
      "GET",
      `/api/v1/admin/operators/${first.userId.toHexString()}`,
      { token: admin.token },
    );
    expect(detail.status).toBe(200);
    expect(detail.text).toContain(first.licenseNumber);
    expect(detail.text).not.toMatch(/verificationDocumentIds|storageKey/);
  });

  it("counts only existing clinics and returns profile timestamps in the admin list", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const existingClinicId = await createClinic({ departmentId });
    const danglingClinicId = new Types.ObjectId();
    const operator = await createOperator({
      departmentId,
      clinicIds: [existingClinicId, danglingClinicId],
      verificationStatus: "verified",
    });
    const profileCreatedAt = new Date("2025-01-01T00:00:00.000Z");
    const profileUpdatedAt = new Date("2025-01-02T00:00:00.000Z");
    await OperatorProfile.collection.updateOne(
      { _id: operator.profileId },
      { $set: { createdAt: profileCreatedAt, updatedAt: profileUpdatedAt } },
    );
    const userBefore = await User.findById(operator.userId).lean().exec();

    const list = await request("GET", "/api/v1/admin/operators", {
      token: admin.token,
    });
    expect(list.status).toBe(200);
    const listBody = list.body as {
      data: {
        items: Array<
          Record<string, unknown> & {
            userId: string;
            clinicCount: number;
            createdAt: string;
            updatedAt: string;
          }
        >;
      };
    };
    const item = listBody.data.items.find(
      (entry) => entry.userId === operator.userId.toHexString(),
    );
    expect(item?.clinicCount).toBe(1);
    expect(item?.createdAt).toBe(profileCreatedAt.toISOString());
    expect(item?.updatedAt).toBe(profileUpdatedAt.toISOString());
    expect(item?.createdAt).not.toBe(
      userBefore?.createdAt?.toISOString(),
    );
    expect(item?.updatedAt).not.toBe(
      userBefore?.updatedAt?.toISOString(),
    );
    expect(item).not.toHaveProperty("clinicIds");
    expect(item).not.toHaveProperty("verificationDocumentIds");

    const detail = await request(
      "GET",
      `/api/v1/admin/operators/${operator.userId.toHexString()}`,
      { token: admin.token },
    );
    expect(detail.status).toBe(200);
    const detailBody = detail.body as {
      data: { operator: { clinics: Array<{ id: string }> } };
    };
    expect(
      detailBody.data.operator.clinics.map((clinic) => clinic.id),
    ).toEqual([existingClinicId.toHexString()]);
  });

  it("rejects non-verification document references, then links owned verification documents to a decision", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({ departmentId });
    const next = ++sequence;
    const patient = await User.create({
      name: "Synthetic Patient",
      email: `patient-${next}@example.test`,
      passwordHash: adminPasswordHash,
      role: "patient",
      status: "active",
      emailVerified: true,
    });
    const patientDocumentId = await createPatientMedicalDocument({
      ownerId: patient._id,
    });
    const before = await OperatorProfile.findById(operator.profileId)
      .select("+verificationDocumentIds")
      .lean()
      .exec();

    const rejected = await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [patientDocumentId.toHexString()],
        },
      },
    );
    expectError(rejected, 400, "VALIDATION_ERROR");
    expect(rejected.text).not.toContain(patientDocumentId.toHexString());
    expect(rejected.text).not.toContain("SENTINEL-STORAGE-KEY");

    const afterRejection = await OperatorProfile.findById(operator.profileId)
      .select("+verificationDocumentIds")
      .lean()
      .exec();
    expect(afterRejection?.verificationStatus).toBe("pending");
    expect(afterRejection?.verifiedAt).toBeUndefined();
    expect(afterRejection?.verifiedBy).toBeUndefined();
    expect(afterRejection?.verificationDocumentIds).toEqual([]);
    expect(afterRejection?.updatedAt).toEqual(before?.updatedAt);
    expect(await AuditLog.countDocuments({}).exec()).toBe(0);

    const verificationDocumentId = await createVerificationDocument({
      operatorId: operator.userId,
    });
    const approved = await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [verificationDocumentId.toHexString()],
        },
      },
    );
    expect(approved.status).toBe(200);
    expect(approved.text).not.toContain(verificationDocumentId.toHexString());
    expect(approved.text).not.toContain("SENTINEL-VERIFICATION-STORAGE");

    const afterApproval = await OperatorProfile.findById(operator.profileId)
      .select("+verificationDocumentIds")
      .lean()
      .exec();
    expect(afterApproval?.verificationStatus).toBe("verified");
    expect(afterApproval?.verifiedBy?.toString()).toBe(admin.id.toString());
    expect(afterApproval?.verifiedAt).toBeInstanceOf(Date);
    expect(afterApproval?.verificationDocumentIds.map(String)).toEqual([
      verificationDocumentId.toHexString(),
    ]);
    expect(
      await AuditLog.countDocuments({
        action: "operator.verification.approved",
      }).exec(),
    ).toBe(1);

    const ownProfile = await request("GET", "/api/v1/operators/me", {
      token: operator.token,
    });
    expect(ownProfile.status).toBe(200);
    expect(ownProfile.text).not.toContain(verificationDocumentId.toHexString());
    expect(ownProfile.text).not.toContain("SENTINEL-VERIFICATION-STORAGE");
  });

  it("suspends and reactivates with discovery visibility and account enforcement", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const clinicId = await createClinic({ departmentId });
    const operator = await createOperator({
      departmentId,
      clinicIds: [clinicId],
      verificationStatus: "verified",
    });
    const operatorPath = `/api/v1/operators/${operator.userId.toHexString()}`;

    expect((await request("GET", operatorPath)).status).toBe(200);

    const suspended = await request(
      "POST",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/suspend`,
      { token: admin.token, body: { reason: "Synthetic policy review" } },
    );
    expect(suspended.status).toBe(200);
    expect(
      (await User.findById(operator.userId).lean().exec())?.status,
    ).toBe("suspended");
    const operatorSessions = await RefreshSession.find({
      userId: operator.userId,
    })
      .lean()
      .exec();
    expect(operatorSessions.length).toBeGreaterThan(0);
    expect(
      operatorSessions.every((session) => session.revokedAt instanceof Date),
    ).toBe(true);
    expectError(
      await request("GET", operatorPath),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request("GET", "/api/v1/operators/me", {
        token: operator.token,
      }),
      403,
      "AUTH_ACCOUNT_SUSPENDED",
    );

    const reactivated = await request(
      "POST",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/reactivate`,
      { token: admin.token, body: {} },
    );
    expect(reactivated.status).toBe(200);
    expect((await request("GET", operatorPath)).status).toBe(200);

    // Reactivation restores the account but not a rejected verification.
    await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
      {
        token: admin.token,
        body: { decision: "rejected", reason: "Synthetic revocation" },
      },
    );
    expectError(
      await request("GET", operatorPath),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expect(
      (await request("GET", "/api/v1/operators/me", {
        token: operator.token,
      })).status,
    ).toBe(200);
    expectError(
      await request("GET", "/api/v1/operators/me/public-profile", {
        token: operator.token,
      }),
      403,
      "OPERATOR_NOT_VERIFIED",
    );
  });

  it("does not commit a verification decision when its audit entry is invalid", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({ departmentId });
    const before = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();

    await expect(
      operatorRepository.recordVerificationDecision({
        userId: operator.userId.toHexString(),
        expectedStatus: "pending",
        nextStatus: "verified",
        verifiedAt: new Date(),
        verifiedBy: admin.id.toHexString(),
        audit: {
          actorType: "user",
          actorId: admin.id.toHexString(),
          actorRole: "admin",
          // Exceeds the AuditLog action max length, so the audit insert fails.
          action: "x".repeat(101),
          entityType: "OperatorProfile",
          entityId: operator.profileId.toHexString(),
          redactedSummary: "Synthetic invalid audit",
        },
      }),
    ).rejects.toThrow();

    const after = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(after?.verificationStatus).toBe(before?.verificationStatus);
    expect(after?.verifiedAt).toBeUndefined();
    expect(after?.verifiedBy).toBeUndefined();
    expect(after?.updatedAt).toEqual(before?.updatedAt);
    expect(await AuditLog.countDocuments({}).exec()).toBe(0);
  });

  it("does not commit an account status change when its audit entry is invalid", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({ departmentId });
    const before = await User.findById(operator.userId).lean().exec();

    await expect(
      operatorRepository.recordAccountStatusChange({
        userId: operator.userId.toHexString(),
        expectedStatus: "active",
        nextStatus: "suspended",
        audit: {
          actorType: "user",
          actorId: admin.id.toHexString(),
          actorRole: "admin",
          // Exceeds the AuditLog action max length, so the audit insert fails.
          action: "x".repeat(101),
          entityType: "User",
          entityId: operator.userId.toHexString(),
          redactedSummary: "Synthetic invalid account audit",
        },
      }),
    ).rejects.toThrow();

    const after = await User.findById(operator.userId).lean().exec();
    expect(after?.status).toBe("active");
    expect(after?.updatedAt).toEqual(before?.updatedAt);
    expect(await AuditLog.countDocuments({}).exec()).toBe(0);
    expect(
      (await request("GET", "/api/v1/operators/me", {
        token: operator.token,
      })).status,
    ).toBe(200);
  });

  it("persists a rejection reason and resubmits a rejected application to pending", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({ departmentId });

    const rejected = await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
      {
        token: admin.token,
        body: {
          decision: "rejected",
          reason: "Synthetic unreadable license",
        },
      },
    );
    expect(rejected.status).toBe(200);

    const rejectedProfile = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(rejectedProfile?.verificationStatus).toBe("rejected");
    expect(rejectedProfile?.verificationRejectionReason).toBe(
      "Synthetic unreadable license",
    );

    const resubmitted = await request(
      "POST",
      "/api/v1/operators/me/verification/resubmit",
      { token: operator.token, body: {} },
    );
    expect(resubmitted.status).toBe(200);

    const pendingProfile = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(pendingProfile?.verificationStatus).toBe("pending");
    expect(pendingProfile?.verificationRejectionReason).toBeUndefined();
    expect(pendingProfile?.verifiedAt).toBeUndefined();
    expect(pendingProfile?.verifiedBy).toBeUndefined();
    expect(pendingProfile?.verificationSubmittedAt).toBeInstanceOf(Date);

    const audits = await AuditLog.find({ entityType: "OperatorProfile" })
      .sort({ createdAt: 1, _id: 1 })
      .lean()
      .exec();
    expect(audits.map((entry) => entry.action)).toEqual([
      "operator.verification.rejected",
      "operator.verification.resubmitted",
    ]);
  });

  it("preserves decision evidence and blocks deletion of reviewed credentials", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({ departmentId });
    const licenseId = await createVerificationDocument({
      operatorId: operator.userId,
    });

    const approved = await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
      {
        token: admin.token,
        body: {
          decision: "verified",
          verificationDocumentIds: [licenseId.toHexString()],
        },
      },
    );
    expect(approved.status).toBe(200);

    const approvedProfile = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(approvedProfile?.verificationEvidenceHistory).toHaveLength(1);
    expect(
      approvedProfile?.verificationEvidenceHistory[0]?.documentIds.map(
        String,
      ),
    ).toEqual([licenseId.toHexString()]);

    // A later rejection with different evidence replaces the current profile
    // reference, but the append-only history still keeps the approved license.
    const secondLicenseId = await createVerificationDocument({
      operatorId: operator.userId,
    });
    const rejected = await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
      {
        token: admin.token,
        body: {
          decision: "rejected",
          reason: "Synthetic re-review",
          verificationDocumentIds: [secondLicenseId.toHexString()],
        },
      },
    );
    expect(rejected.status).toBe(200);

    const unreferencedId = await createVerificationDocument({
      operatorId: operator.userId,
    });
    expect(
      (
        await request(
          "DELETE",
          `/api/v1/operators/me/verification-documents/${unreferencedId.toHexString()}`,
          { token: operator.token },
        )
      ).status,
    ).toBe(200);

    expectError(
      await request(
        "DELETE",
        `/api/v1/operators/me/verification-documents/${licenseId.toHexString()}`,
        { token: operator.token },
      ),
      409,
      "VERIFICATION_DOCUMENT_IN_USE",
    );

    const after = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    expect(
      after?.verificationEvidenceHistory[0]?.documentIds.map(String),
    ).toEqual([licenseId.toHexString()]);
  });

  it("serializes an approval decision against a concurrent document deletion", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({ departmentId });
    const licenseId = await createVerificationDocument({
      operatorId: operator.userId,
    });

    const [approval, deletion] = await Promise.all([
      request(
        "PATCH",
        `/api/v1/admin/operators/${operator.userId.toHexString()}/verification`,
        {
          token: admin.token,
          body: {
            decision: "verified",
            verificationDocumentIds: [licenseId.toHexString()],
          },
        },
      ),
      request(
        "DELETE",
        `/api/v1/operators/me/verification-documents/${licenseId.toHexString()}`,
        { token: operator.token },
      ),
    ]);

    // Exactly one operation wins; the loser observes the committed state and
    // fails with a client error (validation, conflict, or in-use).
    const statuses = [approval.status, deletion.status];
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect([400, 409]).toContain(statuses.find((status) => status !== 200));

    const profile = await OperatorProfile.findById(operator.profileId)
      .lean()
      .exec();
    const document = await VerificationDocument.findById(licenseId)
      .lean()
      .exec();
    if (approval.status === 200) {
      expect(profile?.verificationStatus).toBe("verified");
      expect(document?.deletedAt).toBeUndefined();
    } else {
      expect(profile?.verificationStatus).toBe("pending");
      expect(document?.deletedAt).toBeInstanceOf(Date);
    }
  });

  it("persists provenance and admin directory history, gates real discovery, and invalidates on claim changes", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({
      departmentId,
      verificationStatus: "verified",
    });
    const sourceReferences = [
      {
        field: "name",
        claimKey: `Synthetic Operator ${sequence}`,
        sourceType: "hospital_website",
        sourceUrl: "https://hospital.example.test/doctors/profile",
        checkedAt: "2026-12-01T10:00:00Z",
        pageLocator: "Doctor profile heading",
      },
      {
        field: "departmentId",
        claimKey: departmentId.toHexString(),
        sourceType: "hospital_website",
        sourceUrl: "https://hospital.example.test/doctors/profile/specialty",
        checkedAt: "2026-12-01T10:00:00Z",
        pageLocator: "Specialty section",
      },
    ];

    const submittedIds: string[] = [];
    for (const source of sourceReferences) {
      const submitted = await request("POST", "/api/v1/operators/me/provenance", {
        token: operator.token,
        body: source,
      });
      expect(submitted.status).toBe(201);
      const payload = submitted.body as {
        data: { profile: { profileProvenance: Array<{ id: string }> } };
      };
      submittedIds.push(payload.data.profile.profileProvenance.at(-1)!.id);
    }

    for (const sourceId of submittedIds) {
      const accepted = await request(
        "PATCH",
        `/api/v1/admin/operators/${operator.userId.toHexString()}/provenance/${sourceId}`,
        {
          token: admin.token,
          body: { decision: "accepted", reason: "Compared to current institutional source." },
        },
      );
      expect(accepted.status).toBe(200);
    }

    const directoryApproval = await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/directory-review`,
      {
        token: admin.token,
        body: {
          decision: "approved",
          duplicateCheckCompleted: false,
          reason: "No possible duplicate was returned; source claims reviewed.",
        },
      },
    );
    expect(directoryApproval.status).toBe(200);

    const persisted = await OperatorProfile.findById(operator.profileId)
      .select("+profileProvenance +directoryReviewHistory +directoryReviewedBy +directoryReviewReason")
      .lean()
      .exec();
    expect(persisted?.directoryRecordType).toBe("real");
    expect(persisted?.directoryReviewStatus).toBe("approved");
    expect(persisted?.directoryReviewedBy?.toString()).toBe(admin.id.toString());
    expect(persisted?.directoryReviewHistory).toHaveLength(1);
    expect(persisted?.profileProvenance).toHaveLength(2);
    expect(persisted?.profileProvenance?.every((source) => source.reviewStatus === "accepted")).toBe(true);
    expect(persisted?.profileProvenance?.every((source) => source.reviewHistory.length === 1)).toBe(true);
    expect(persisted?.bmdcConfirmationStatus).toBe("not_submitted");

    const visible = await request("GET", "/api/v1/operators?limit=50");
    expect(visible.status).toBe(200);
    expect(visible.text).toContain(operator.userId.toHexString());
    expect(visible.text).toContain('"directoryRecordType":"real"');
    expect(visible.text).not.toContain("hospital.example.test");

    const accountForNoOp = await User.findById(operator.userId).lean().exec();
    if (!accountForNoOp) {
      throw new Error("Expected seeded operator account.");
    }
    const noOp = await request("PATCH", "/api/v1/operators/me", {
      token: operator.token,
      body: {
        name: accountForNoOp.name,
        departmentId: departmentId.toHexString(),
        qualifications: persisted?.qualifications ?? [],
        specialtyDepartmentIds: [],
      },
    });
    expect(noOp.status).toBe(200);
    const afterNoOp = await OperatorProfile.findById(operator.profileId)
      .select("+profileProvenance +directoryReviewHistory +directoryReviewedBy +directoryReviewReason")
      .lean()
      .exec();
    expect(afterNoOp?.directoryRecordType).toBe("real");
    expect(afterNoOp?.directoryReviewStatus).toBe("approved");
    expect(afterNoOp?.directoryApprovalExpiresAt).toEqual(
      persisted?.directoryApprovalExpiresAt,
    );
    expect(afterNoOp?.directoryReviewedAt).toEqual(persisted?.directoryReviewedAt);
    expect(afterNoOp?.directoryReviewedBy).toEqual(persisted?.directoryReviewedBy);
    expect(afterNoOp?.directoryReviewReason).toBe(
      persisted?.directoryReviewReason,
    );
    expect(afterNoOp?.directoryReviewHistory).toEqual(
      persisted?.directoryReviewHistory,
    );
    expect(afterNoOp?.profileProvenance).toEqual(persisted?.profileProvenance);
    const stillVisible = await request("GET", "/api/v1/operators?limit=50");
    expect(stillVisible.status).toBe(200);
    expect(stillVisible.text).toContain(operator.userId.toHexString());

    const changed = await request("PATCH", "/api/v1/operators/me", {
      token: operator.token,
      body: { professionalTitle: "Consultant" },
    });
    expect(changed.status).toBe(200);
    const afterChange = await OperatorProfile.findById(operator.profileId)
      .select("+directoryReviewHistory +directoryReviewedBy +directoryReviewReason")
      .lean()
      .exec();
    expect(afterChange?.directoryRecordType).toBe("real");
    expect(afterChange?.directoryReviewStatus).toBe("pending");
    expect(afterChange?.directoryReviewHistory).toHaveLength(1);
    expect(afterChange?.bmdcConfirmationStatus).toBe("not_submitted");
    const hidden = await request("GET", "/api/v1/operators?limit=50");
    expect(hidden.text).not.toContain(operator.userId.toHexString());
  });

  it("invalidates an approved real directory listing when the account name changes through /auth/me", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({
      departmentId,
      verificationStatus: "verified",
    });
    const now = new Date();
    const approvalExpiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const initialApproval = {
      decision: "approved",
      decidedAt: now,
      decidedBy: admin.id,
      reason: "Initial directory approval.",
    };
    await OperatorProfile.collection.updateOne(
      { _id: operator.profileId },
      {
        $set: {
          directoryRecordType: "real",
          directoryReviewStatus: "approved",
          directoryReviewedAt: now,
          directoryReviewedBy: admin.id,
          directoryApprovalExpiresAt: approvalExpiresAt,
          directoryReviewReason: "Initial directory approval.",
          directoryReviewHistory: [initialApproval],
          bmdcRegistrationNumber: "A-12345",
          bmdcConfirmationStatus: "officially_confirmed",
          bmdcConfirmedAt: now,
          bmdcReviewHistory: [],
        },
      },
    );

    const visibleBefore = await request("GET", "/api/v1/operators?limit=50");
    expect(visibleBefore.status).toBe(200);
    expect(visibleBefore.text).toContain(operator.userId.toHexString());

    const renamed = await request("PATCH", "/api/v1/auth/me", {
      token: operator.token,
      body: { name: "Dr Synthetic Renamed" },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({
      success: true,
      data: {
        user: {
          id: operator.userId.toHexString(),
          name: "Dr Synthetic Renamed",
        },
      },
    });

    const persisted = await OperatorProfile.collection.findOne({
      _id: operator.profileId,
    });
    expect(persisted?.directoryRecordType).toBe("real");
    expect(persisted?.directoryReviewStatus).toBe("pending");
    expect(persisted?.directoryReviewedAt).toBeUndefined();
    expect(persisted?.directoryReviewedBy).toBeUndefined();
    expect(persisted?.directoryApprovalExpiresAt).toBeUndefined();
    expect(persisted?.directoryReviewReason).toBeUndefined();
    expect(persisted?.directoryReviewHistory).toEqual([initialApproval]);
    expect(persisted?.bmdcRegistrationNumber).toBe("A-12345");
    expect(persisted?.bmdcConfirmationStatus).toBe("officially_confirmed");
    expect(persisted?.bmdcConfirmedAt).toEqual(now);

    const hidden = await request("GET", "/api/v1/operators?limit=50");
    expect(hidden.status).toBe(200);
    expect(hidden.text).not.toContain(operator.userId.toHexString());
  });

  it("allows admin approval of a raw legacy profile missing directory status and type fields", async () => {
    const admin = await createAdmin();
    const departmentId = await createDepartment();
    const operator = await createOperator({
      departmentId,
      verificationStatus: "verified",
    });
    const account = await User.findById(operator.userId).lean().exec();
    if (!account) {
      throw new Error("Expected seeded operator account.");
    }

    await OperatorProfile.collection.updateOne(
      { _id: operator.profileId },
      {
        $unset: {
          directoryRecordType: "",
          directoryReviewStatus: "",
          directoryReviewHistory: "",
        },
      },
    );

    const checkedAt = new Date().toISOString();
    const sourceReferences = [
      {
        field: "name",
        claimKey: account.name,
        sourceType: "hospital_website",
        sourceUrl: "https://hospital.example.test/doctors/legacy-name",
        checkedAt,
        pageLocator: "Doctor profile heading",
      },
      {
        field: "departmentId",
        claimKey: departmentId.toHexString(),
        sourceType: "hospital_website",
        sourceUrl: "https://hospital.example.test/doctors/legacy-specialty",
        checkedAt,
        pageLocator: "Specialty section",
      },
    ];
    const sourceIds: string[] = [];
    for (const source of sourceReferences) {
      const submitted = await request("POST", "/api/v1/operators/me/provenance", {
        token: operator.token,
        body: source,
      });
      expect(submitted.status).toBe(201);
      const payload = submitted.body as {
        data: { profile: { profileProvenance: Array<{ id: string }> } };
      };
      sourceIds.push(payload.data.profile.profileProvenance.at(-1)!.id);
    }
    for (const sourceId of sourceIds) {
      const accepted = await request(
        "PATCH",
        `/api/v1/admin/operators/${operator.userId.toHexString()}/provenance/${sourceId}`,
        {
          token: admin.token,
          body: {
            decision: "accepted",
            reason: "Compared to current institutional source.",
          },
        },
      );
      expect(accepted.status).toBe(200);
    }

    const legacyDetail = await request(
      "GET",
      `/api/v1/admin/operators/${operator.userId.toHexString()}`,
      { token: admin.token },
    );
    expect(legacyDetail.status).toBe(200);
    expect(legacyDetail.body).toMatchObject({
      success: true,
      data: {
        operator: {
          directoryRecordType: "demo",
          directoryReviewStatus: "not_required",
          directoryReadiness: { ready: true },
        },
      },
    });

    const approval = await request(
      "PATCH",
      `/api/v1/admin/operators/${operator.userId.toHexString()}/directory-review`,
      {
        token: admin.token,
        body: {
          decision: "approved",
          duplicateCheckCompleted: false,
          reason: "Legacy profile claims have current accepted sources.",
        },
      },
    );
    expect(approval.status).toBe(200);
    expect(approval.body).toMatchObject({
      success: true,
      data: {
        operator: {
          directoryRecordType: "real",
          directoryReviewStatus: "approved",
        },
      },
    });

    const persisted = await OperatorProfile.collection.findOne({
      _id: operator.profileId,
    });
    expect(persisted?.directoryRecordType).toBe("real");
    expect(persisted?.directoryReviewStatus).toBe("approved");
    expect(persisted?.directoryReviewHistory).toHaveLength(1);
    expect(persisted?.directoryReviewHistory?.[0]?.decision).toBe("approved");
    expect(persisted?.bmdcConfirmationStatus).toBe("not_submitted");
  });
});
