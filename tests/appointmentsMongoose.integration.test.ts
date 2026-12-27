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
import { createMongooseAuditLogRepository } from "../src/audit/mongooseAuditLogRepository.js";
import { createMongooseAppointmentRepository } from "../src/appointments/mongooseAppointmentRepository.js";
import { AppointmentService } from "../src/appointments/appointmentService.js";
import { hashPassword } from "../src/auth/password.js";
import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { Appointment } from "../src/models/Appointment.model.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { AvailabilityRule } from "../src/models/AvailabilityRule.model.js";
import { Clinic } from "../src/models/Clinic.model.js";
import { Department } from "../src/models/Department.model.js";
import { IdempotencyRecord } from "../src/models/IdempotencyRecord.model.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { RefreshSession } from "../src/models/RefreshSession.model.js";
import { ScheduleLock } from "../src/models/ScheduleLock.model.js";
import { Slot } from "../src/models/Slot.model.js";
import { User } from "../src/models/User.model.js";
import { createMongooseSchedulingRepository } from "../src/scheduling/mongooseSchedulingRepository.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { SchedulingService } from "../src/scheduling/schedulingService.js";
import { AppError } from "../src/utils/appError.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";

const TEST_DB_NAME = "caresync_appointments_integration_test";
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
      "Refusing to run appointment integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

function closeHttpServer(server: Server): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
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
    Appointment.deleteMany({}),
    IdempotencyRecord.deleteMany({}),
    AuditLog.deleteMany({}),
    RefreshSession.deleteMany({}),
  ]);
  currentNow = NOW;
  sequence = 0;
}

interface TestServices {
  schedulingRepository: ReturnType<typeof createMongooseSchedulingRepository>;
  appointmentRepository: ReturnType<typeof createMongooseAppointmentRepository>;
  lockService: ScheduleLockService;
  schedulingService: SchedulingService;
  appointmentService: AppointmentService;
}

function buildServices(): TestServices {
  const schedulingRepository = createMongooseSchedulingRepository();
  const appointmentRepository = createMongooseAppointmentRepository();
  const lockService = new ScheduleLockService({
    repository: schedulingRepository,
    now,
  });
  const schedulingService = new SchedulingService({
    repository: schedulingRepository,
    lockService,
    now,
  });
  const appointmentService = new AppointmentService({
    repository: appointmentRepository,
    lockService,
    now,
  });
  return {
    schedulingRepository,
    appointmentRepository,
    lockService,
    schedulingService,
    appointmentService,
  };
}

let services: TestServices;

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

  await Promise.all([
    ScheduleLock.createIndexes(),
    Slot.createIndexes(),
    AvailabilityRule.createIndexes(),
    Appointment.createIndexes(),
    IdempotencyRecord.createIndexes(),
    AuditLog.createIndexes(),
    User.createIndexes(),
    OperatorProfile.createIndexes(),
    Clinic.createIndexes(),
    Department.createIndexes(),
  ]);

  services = buildServices();
  const app = createApp({
    config: makeTestAuthConfig(),
    schedulingRepository: services.schedulingRepository,
    scheduleLockService: services.lockService,
    schedulingService: services.schedulingService,
    appointmentRepository: services.appointmentRepository,
    appointmentService: services.appointmentService,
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
  options: {
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
      ...(options.headers ?? {}),
    },
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });
  const text = await response.text();
  const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: response.status, body, text };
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

interface SeedResult {
  departmentId: Types.ObjectId;
  clinicId: Types.ObjectId;
}

async function seedBase(): Promise<SeedResult> {
  sequence += 1;
  const department = await Department.create({
    name: `Synthetic Department ${sequence}`,
    slug: `synthetic-department-${sequence}`,
  });
  const clinic = await Clinic.create({
    name: `Synthetic Clinic ${sequence}`,
    slug: `synthetic-clinic-${sequence}`,
    address: `${sequence} Synthetic Road`,
    city: "Dhaka",
    location: { type: "Point", coordinates: [90.4125, 23.8103] },
    departmentIds: [department._id],
    amenities: [],
    verificationStatus: "verified",
    verifiedAt: NOW,
    verifiedBy: new Types.ObjectId(),
    verificationDocumentIds: [],
  });
  return { departmentId: department._id, clinicId: clinic._id };
}

async function createOperator(
  base: SeedResult,
  verificationStatus: "verified" | "pending" = "verified",
): Promise<{ userId: Types.ObjectId; email: string }> {
  sequence += 1;
  const email = `operator-${sequence}@example.test`;
  const user = await User.create({
    name: `Synthetic Operator ${sequence}`,
    email,
    passwordHash,
    role: "operator",
    status: "active",
    emailVerified: true,
  });
  await OperatorProfile.create({
    userId: user._id,
    licenseNumber: `SYNTHETIC-LIC-${sequence}`,
    qualifications: [],
    departmentId: base.departmentId,
    clinicIds: [base.clinicId],
    verificationStatus,
    verificationDocumentIds: [],
    ...(verificationStatus === "verified"
      ? { verifiedAt: NOW, verifiedBy: new Types.ObjectId() }
      : {}),
  });
  return { userId: user._id, email };
}

async function createPatient(): Promise<{ userId: Types.ObjectId; email: string }> {
  sequence += 1;
  const email = `patient-${sequence}@example.test`;
  const user = await User.create({
    name: `Synthetic Patient ${sequence}`,
    email,
    passwordHash,
    role: "patient",
    status: "active",
    emailVerified: true,
  });
  return { userId: user._id, email };
}

async function login(email: string): Promise<string> {
  const result = await request("POST", "/api/v1/auth/login", {
    body: { email, password: PASSWORD },
  });
  expect(result.status).toBe(200);
  return (result.body as { data: { accessToken: string } }).data.accessToken;
}

async function createRuleAndSlot(
  operatorId: string,
  base: SeedResult,
  input: {
    dayOfWeek?: number;
    startMinute?: number;
    endMinute?: number;
    startsAt?: string;
    endsAt?: string;
    feePoisha?: number;
  } = {},
): Promise<{ ruleId: string; slotId: string }> {
  const rule = await services.schedulingService.createAvailabilityRule(
    operatorId,
    {
      clinicId: base.clinicId.toHexString(),
      dayOfWeek: input.dayOfWeek ?? 1,
      startMinute: input.startMinute ?? 540,
      endMinute: input.endMinute ?? 720,
      slotDurationMinutes: 30,
      mode: "online",
    },
  );
  const slot = await services.schedulingService.createSlot(operatorId, {
    availabilityRuleId: rule.id,
    startsAt: input.startsAt ?? MONDAY_0900,
    endsAt: input.endsAt ?? MONDAY_0930,
    feePoisha: input.feePoisha ?? 150_000,
  });
  return { ruleId: rule.id, slotId: slot.id };
}

describe("appointment Mongoose integration (replica set)", () => {
  it.each([
    {
      name: "expired directory approval",
      reviewStatus: "approved" as const,
      expiresAt: new Date(NOW.getTime() - 1_000),
    },
    {
      name: "rejected directory approval",
      reviewStatus: "rejected" as const,
      expiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1_000),
    },
  ])(
    "rejects booking inside the transaction for $name",
    async ({ reviewStatus, expiresAt }) => {
      const base = await seedBase();
      const operator = await createOperator(base);
      const patient = await createPatient();

      const { slotId } = await createRuleAndSlot(
        operator.userId.toHexString(),
        base,
      );

      await OperatorProfile.collection.updateOne(
        { userId: operator.userId },
        {
          $set: {
            directoryRecordType: "real",
            directoryReviewStatus: reviewStatus,
            directoryApprovalExpiresAt: expiresAt,
          },
        },
      );

      const profileBefore = await OperatorProfile.findOne({
        userId: operator.userId,
      }).lean();

      const result =
        await services.appointmentRepository.createAppointment({
          patientId: patient.userId.toHexString(),
          slotId,
          paymentMethod: "pay_at_clinic",
          now: NOW,
          audit: {
            actorType: "user",
            actorId: patient.userId.toHexString(),
            actorRole: "patient",
            action: "appointment.created",
            entityType: "Appointment",
            redactedSummary: "Synthetic booking regression test",
          },
          holdExpiredAudit: {
            actorType: "system",
            action: "appointment.hold_expired",
            entityType: "Appointment",
            redactedSummary: "Synthetic hold expiry",
          },
        });

      expect(result).toEqual({ status: "slot-unavailable" });
      expect(await Appointment.countDocuments({}).exec()).toBe(0);
      expect((await Slot.findById(slotId).exec())?.status).toBe("available");

      const profileAfter = await OperatorProfile.findOne({
        userId: operator.userId,
      }).lean();

      expect(profileAfter?.bookingEligibilityVersion).toBe(
        profileBefore?.bookingEligibilityVersion,
      );
    },
  );

  it("runs the HTTP online booking and lifecycle flow with transactional persistence", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const patient = await createPatient();
    const token = await login(patient.email);

    const { slotId } = await createRuleAndSlot(
      operator.userId.toHexString(),
      base,
      { feePoisha: 150_050 },
    );

    const booked = await request("POST", "/api/v1/appointments", {
      token,
      body: { slotId, paymentMethod: "sslcommerz" },
      headers: { "idempotency-key": "integration-book-1" },
    });
    expect(booked.status).toBe(201);
    expect(booked.text).not.toMatch(/ownerToken|SENTINEL/);
    const appointment = (
      booked.body as { data: { appointment: Record<string, unknown> } }
    ).data.appointment;
    expect(appointment).toMatchObject({
      slotId,
      status: "pending",
      bookingType: "online",
      consultationFeePoisha: 150_050,
      holdExpiresAt: new Date(NOW.getTime() + 10 * 60 * 1000).toISOString(),
      startsAtDhaka: "2026-08-03T09:00:00+06:00",
    });

    const stored = await Appointment.findById(String(appointment.id)).exec();
    expect(stored?.status).toBe("pending");
    expect(stored?.consultationFeePoisha).toBe(150_050);
    const heldSlot = await Slot.findById(slotId).exec();
    expect(heldSlot?.status).toBe("held");
    expect(heldSlot?.heldUntil?.toISOString()).toBe(
      new Date(NOW.getTime() + 10 * 60 * 1000).toISOString(),
    );
    const idempotencyRecords = await IdempotencyRecord.find({}).exec();
    expect(idempotencyRecords).toHaveLength(1);

    const replay = await request("POST", "/api/v1/appointments", {
      token,
      body: { slotId, paymentMethod: "sslcommerz" },
      headers: { "idempotency-key": "integration-book-1" },
    });
    expect(replay.status).toBe(201);
    expect(
      (replay.body as { data: { appointment: { id: string } } }).data.appointment
        .id,
    ).toBe(String(appointment.id));
    expect(await Appointment.countDocuments({}).exec()).toBe(1);

    const publicList = await request("GET", "/api/v1/slots?date=2026-08-03");
    expect(
      (publicList.body as { data: { items: unknown[] } }).data.items,
    ).toHaveLength(0);

    // Verified payment confirmation happens inside the hold window.
    currentNow = new Date(NOW.getTime() + 60_000);
    const confirmed = await services.appointmentService.confirmAfterPayment(
      String(appointment.id),
    );
    expect(confirmed.status).toBe("confirmed");
    const bookedSlot = await Slot.findById(slotId).exec();
    expect(bookedSlot?.status).toBe("booked");
    expect(bookedSlot?.heldUntil).toBeUndefined();

    const operatorToken = await login(operator.email);
    const started = await request(
      "POST",
      `/api/v1/operators/me/appointments/${String(appointment.id)}/start`,
      { token: operatorToken },
    );
    expect(started.status).toBe(200);
    const marked = await request(
      "PATCH",
      `/api/v1/operators/me/appointments/${String(appointment.id)}/attendance`,
      { token: operatorToken, body: { attendance: "present" } },
    );
    expect(marked.status).toBe(200);
    const markedDoc = await Appointment.findById(String(appointment.id)).exec();
    expect(markedDoc?.attendance).toBe("present");
    expect(markedDoc?.attendanceMarkedAt).toBeInstanceOf(Date);
    expect(markedDoc?.attendanceMarkedBy?.toString()).toBe(
      operator.userId.toHexString(),
    );
    const completed = await request(
      "POST",
      `/api/v1/operators/me/appointments/${String(appointment.id)}/complete`,
      { token: operatorToken },
    );
    expect(completed.status).toBe(200);
    expect(
      (
        completed.body as {
          data: { appointment: { status: string; completedAt?: string } };
        }
      ).data.appointment,
    ).toMatchObject({ status: "completed" });
    const finalDoc = await Appointment.findById(String(appointment.id)).exec();
    expect(finalDoc?.status).toBe("completed");
    expect(finalDoc?.completedAt).toBeInstanceOf(Date);
    // Attendance is persisted independently of progress status.
    expect(finalDoc?.attendance).toBe("present");

    const audits = await AuditLog.find({}).exec();
    expect(audits.map((audit) => audit.action).sort()).toEqual(
      [
        "appointment.created",
        "appointment.confirmed",
        "appointment.started",
        "appointment.attendance_marked",
        "appointment.completed",
        "availability_rule.created",
        "slot.created",
      ].sort(),
    );
  });

  it("expires holds at the exact deadline, blocks late payment revival, and sweeps stale holds", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const firstPatient = await createPatient();
    const secondPatient = await createPatient();
    const { slotId } = await createRuleAndSlot(
      operator.userId.toHexString(),
      base,
    );

    const booking = await services.appointmentService.createAppointment(
      firstPatient.userId.toHexString(),
      { slotId, paymentMethod: "sslcommerz" },
    );
    const holdExpiry = new Date(NOW.getTime() + 10 * 60 * 1000);

    currentNow = holdExpiry;
    await expectAppError(
      services.appointmentService.confirmAfterPayment(booking.id),
      409,
      "APPOINTMENT_HOLD_EXPIRED",
    );
    const expired = await Appointment.findById(booking.id).exec();
    expect(expired?.status).toBe("cancelled");
    expect(expired?.cancellationReason).toBe("Online booking hold expired");
    expect(expired?.cancelledAt?.toISOString()).toBe(holdExpiry.toISOString());
    const releasedSlot = await Slot.findById(slotId).exec();
    expect(releasedSlot?.status).toBe("available");
    expect(releasedSlot?.heldUntil).toBeUndefined();
    const holdAudits = await AuditLog.find({
      action: "appointment.hold_expired",
    }).exec();
    expect(holdAudits).toHaveLength(1);
    expect(holdAudits[0]?.entityId.toString()).toBe(booking.id);

    // Repetition of the late confirmation cannot revive the appointment.
    await expectAppError(
      services.appointmentService.confirmAfterPayment(booking.id),
      409,
      "APPOINTMENT_HOLD_EXPIRED",
    );

    // A new patient can book the released slot, then a sweep expires that hold.
    const rebooked = await services.appointmentService.createAppointment(
      secondPatient.userId.toHexString(),
      { slotId, paymentMethod: "sslcommerz" },
    );
    expect(rebooked.id).not.toBe(booking.id);
    const secondExpiry = new Date(currentNow.getTime() + 10 * 60 * 1000);
    currentNow = secondExpiry;
    const sweep = await services.appointmentService.expireStaleHolds();
    expect(sweep).toEqual({ checked: 1, expired: 1, skipped: 0 });
    const secondDoc = await Appointment.findById(rebooked.id).exec();
    expect(secondDoc?.status).toBe("cancelled");
    expect((await Slot.findById(slotId).exec())?.status).toBe("available");
    const sweepAudit = await AuditLog.find({
      action: "appointment.hold_expired",
    }).exec();
    expect(sweepAudit).toHaveLength(2);
    expect(sweepAudit.some((audit) => audit.entityId.toString() === rebooked.id)).toBe(
      true,
    );
  });

  it("serializes concurrent bookings, rolls back on audit failure, and persists reschedules with idempotency", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const firstPatient = await createPatient();
    const secondPatient = await createPatient();
    const operatorId = operator.userId.toHexString();
    const { slotId } = await createRuleAndSlot(operatorId, base);

    // Concurrent booking attempts for the same slot: ScheduleLock lets one in.
    const concurrent = await Promise.allSettled([
      services.appointmentService.createAppointment(
        firstPatient.userId.toHexString(),
        { slotId, paymentMethod: "sslcommerz", idempotencyKey: "race-1" },
      ),
      services.appointmentService.createAppointment(
        secondPatient.userId.toHexString(),
        { slotId, paymentMethod: "pay_at_clinic", idempotencyKey: "race-2" },
      ),
    ]);
    const fulfilled = concurrent.filter((result) => result.status === "fulfilled");
    const rejected = concurrent.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0]?.status === "rejected") {
      expect(rejected[0].reason).toBeInstanceOf(AppError);
      expect([409]).toContain((rejected[0].reason as AppError).statusCode);
    }
    expect(await Appointment.countDocuments({}).exec()).toBe(1);
    const occupant = await Appointment.findOne({}).exec();
    expect(occupant).not.toBeNull();
    expect(["held", "booked"]).toContain(
      (await Slot.findById(slotId).exec())?.status,
    );

    // Replay of the winning booking (if any) returns the same appointment; a
    // fresh slot exercises rolled-back audit failure directly at the repository.
    const freshRule = await services.schedulingService.createAvailabilityRule(
      operatorId,
      {
        clinicId: base.clinicId.toHexString(),
        dayOfWeek: 1,
        startMinute: 780,
        endMinute: 900,
        slotDurationMinutes: 30,
        mode: "online",
      },
    );
    const freshSlot = await services.schedulingService.createSlot(operatorId, {
      availabilityRuleId: freshRule.id,
      startsAt: "2026-08-03T07:00:00.000Z",
      endsAt: "2026-08-03T07:30:00.000Z",
      feePoisha: 160_000,
    });
    const countBefore = await Appointment.countDocuments({}).exec();
    await expect(
      services.appointmentRepository.createAppointment({
        patientId: firstPatient.userId.toHexString(),
        slotId: freshSlot.id,
        paymentMethod: "pay_at_clinic",
        now: currentNow,
        audit: {
          actorType: "user",
          actorId: firstPatient.userId.toHexString(),
          actorRole: "patient",
          action: "x".repeat(101),
          entityType: "Appointment",
          redactedSummary: "Synthetic invalid audit",
        },
        holdExpiredAudit: {
          actorType: "system",
          action: "appointment.hold_expired",
          entityType: "Appointment",
          redactedSummary: "Synthetic hold expiry",
        },
      }),
    ).rejects.toThrow();
    expect(await Appointment.countDocuments({}).exec()).toBe(countBefore);
    expect((await Slot.findById(freshSlot.id).exec())?.status).toBe("available");

    // Reschedule a pending Pay-at-Clinic booking into another slot.
    const payAtClinic = await services.appointmentService.createAppointment(
      secondPatient.userId.toHexString(),
      { slotId: freshSlot.id, paymentMethod: "pay_at_clinic" },
    );
    const target = await services.schedulingService.createSlot(operatorId, {
      availabilityRuleId: freshRule.id,
      startsAt: "2026-08-03T07:30:00.000Z",
      endsAt: "2026-08-03T08:00:00.000Z",
      feePoisha: 175_000,
    });
    const rescheduled = await services.appointmentService.rescheduleAppointment(
      secondPatient.userId.toHexString(),
      payAtClinic.id,
      { targetSlotId: target.id, idempotencyKey: "resched-db-1" },
    );
    expect(rescheduled).toMatchObject({
      slotId: target.id,
      status: "pending",
      bookingType: "pay_at_clinic",
      consultationFeePoisha: 175_000,
      rescheduledFromAppointmentId: payAtClinic.id,
    });
    expect(
      (await Appointment.findById(payAtClinic.id).exec())?.status,
    ).toBe("cancelled");
    expect((await Slot.findById(freshSlot.id).exec())?.status).toBe("available");
    expect((await Slot.findById(target.id).exec())?.status).toBe("booked");
    expect(
      await IdempotencyRecord.countDocuments({ scope: "appointment.reschedule" }).exec(),
    ).toBe(1);

    const replay = await services.appointmentService.rescheduleAppointment(
      secondPatient.userId.toHexString(),
      payAtClinic.id,
      { targetSlotId: target.id, idempotencyKey: "resched-db-1" },
    );
    expect(replay.id).toBe(rescheduled.id);
    const thirdSlot = await services.schedulingService.createSlot(operatorId, {
      availabilityRuleId: freshRule.id,
      startsAt: "2026-08-03T08:00:00.000Z",
      endsAt: "2026-08-03T08:30:00.000Z",
      feePoisha: 165_000,
    });
    await expectAppError(
      services.appointmentService.rescheduleAppointment(
        secondPatient.userId.toHexString(),
        payAtClinic.id,
        { targetSlotId: thirdSlot.id, idempotencyKey: "resched-db-1" },
      ),
      409,
      "IDEMPOTENCY_CONFLICT",
    );

    // Ownership hiding at the persistence service.
    await expectAppError(
      services.appointmentService.getAppointmentForActor(
        firstPatient.userId.toHexString(),
        "patient",
        rescheduled.id,
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    // Operator queue is scoped to the verified operator's appointments.
    const queue = await services.appointmentService.getOperatorQueue(
      operatorId,
      { date: "2026-08-03" },
    );
    expect(queue.items.map((item) => item.id)).toContain(rescheduled.id);
    expect(queue.items.map((item) => item.id)).toContain(occupant?._id.toString());
  });

  it("supports admin oversight clinic/department filters and metadata-only audit persistence", async () => {
    const auditRepository = createMongooseAuditLogRepository();
    const adminService = new AppointmentService({
      repository: services.appointmentRepository,
      lockService: services.lockService,
      audit: auditRepository,
      now,
    });
    const adminId = new Types.ObjectId().toHexString();
    const patientId = new Types.ObjectId();
    const operatorId = new Types.ObjectId();
    const clinicOne = new Types.ObjectId();
    const clinicTwo = new Types.ObjectId();
    const departmentOne = new Types.ObjectId();
    const departmentTwo = new Types.ObjectId();
    const reason = "Synthetic persisted admin cancellation reason";

    const seed = (
      clinicId: Types.ObjectId,
      departmentId: Types.ObjectId,
      status: "confirmed" | "cancelled",
      startsAt: string,
      cancellationReason?: string,
    ) =>
      Appointment.create({
        patientId,
        operatorId,
        clinicId,
        departmentId,
        slotId: new Types.ObjectId(),
        mode: "in_person",
        status,
        attendance: "not_marked",
        startsAt: new Date(startsAt),
        endsAt: new Date(new Date(startsAt).getTime() + 30 * 60 * 1000),
        consultationFeePoisha: 150_000,
        ...(cancellationReason ? { cancellationReason } : {}),
      });

    const first = await seed(
      clinicOne,
      departmentOne,
      "confirmed",
      "2026-08-03T03:00:00.000Z",
    );
    const second = await seed(
      clinicOne,
      departmentOne,
      "cancelled",
      "2026-08-04T03:00:00.000Z",
      reason,
    );
    const third = await seed(
      clinicTwo,
      departmentTwo,
      "confirmed",
      "2026-08-05T03:00:00.000Z",
    );

    const byClinic = await adminService.listAdminAppointments(adminId, {
      clinicId: clinicOne.toHexString(),
      departmentId: departmentOne.toHexString(),
      sort: "asc",
    });
    expect(byClinic.items.map((item) => item.id)).toEqual([
      first._id.toString(),
      second._id.toString(),
    ]);
    expect(byClinic.pagination.totalItems).toBe(2);

    const confirmedInClinic = await adminService.listAdminAppointments(adminId, {
      clinicId: clinicOne.toHexString(),
      status: "confirmed",
    });
    expect(confirmedInClinic.items.map((item) => item.id)).toEqual([
      first._id.toString(),
    ]);

    const byDhakaDate = await adminService.listAdminAppointments(adminId, {
      date: "2026-08-05",
    });
    expect(byDhakaDate.items.map((item) => item.id)).toEqual([
      third._id.toString(),
    ]);

    const detail = await adminService.getAdminAppointment(
      adminId,
      third._id.toString(),
    );
    expect(detail).toMatchObject({
      id: third._id.toString(),
      patientId: patientId.toString(),
      operatorId: operatorId.toString(),
      clinicId: clinicTwo.toString(),
      departmentId: departmentTwo.toString(),
      status: "confirmed",
    });
    await expectAppError(
      adminService.getAdminAppointment(
        adminId,
        new Types.ObjectId().toHexString(),
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const audits = await AuditLog.find({
      action: { $in: ["admin.appointments_listed", "admin.appointment_viewed"] },
    })
      .sort({ action: 1 })
      .exec();
    expect(audits).toHaveLength(4);
    const viewAudit = audits.find(
      (entry) =>
        entry.action === "admin.appointment_viewed" &&
        entry.entityId.toString() === third._id.toString(),
    );
    expect(viewAudit).toBeDefined();
    expect(viewAudit?.actorId?.toString()).toBe(adminId);
    expect(viewAudit?.actorRole).toBe("admin");
    expect(viewAudit?.entityType).toBe("Appointment");
    expect(viewAudit?.redactedSummary).not.toContain(reason);
    expect(JSON.stringify(audits)).not.toContain(reason);
  });
});
