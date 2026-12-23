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
import { AvailabilityRule } from "../src/models/AvailabilityRule.model.js";
import { Clinic } from "../src/models/Clinic.model.js";
import { Department } from "../src/models/Department.model.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { RefreshSession } from "../src/models/RefreshSession.model.js";
import { ScheduleLock } from "../src/models/ScheduleLock.model.js";
import type {
  AccountStatus,
  VerificationStatus,
} from "../src/models/shared/enums.js";
import { Slot } from "../src/models/Slot.model.js";
import { User } from "../src/models/User.model.js";
import { createMongooseSchedulingRepository } from "../src/scheduling/mongooseSchedulingRepository.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { SchedulingService } from "../src/scheduling/schedulingService.js";
import { AppError } from "../src/utils/appError.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";

const TEST_DB_NAME = "caresync_scheduling_integration_test";
const LOCAL_HOST = "127.0.0.1";
const PASSWORD = "Synthetic-Password1!";
const NOW = new Date("2026-08-01T10:00:00.000Z");
const MONDAY_0900 = "2026-08-03T03:00:00.000Z";
const MONDAY_0930 = "2026-08-03T03:30:00.000Z";

interface HttpResult {
  status: number;
  body: unknown;
  text: string;
}

let replSet: MongoMemoryReplSet | undefined;
let httpServer: Server | undefined;
let baseUrl = "";
let expectedMongoPort = 0;
let sequence = 0;
let passwordHash = "";
let currentNow = NOW;

function now(): Date {
  return currentNow;
}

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
      "Refusing to run scheduling integration test outside the isolated in-memory MongoDB test database.",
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
    AvailabilityRule.deleteMany({}),
    Slot.deleteMany({}),
    ScheduleLock.deleteMany({}),
    AuditLog.deleteMany({}),
    RefreshSession.deleteMany({}),
  ]);
  currentNow = NOW;
  sequence = 0;
}

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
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

  // Explicit index creation: schemas ship with autoIndex disabled, so the
  // integration test builds the declared indexes before exercising the
  // uniqueness/lease guarantees that depend on them.
  await Promise.all([
    ScheduleLock.createIndexes(),
    Slot.createIndexes(),
    AvailabilityRule.createIndexes(),
    AuditLog.createIndexes(),
    User.createIndexes(),
    OperatorProfile.createIndexes(),
    Clinic.createIndexes(),
    Department.createIndexes(),
  ]);

  const appSchedulingRepository = createMongooseSchedulingRepository();
  const appLockService = new ScheduleLockService({
    repository: appSchedulingRepository,
    now,
  });
  const appSchedulingService = new SchedulingService({
    repository: appSchedulingRepository,
    lockService: appLockService,
    now,
  });
  const app = createApp({
    config: makeTestAuthConfig(),
    schedulingRepository: appSchedulingRepository,
    scheduleLockService: appLockService,
    schedulingService: appSchedulingService,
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

async function createDepartment(): Promise<Types.ObjectId> {
  const next = ++sequence;
  const department = await Department.create({
    name: `Synthetic Department ${next}`,
    slug: `synthetic-department-${next}`,
  });
  return department._id;
}

async function createClinic(input: {
  departmentId: Types.ObjectId;
  verificationStatus?: VerificationStatus;
}): Promise<Types.ObjectId> {
  const next = ++sequence;
  const verificationStatus = input.verificationStatus ?? "verified";
  const clinic = await Clinic.create({
    name: `Synthetic Clinic ${next}`,
    slug: `synthetic-clinic-${next}`,
    address: `${next} Synthetic Road`,
    city: "Dhaka",
    location: { type: "Point", coordinates: [90.4125, 23.8103] },
    departmentIds: [input.departmentId],
    amenities: [],
    verificationStatus,
    verificationDocumentIds: [],
    ...(verificationStatus === "verified"
      ? { verifiedAt: NOW, verifiedBy: new Types.ObjectId() }
      : {}),
  });
  return clinic._id;
}

async function createOperator(input: {
  departmentId: Types.ObjectId;
  clinicIds: Types.ObjectId[];
  verificationStatus?: VerificationStatus;
  status?: AccountStatus;
}): Promise<{ userId: Types.ObjectId; email: string }> {
  const next = ++sequence;
  const email = `operator-${next}@example.test`;
  const user = await User.create({
    name: `Synthetic Operator ${next}`,
    email,
    passwordHash,
    role: "operator",
    status: input.status ?? "active",
    emailVerified: true,
  });
  const verificationStatus = input.verificationStatus ?? "verified";
  await OperatorProfile.create({
    userId: user._id,
    licenseNumber: `SYNTHETIC-LIC-${next}`,
    qualifications: [],
    departmentId: input.departmentId,
    clinicIds: input.clinicIds,
    verificationStatus,
    verificationDocumentIds: [],
    ...(verificationStatus === "verified"
      ? { verifiedAt: NOW, verifiedBy: new Types.ObjectId() }
      : {}),
  });
  return { userId: user._id, email };
}

async function login(email: string): Promise<string> {
  const result = await request("POST", "/api/v1/auth/login", {
    body: { email, password: PASSWORD },
  });
  expect(result.status).toBe(200);
  const body = result.body as { data: { accessToken: string } };
  return body.data.accessToken;
}

function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<AppError> {
  return promise.then(
    () => {
      throw new Error("Expected the operation to reject.");
    },
    (caught: unknown) => {
      expect(caught).toBeInstanceOf(AppError);
      const error = caught as AppError;
      expect(error.statusCode).toBe(statusCode);
      expect(error.code).toBe(code);
      return error;
    },
  );
}

function buildServices() {
  const repository = createMongooseSchedulingRepository();
  const lockService = new ScheduleLockService({ repository, now });
  const service = new SchedulingService({
    repository,
    lockService,
    now,
  });
  return { repository, lockService, service };
}

describe("scheduling Mongoose integration (replica set)", () => {
  it("serves the full operator schedule workflow over HTTP with Mongoose repositories", async () => {
    const departmentId = await createDepartment();
    const clinicId = await createClinic({ departmentId });
    const operator = await createOperator({
      departmentId,
      clinicIds: [clinicId],
    });
    const token = await login(operator.email);

    const createRule = await request(
      "POST",
      "/api/v1/operators/me/availability-rules",
      {
        token,
        body: {
          clinicId: clinicId.toHexString(),
          dayOfWeek: 1,
          startMinute: 540,
          endMinute: 720,
          slotDurationMinutes: 30,
          mode: "online",
        },
      },
    );
    expect(createRule.status).toBe(201);
    const ruleId = (
      createRule.body as { data: { rule: { id: string } } }
    ).data.rule.id;

    const createSlot = await request("POST", "/api/v1/operators/me/slots", {
      token,
      body: {
        availabilityRuleId: ruleId,
        startsAt: MONDAY_0900,
        endsAt: MONDAY_0930,
        feePoisha: 150_050,
      },
    });
    expect(createSlot.status).toBe(201);
    expect(createSlot.text).not.toMatch(/ownerToken|SENTINEL/);
    const slot = (
      createSlot.body as {
        data: {
          slot: {
            id: string;
            startsAt: string;
            endsAt: string;
            startsAtDhaka: string;
            feePoisha: number;
            fee: { amount: string };
          };
        };
      }
    ).data.slot;
    expect(slot).toMatchObject({
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      startsAtDhaka: "2026-08-03T09:00:00+06:00",
      feePoisha: 150_050,
      fee: { amount: "1,500.50" },
    });

    const storedSlot = await Slot.findById(slot.id).exec();
    expect(storedSlot?.startsAt.toISOString()).toBe(MONDAY_0900);
    expect(storedSlot?.endsAt.toISOString()).toBe(MONDAY_0930);
    expect(storedSlot?.feePoisha).toBe(150_050);
    expect(Number.isInteger(storedSlot?.feePoisha)).toBe(true);

    const audits = await AuditLog.find({}).exec();
    expect(audits.map((audit) => audit.action).sort()).toEqual([
      "availability_rule.created",
      "slot.created",
    ]);
    const slotAudit = audits.find((audit) => audit.action === "slot.created");
    expect(slotAudit?.entityId.toString()).toBe(slot.id);

    const publicList = await request("GET", "/api/v1/slots?date=2026-08-03");
    expect(publicList.status).toBe(200);
    const publicItems = (
      publicList.body as {
        data: { items: Array<{ id: string; feePoisha: number }> };
      }
    ).data.items;
    expect(publicItems).toHaveLength(1);
    expect(publicItems[0]).toMatchObject({
      id: slot.id,
      feePoisha: 150_050,
    });

    const repriced = await request(
      "PATCH",
      `/api/v1/operators/me/slots/${slot.id}`,
      { token, body: { feePoisha: 175_000 } },
    );
    expect(repriced.status).toBe(200);
    const afterReprice = await request("GET", "/api/v1/slots");
    const repricedItems = (
      afterReprice.body as {
        data: { items: Array<{ id: string; feePoisha: number }> };
      }
    ).data.items;
    expect(repricedItems[0]).toMatchObject({
      id: slot.id,
      feePoisha: 175_000,
    });
    expect(await AuditLog.countDocuments({}).exec()).toBe(3);
  });

  it("pairs rule/slot mutations with audit logs and hides foreign ownership", async () => {
    const departmentId = await createDepartment();
    const clinicId = await createClinic({ departmentId });
    const operator = await createOperator({
      departmentId,
      clinicIds: [clinicId],
    });
    const other = await createOperator({
      departmentId,
      clinicIds: [clinicId],
    });
    const { repository, service } = buildServices();
    const operatorId = operator.userId.toHexString();
    const otherId = other.userId.toHexString();

    const rule = await service.createAvailabilityRule(operatorId, {
      clinicId: clinicId.toHexString(),
      dayOfWeek: 1,
      startMinute: 540,
      endMinute: 720,
      slotDurationMinutes: 30,
      mode: "online",
    });

    await expectAppError(
      service.updateAvailabilityRule(otherId, rule.id, { endMinute: 780 }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expect(
      repository.updateAvailabilityRule({
        ruleId: rule.id,
        operatorId: otherId,
        patch: { endMinute: 780 },
        audit: {
          actorType: "user",
          actorId: otherId,
          actorRole: "operator",
          action: "availability_rule.updated",
          entityType: "AvailabilityRule",
          entityId: rule.id,
          redactedSummary: "Synthetic foreign update attempt",
        },
      }),
    ).resolves.toBeNull();
    expect(await AuditLog.countDocuments({}).exec()).toBe(1);

    const updated = await service.updateAvailabilityRule(
      operatorId,
      rule.id,
      { endMinute: 780 },
    );
    expect(updated.endMinute).toBe(780);

    const slot = await service.createSlot(operatorId, {
      availabilityRuleId: rule.id,
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      feePoisha: 120_000,
    });
    expect((await Slot.findById(slot.id).exec())?.status).toBe("available");

    const repriced = await service.updateSlot(operatorId, slot.id, {
      feePoisha: 130_000,
    });
    expect(repriced.feePoisha).toBe(130_000);
    const cancelled = await service.updateSlotStatus(operatorId, slot.id, {
      status: "cancelled",
    });
    expect(cancelled.status).toBe("cancelled");

    const audits = await AuditLog.find({}).exec();
    expect(audits.map((audit) => audit.action).sort()).toEqual(
      [
        "availability_rule.created",
        "availability_rule.updated",
        "slot.created",
        "slot.fee_updated",
        "slot.status_changed",
      ].sort(),
    );
    const slotAudits = audits.filter((audit) => audit.entityType === "Slot");
    expect(slotAudits).toHaveLength(3);
    expect(
      slotAudits.every((audit) => audit.entityId.toString() === slot.id),
    ).toBe(true);
  });

  it("reschedules and deletes slots with overlap protection and audit pairing", async () => {
    const departmentId = await createDepartment();
    const clinicId = await createClinic({ departmentId });
    const operator = await createOperator({
      departmentId,
      clinicIds: [clinicId],
    });
    const { service } = buildServices();
    const operatorId = operator.userId.toHexString();
    const rule = await service.createAvailabilityRule(operatorId, {
      clinicId: clinicId.toHexString(),
      dayOfWeek: 1,
      startMinute: 540,
      endMinute: 720,
      slotDurationMinutes: 30,
      mode: "online",
    });
    const first = await service.createSlot(operatorId, {
      availabilityRuleId: rule.id,
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      feePoisha: 120_000,
    });
    const second = await service.createSlot(operatorId, {
      availabilityRuleId: rule.id,
      startsAt: MONDAY_0930,
      endsAt: "2026-08-03T04:00:00.000Z",
      feePoisha: 120_000,
    });

    await expectAppError(
      service.updateSlot(operatorId, first.id, {
        startsAt: MONDAY_0930,
        endsAt: "2026-08-03T04:00:00.000Z",
      }),
      409,
      "SLOT_OVERLAP",
    );

    const rescheduled = await service.updateSlot(operatorId, first.id, {
      startsAt: "2026-08-03T04:00:00.000Z",
      endsAt: "2026-08-03T04:30:00.000Z",
    });
    expect(rescheduled.startsAt).toBe("2026-08-03T04:00:00.000Z");
    expect(rescheduled.endsAt).toBe("2026-08-03T04:30:00.000Z");

    const modeChanged = await service.updateSlot(operatorId, first.id, {
      mode: "in_person",
    });
    expect(modeChanged.mode).toBe("in_person");

    await Slot.updateOne({ _id: second.id }, { $set: { status: "held" } });
    await expectAppError(
      service.deleteSlot(operatorId, second.id),
      409,
      "SLOT_NOT_MODIFIABLE",
    );

    const deleted = await service.deleteSlot(operatorId, first.id);
    expect(deleted.id).toBe(first.id);
    expect(await Slot.findById(first.id).exec()).toBeNull();

    const slotAudits = await AuditLog.find({ entityId: first.id })
      .sort({ createdAt: 1, _id: 1 })
      .exec();
    expect(slotAudits.map((audit) => audit.action)).toEqual([
      "slot.created",
      "slot.rescheduled",
      "slot.mode_updated",
      "slot.deleted",
    ]);
  });

  it("rolls back the resource when audit persistence fails inside the transaction", async () => {
    const departmentId = await createDepartment();
    const clinicId = await createClinic({ departmentId });
    const operator = await createOperator({
      departmentId,
      clinicIds: [clinicId],
    });
    const { repository } = buildServices();
    const operatorId = operator.userId.toHexString();
    const clinicHex = clinicId.toHexString();

    await expect(
      repository.createAvailabilityRule({
        operatorId,
        clinicId: clinicHex,
        departmentId: departmentId.toHexString(),
        dayOfWeek: 1,
        startMinute: 540,
        endMinute: 720,
        timezone: "Asia/Dhaka",
        slotDurationMinutes: 30,
        mode: "online",
        active: true,
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action: "x".repeat(101),
          entityType: "AvailabilityRule",
          redactedSummary: "Synthetic invalid audit",
        },
      }),
    ).rejects.toThrow();
    expect(await AvailabilityRule.countDocuments({}).exec()).toBe(0);
    expect(await AuditLog.countDocuments({}).exec()).toBe(0);

    await expect(
      repository.createSlot({
        operatorId,
        clinicId: clinicHex,
        departmentId: departmentId.toHexString(),
        availabilityRuleId: new Types.ObjectId().toHexString(),
        startsAt: new Date(MONDAY_0900),
        endsAt: new Date(MONDAY_0930),
        mode: "online",
        feePoisha: 150_000,
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action: "s".repeat(101),
          entityType: "Slot",
          redactedSummary: "Synthetic invalid audit",
        },
      }),
    ).rejects.toThrow();
    expect(await Slot.countDocuments({}).exec()).toBe(0);
    expect(await AuditLog.countDocuments({}).exec()).toBe(0);
  });

  it("prevents overlaps sequentially and serializes concurrent operator mutations with ScheduleLock", async () => {
    const departmentId = await createDepartment();
    const clinicId = await createClinic({ departmentId });
    const operator = await createOperator({
      departmentId,
      clinicIds: [clinicId],
    });
    const { lockService, service } = buildServices();
    const operatorId = operator.userId.toHexString();

    const onlineRule = await service.createAvailabilityRule(operatorId, {
      clinicId: clinicId.toHexString(),
      dayOfWeek: 1,
      startMinute: 540,
      endMinute: 720,
      slotDurationMinutes: 30,
      mode: "online",
    });
    const inPersonRule = await service.createAvailabilityRule(operatorId, {
      clinicId: clinicId.toHexString(),
      dayOfWeek: 1,
      startMinute: 555,
      endMinute: 735,
      slotDurationMinutes: 30,
      mode: "in_person",
    });

    const first = await service.createSlot(operatorId, {
      availabilityRuleId: inPersonRule.id,
      startsAt: "2026-08-03T03:15:00.000Z",
      endsAt: "2026-08-03T03:45:00.000Z",
      feePoisha: 150_000,
    });
    expect(first.status).toBe("available");

    // While another scheduling mutation holds the operator lease, competing
    // service calls fail busy (409) instead of racing the overlap query.
    const heldLease = await lockService.acquireLease(operatorId);
    const blocked = await Promise.allSettled([
      service.createSlot(operatorId, {
        availabilityRuleId: inPersonRule.id,
        startsAt: "2026-08-03T03:45:00.000Z",
        endsAt: "2026-08-03T04:15:00.000Z",
        feePoisha: 150_000,
      }),
      service.createSlot(operatorId, {
        availabilityRuleId: inPersonRule.id,
        startsAt: "2026-08-03T04:15:00.000Z",
        endsAt: "2026-08-03T04:45:00.000Z",
        feePoisha: 150_000,
      }),
    ]);
    for (const result of blocked) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(AppError);
        expect((result.reason as AppError).code).toBe("SCHEDULE_LOCK_BUSY");
      }
    }
    expect(await Slot.countDocuments({}).exec()).toBe(1);
    await lockService.releaseLease(operatorId, heldLease.ownerToken);

    // Once the lease is released, the serialized work succeeds; slots touching
    // at boundaries are allowed.
    await service.createSlot(operatorId, {
      availabilityRuleId: inPersonRule.id,
      startsAt: "2026-08-03T03:45:00.000Z",
      endsAt: "2026-08-03T04:15:00.000Z",
      feePoisha: 150_000,
    });
    await service.createSlot(operatorId, {
      availabilityRuleId: inPersonRule.id,
      startsAt: "2026-08-03T04:15:00.000Z",
      endsAt: "2026-08-03T04:45:00.000Z",
      feePoisha: 150_000,
    });

    // Overlap is rejected after serialization even across rules/modes: the
    // online 09:30-10:00 local slot overlaps the in-person 09:15-09:45 slot.
    await expectAppError(
      service.createSlot(operatorId, {
        availabilityRuleId: onlineRule.id,
        startsAt: "2026-08-03T03:30:00.000Z",
        endsAt: "2026-08-03T04:00:00.000Z",
        feePoisha: 150_000,
      }),
      409,
      "SLOT_OVERLAP",
    );

    // Lock state has been released after all operations.
    const lock = await lockService.getLockState(operatorId);
    expect(lock?.active).toBe(false);
    expect(await Slot.countDocuments({}).exec()).toBe(3);
  });

  it("grants one atomic ScheduleLock lease across concurrent clients and retains one lock record", async () => {
    const departmentId = await createDepartment();
    const clinicId = await createClinic({ departmentId });
    const operator = await createOperator({
      departmentId,
      clinicIds: [clinicId],
    });
    const { lockService } = buildServices();
    const operatorId = operator.userId.toHexString();

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => lockService.acquireLease(operatorId)),
    );
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(4);
    for (const result of rejected) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(AppError);
        expect((result.reason as AppError).code).toBe("SCHEDULE_LOCK_BUSY");
      }
    }
    expect(await ScheduleLock.countDocuments({}).exec()).toBe(1);
    if (fulfilled[0]?.status !== "fulfilled") {
      throw new Error("Expected a fulfilled lease.");
    }
    const lease = fulfilled[0].value;

    // The persisted owner token is excluded from normal queries.
    const plain = await ScheduleLock.findOne({
      operatorId: new Types.ObjectId(operatorId),
    })
      .lean()
      .exec();
    expect(plain).not.toBeNull();
    expect((plain as Record<string, unknown>).ownerToken).toBeUndefined();

    await expectAppError(
      lockService.renewLease(operatorId, "00000000-0000-4000-8000-000000000000"),
      409,
      "SCHEDULE_LOCK_NOT_OWNED",
    );
    currentNow = new Date(lease.expiresAt.getTime() + 1);
    const renewedExpired = lockService.renewLease(operatorId, lease.ownerToken);
    await expectAppError(
      renewedExpired,
      409,
      "SCHEDULE_LOCK_NOT_OWNED",
    );
    const takeover = await lockService.acquireLease(operatorId);
    expect(takeover.ownerToken).not.toBe(lease.ownerToken);
    await expectAppError(
      lockService.releaseLease(operatorId, lease.ownerToken),
      409,
      "SCHEDULE_LOCK_NOT_OWNED",
    );
    await lockService.releaseLease(operatorId, takeover.ownerToken);
    expect(await ScheduleLock.countDocuments({}).exec()).toBe(1);
    const state = await lockService.getLockState(operatorId);
    expect(state).toMatchObject({ active: false });
  });

  it("filters public slot discovery by visibility and Dhaka date boundaries in MongoDB", async () => {
    const departmentId = await createDepartment();
    const verifiedClinicId = await createClinic({
      departmentId,
      verificationStatus: "verified",
    });
    const pendingClinicId = await createClinic({
      departmentId,
      verificationStatus: "pending",
    });
    const unassociatedClinicId = await createClinic({
      departmentId,
      verificationStatus: "verified",
    });
    const operator = await createOperator({
      departmentId,
      clinicIds: [verifiedClinicId, pendingClinicId],
    });
    const pendingOperator = await createOperator({
      departmentId,
      clinicIds: [verifiedClinicId],
      verificationStatus: "pending",
    });
    const suspendedOperator = await createOperator({
      departmentId,
      clinicIds: [verifiedClinicId],
      status: "suspended",
    });
    const { service } = buildServices();
    const operatorId = operator.userId.toHexString();

    // Monday 09:00-12:00 online and Monday 23:00-24:00 / Tuesday 00:00-01:00
    // rules so Dhaka-boundary slots can be generated through the service.
    const morningRule = await service.createAvailabilityRule(operatorId, {
      clinicId: verifiedClinicId.toHexString(),
      dayOfWeek: 1,
      startMinute: 540,
      endMinute: 720,
      slotDurationMinutes: 30,
      mode: "online",
    });
    const eveningRule = await service.createAvailabilityRule(operatorId, {
      clinicId: verifiedClinicId.toHexString(),
      dayOfWeek: 1,
      startMinute: 1380,
      endMinute: 1440,
      slotDurationMinutes: 30,
      mode: "online",
    });
    const tuesdayRule = await service.createAvailabilityRule(operatorId, {
      clinicId: verifiedClinicId.toHexString(),
      dayOfWeek: 2,
      startMinute: 0,
      endMinute: 60,
      slotDurationMinutes: 30,
      mode: "online",
    });

    const visible = await service.createSlot(operatorId, {
      availabilityRuleId: morningRule.id,
      startsAt: "2026-08-03T03:00:00.000Z",
      endsAt: "2026-08-03T03:30:00.000Z",
      feePoisha: 150_000,
    });
    // Monday 23:30 Dhaka = 2026-08-03T17:30Z.
    const mondayLate = await service.createSlot(operatorId, {
      availabilityRuleId: eveningRule.id,
      startsAt: "2026-08-03T17:30:00.000Z",
      endsAt: "2026-08-03T18:00:00.000Z",
      feePoisha: 160_000,
    });
    // Tuesday 00:00 Dhaka = 2026-08-03T18:00Z.
    const tuesdayEarly = await service.createSlot(operatorId, {
      availabilityRuleId: tuesdayRule.id,
      startsAt: "2026-08-03T18:00:00.000Z",
      endsAt: "2026-08-03T18:30:00.000Z",
      feePoisha: 170_000,
    });
    const cancelled = await service.createSlot(operatorId, {
      availabilityRuleId: tuesdayRule.id,
      startsAt: "2026-08-03T18:30:00.000Z",
      endsAt: "2026-08-03T19:00:00.000Z",
      feePoisha: 180_000,
    });
    await service.updateSlotStatus(operatorId, cancelled.id, {
      status: "cancelled",
    });

    // Persisted slots that should stay hidden: pending clinic, pending
    // operator, suspended operator.
    const template = await Slot.findById(visible.id).lean().exec();
    if (!template) {
      throw new Error("Expected visible slot.");
    }
    const { _id: _omitId, ...templateFields } = template;
    void _omitId;
    const unassociatedSlot = await Slot.create({
      ...templateFields,
      clinicId: unassociatedClinicId,
      startsAt: new Date("2026-08-03T05:30:00.000Z"),
      endsAt: new Date("2026-08-03T06:00:00.000Z"),
    });
    await Slot.create([
      {
        ...templateFields,
        clinicId: pendingClinicId,
        startsAt: new Date("2026-08-03T04:00:00.000Z"),
        endsAt: new Date("2026-08-03T04:30:00.000Z"),
      },
      {
        ...templateFields,
        operatorId: pendingOperator.userId,
        startsAt: new Date("2026-08-03T04:30:00.000Z"),
        endsAt: new Date("2026-08-03T05:00:00.000Z"),
      },
      {
        ...templateFields,
        operatorId: suspendedOperator.userId,
        startsAt: new Date("2026-08-03T05:00:00.000Z"),
        endsAt: new Date("2026-08-03T05:30:00.000Z"),
      },
    ]);

    const all = await service.listPublicSlots({ page: "1", limit: "20" });
    expect(all.items.map((slot) => slot.id)).toEqual([
      visible.id,
      mondayLate.id,
      tuesdayEarly.id,
    ]);
    expect(all.pagination.totalItems).toBe(3);
    // Verified clinic, but not associated with the operator: hidden.
    expect(all.items.map((slot) => slot.id)).not.toContain(
      unassociatedSlot._id.toString(),
    );
    await expectAppError(
      service.getPublicSlot(unassociatedSlot._id.toString()),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const aug3 = await service.listPublicSlots({ date: "2026-08-03" });
    expect(aug3.items.map((slot) => slot.id)).toEqual([
      visible.id,
      mondayLate.id,
    ]);
    const aug4 = await service.listPublicSlots({ date: "2026-08-04" });
    expect(aug4.items.map((slot) => slot.id)).toEqual([tuesdayEarly.id]);

    const detail = await service.getPublicSlot(tuesdayEarly.id);
    expect(detail.startsAtDhaka).toBe("2026-08-04T00:00:00+06:00");
    await expectAppError(
      service.getPublicSlot(cancelled.id),
      404,
      "RESOURCE_NOT_FOUND",
    );

    // Associating the clinic makes the persisted slot publicly visible.
    await OperatorProfile.updateOne(
      { userId: operator.userId },
      { $addToSet: { clinicIds: unassociatedClinicId } },
    ).exec();
    const afterAssociation = await service.listPublicSlots({
      clinicId: unassociatedClinicId.toHexString(),
    });
    expect(afterAssociation.items.map((slot) => slot.id)).toEqual([
      unassociatedSlot._id.toString(),
    ]);
    expect(
      (await service.getPublicSlot(unassociatedSlot._id.toString())).id,
    ).toBe(unassociatedSlot._id.toString());
  });
});
