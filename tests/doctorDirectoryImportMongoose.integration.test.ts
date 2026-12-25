import type { Server } from "node:http";
import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { hashPassword } from "../src/auth/password.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import {
  DoctorDirectoryCandidate,
  DoctorDirectoryImport,
  DoctorDirectoryImportService,
} from "../src/doctorDirectoryImport/doctorDirectoryImport.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { RefreshSession } from "../src/models/RefreshSession.model.js";
import { User } from "../src/models/User.model.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";

const DB_NAME = "caresync_doctor_directory_import_integration_test";
const LOCAL_HOST = "127.0.0.1";
const ADMIN_PASSWORD = "Synthetic-Admin1!";
const header = "full_name,bmdc_registration_number,qualifications,specialties,hospital_or_clinic,division,district,city,upazila,address,contact,data_source,source_reference,bmdc_evidence_references,last_verified_date";
const csvRow = (name: string, number: string) => `${name},${number},MBBS,Medicine,Clinic,dhaka,dhaka,Dhaka,Gazipur Sadar,Address,,Authorized test source,https://example.test/doctor,https://bmdc.example.test/record,2026-01-02`;
const csv = (...rows: string[]) => `${header}\n${rows.join("\n")}`;

let replSet: MongoMemoryReplSet | undefined;
let server: Server | undefined;
let baseUrl = "";
let expectedPort = 0;
let adminToken = "";
let patientToken = "";
let adminId = "";
const service = new DoctorDirectoryImportService();

function assertIsolatedDatabase() {
  if (!replSet || mongoose.connection.readyState !== 1 ||
      mongoose.connection.name !== DB_NAME || mongoose.connection.host !== LOCAL_HOST ||
      mongoose.connection.port !== expectedPort) {
    throw new Error("Refusing to run outside isolated in-memory doctor import database.");
  }
}

async function request(method: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() as {
    success?: boolean;
    data: Record<string, unknown>;
  } };
}

async function login(email: string, password: string) {
  const result = await request("POST", "/api/v1/auth/login", undefined, { email, password });
  expect(result.status).toBe(200);
  return (result.body.data as { accessToken: string }).accessToken;
}

beforeAll(async () => {
  const repl = await MongoMemoryReplSet.create({
    replSet: { count: 1, dbName: DB_NAME, storageEngine: "wiredTiger" },
  });
  replSet = repl;
  expectedPort = repl.servers[0]?.instanceInfo?.port ?? 0;
  await connectDatabase(repl.getUri(DB_NAME));
  assertIsolatedDatabase();
  await Promise.all([DoctorDirectoryCandidate.init(), DoctorDirectoryImport.init()]);
  const passwordHash = await hashPassword(ADMIN_PASSWORD);
  const admin = await User.create({
    name: "Synthetic import admin", email: "doctor-import-admin@example.test",
    passwordHash, role: "admin", status: "active", emailVerified: true,
  });
  adminId = String(admin._id);
  await User.create({
    name: "Synthetic admin", email: "doctor-import-patient@example.test",
    passwordHash, role: "patient", status: "active", emailVerified: true,
  });
  const app = createApp({ config: makeTestAuthConfig(), authRateLimit: { limit: 10000, windowMs: 60000 } });
  server = await new Promise<Server>((resolve, reject) => {
    const instance = app.listen(0, LOCAL_HOST, () => resolve(instance));
    instance.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server has no TCP address.");
  baseUrl = `http://${LOCAL_HOST}:${address.port}`;
  adminToken = await login("doctor-import-admin@example.test", ADMIN_PASSWORD);
  patientToken = await login("doctor-import-patient@example.test", ADMIN_PASSWORD);
}, 180_000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === DB_NAME &&
      mongoose.connection.host === LOCAL_HOST && mongoose.connection.port === expectedPort) {
    await mongoose.connection.dropDatabase();
  }
  await disconnectDatabase();
  await replSet?.stop();
}, 60_000);

beforeEach(async () => {
  assertIsolatedDatabase();
  await Promise.all([
    DoctorDirectoryCandidate.deleteMany({}), DoctorDirectoryImport.deleteMany({}),
    OperatorProfile.deleteMany({}), RefreshSession.deleteMany({}),
  ]);
});

describe("admin doctor directory candidate review integration", () => {
  it("enforces admin-only access and persists preview, confirmation, retry, and history", async () => {
    expect((await request("GET", "/api/v1/admin/doctor-directory-imports/candidates")).status).toBe(401);
    expect((await request("GET", "/api/v1/admin/doctor-directory-imports/candidates", patientToken)).status).toBe(403);
    expect((await request("PATCH", `/api/v1/admin/doctor-directory-imports/candidates/${new Types.ObjectId()}/decision`, patientToken, {
      decision: "approved", reason: "Patient cannot decide.",
    })).status).toBe(403);
    const preview = await request("POST", "/api/v1/admin/doctor-directory-imports/preview", adminToken, { csv: csv(csvRow("Synthetic Doctor", "TEST1001")) });
    expect(preview.status).toBe(200);
    const id = preview.body.data.importId as string;
    const confirmed = await request("POST", `/api/v1/admin/doctor-directory-imports/${id}/confirm`, adminToken, {});
    expect(confirmed.body.data.status).toBe("completed");
    const retried = await request("POST", `/api/v1/admin/doctor-directory-imports/${id}/confirm`, adminToken, {});
    expect(retried.body.data.status).toBe("completed");
    expect(await DoctorDirectoryCandidate.countDocuments({})).toBe(1);
    expect((await DoctorDirectoryCandidate.findOne({})).verificationStatus).toBe("pending");
    expect((await request("GET", "/api/v1/admin/doctor-directory-imports/history", adminToken)).body.data.history).toHaveLength(1);
    expect(await User.countDocuments({})).toBe(2);
  });

  it("flags existing BM&DC values and prevents account duplication", async () => {
    await OperatorProfile.collection.insertOne({
      _id: new Types.ObjectId(), userId: new Types.ObjectId(),
      bmdcRegistrationNumber: "TEST2002",
    });
    const preview = await service.preview(csv(csvRow("Synthetic Existing", "TEST2002")), adminId);
    expect(preview.rows[0]?.errors).toContain("BM&DC registration number already exists in the imported directory.");
    expect(await User.countDocuments({})).toBe(2);
    expect(await DoctorDirectoryCandidate.countDocuments({})).toBe(0);
  });

  it("marks duplicate candidate numbers and returns the same preview for idempotent retry", async () => {
    const source = csv(csvRow("Synthetic Duplicate", "TEST3003"));
    const first = await service.preview(source, adminId);
    const second = await service.preview(source, adminId);
    expect(second.importId).toBe(first.importId);
    expect(second.idempotent).toBe(true);
    await service.confirm(first.importId, adminId);
    const duplicate = await service.preview(csv(csvRow("Synthetic Duplicate", "TEST3003")), String(new Types.ObjectId()));
    expect(duplicate.rows[0]?.errors).toContain("BM&DC registration number already exists in the imported directory.");
  });

  it("recovers a partial batch and records candidate approval/rejection exactly once", async () => {
    const firstNumber = "TEST4004";
    const collidingNumber = "TEST4005";
    const preview = await service.preview(csv(csvRow("Synthetic A", firstNumber), csvRow("Synthetic B", collidingNumber)), adminId);
    await DoctorDirectoryCandidate.collection.insertOne({
      sourceKey: "race-created-outside-import", importId: new Types.ObjectId(), rowNumber: 1,
      fullName: "Synthetic race", bmdcRegistrationNumber: collidingNumber,
      dataSource: "test", sourceReference: "https://example.test", lastVerifiedDate: new Date(),
      verificationStatus: "pending", reviewStatus: "pending", reviewHistory: [],
    });
    const partial = await service.confirm(preview.importId, adminId);
    expect(partial.status).toBe("partial");
    expect(partial.imported).toBe(1);
    await DoctorDirectoryCandidate.deleteOne({ bmdcRegistrationNumber: collidingNumber });
    const recovered = await service.confirm(preview.importId, adminId);
    expect(recovered.status).toBe("completed");
    expect(await DoctorDirectoryCandidate.countDocuments({ bmdcRegistrationNumber: firstNumber })).toBe(1);

    const candidate = await DoctorDirectoryCandidate.findOne({ bmdcRegistrationNumber: firstNumber });
    const approved = await request("PATCH", `/api/v1/admin/doctor-directory-imports/candidates/${candidate!._id}/decision`, adminToken, {
      decision: "approved", reason: "Source and supporting reference reviewed.",
    });
    expect(approved.status).toBe(200);
    const stored = await DoctorDirectoryCandidate.findById(candidate!._id).lean();
    expect(stored?.reviewStatus).toBe("approved");
    expect(stored?.verificationStatus).toBe("pending");
    expect(stored?.reviewHistory[0]?.decidedBy.toString()).toBe(adminId);
    expect(stored?.reviewHistory[0]?.reason).toBe("Source and supporting reference reviewed.");
    expect(stored?.reviewHistory[0]?.decidedAt).toBeInstanceOf(Date);
    const conflict = await request("PATCH", `/api/v1/admin/doctor-directory-imports/candidates/${candidate!._id}/decision`, adminToken, {
      decision: "rejected", reason: "Conflicting source evidence.",
    });
    expect(conflict.status).toBe(409);
  });

  it("records a rejection without changing credential verification", async () => {
    const preview = await service.preview(csv(csvRow("Synthetic Rejected", "TEST5005")), adminId);
    await service.confirm(preview.importId, adminId);
    const candidate = await DoctorDirectoryCandidate.findOne({ bmdcRegistrationNumber: "TEST5005" });
    const response = await request("PATCH", `/api/v1/admin/doctor-directory-imports/candidates/${candidate!._id}/decision`, adminToken, {
      decision: "rejected", reason: "Source reference does not support the supplied record.",
    });
    expect(response.status).toBe(200);
    const stored = await DoctorDirectoryCandidate.findById(candidate!._id).lean();
    expect(stored?.reviewStatus).toBe("rejected");
    expect(stored?.verificationStatus).toBe("pending");
    expect(stored?.reviewHistory).toHaveLength(1);
  });
});
