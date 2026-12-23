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
import { Payment } from "../src/models/Payment.model.js";
import { PaymentRecovery } from "../src/models/PaymentRecovery.model.js";
import { RefreshSession } from "../src/models/RefreshSession.model.js";
import { ScheduleLock } from "../src/models/ScheduleLock.model.js";
import { Slot } from "../src/models/Slot.model.js";
import { User } from "../src/models/User.model.js";
import { createMongoosePaymentRecoveryRepository } from "../src/payments/mongoosePaymentRecoveryRepository.js";
import { createMongoosePaymentRepository } from "../src/payments/mongoosePaymentRepository.js";
import { PaymentService } from "../src/payments/paymentService.js";
import { createMongooseSchedulingRepository } from "../src/scheduling/mongooseSchedulingRepository.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { SchedulingService } from "../src/scheduling/schedulingService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { FakeStripeGateway } from "./helpers/fakeStripeGateway.js";

const TEST_DB_NAME = "caresync_payments_integration_test";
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
      "Refusing to run payment integration test outside the isolated in-memory MongoDB test database.",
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
    Payment.deleteMany({}),
    PaymentRecovery.deleteMany({}),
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
  paymentRepository: ReturnType<typeof createMongoosePaymentRepository>;
  lockService: ScheduleLockService;
  schedulingService: SchedulingService;
  appointmentService: AppointmentService;
  paymentService: PaymentService;
  gateway: FakeStripeGateway;
}

function buildServices(): TestServices {
  const schedulingRepository = createMongooseSchedulingRepository();
  const appointmentRepository = createMongooseAppointmentRepository();
  const paymentRepository = createMongoosePaymentRepository();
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
  const gateway = new FakeStripeGateway();
  const paymentService = new PaymentService({
    repository: paymentRepository,
    appointmentRepository,
    appointmentService,
    gateway,
    recoveries: createMongoosePaymentRecoveryRepository(),
    now,
  });
  return {
    schedulingRepository,
    appointmentRepository,
    paymentRepository,
    lockService,
    schedulingService,
    appointmentService,
    paymentService,
    gateway,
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
    Payment.createIndexes(),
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
    paymentRepository: services.paymentRepository,
    paymentService: services.paymentService,
    paymentGateway: services.gateway,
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
    rawBody?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<HttpResult> {
  const encodedBody =
    options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(encodedBody !== undefined
        ? { "content-type": "application/json" }
        : {}),
      ...(options.headers ?? {}),
    },
    ...(encodedBody !== undefined ? { body: encodedBody } : {}),
  });
  const text = await response.text();
  const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: response.status, body, text };
}

async function deliverStripeWebhook(
  tranId: string,
  options: Parameters<FakeStripeGateway["buildWebhook"]>[1] = {},
): Promise<HttpResult> {
  const signed = services.gateway.buildWebhook(tranId, options);
  return request("POST", "/api/v1/payments/stripe/webhook", {
    rawBody: signed.payload,
    headers: { "stripe-signature": signed.signature },
  });
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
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
    verificationStatus: "verified",
    verificationDocumentIds: [],
    verifiedAt: NOW,
    verifiedBy: new Types.ObjectId(),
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
    feePoisha: input.feePoisha ?? 150_050,
  });
  return { ruleId: rule.id, slotId: slot.id };
}

async function bookOnline(
  token: string,
  slotId: string,
  idempotencyKey?: string,
): Promise<Record<string, unknown>> {
  const booked = await request("POST", "/api/v1/appointments", {
    token,
    body: { slotId, paymentMethod: "stripe" },
    ...(idempotencyKey
      ? { headers: { "idempotency-key": idempotencyKey } }
      : {}),
  });
  expect(booked.status).toBe(201);
  return dataOf<{ appointment: Record<string, unknown> }>(booked).appointment;
}

async function initiatePayment(
  token: string,
  appointmentId: string,
  idempotencyKey?: string,
): Promise<{
  payment: {
    id: string;
    tranId: string;
    status: string;
    stripeCheckoutSessionId?: string;
  };
  checkout: { provider: string; redirectUrl: string; sessionId?: string };
}> {
  const initiated = await request("POST", "/api/v1/payments/initiate", {
    token,
    body: { appointmentId },
    ...(idempotencyKey
      ? { headers: { "idempotency-key": idempotencyKey } }
      : {}),
  });
  expect(initiated.status).toBe(201);
  return dataOf(initiated);
}

describe("payment Mongoose integration (replica set)", () => {
  it("persists initiation, verified IPN confirmation, duplicate idempotency, and audit records", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const patient = await createPatient();
    const token = await login(patient.email);
    const { slotId } = await createRuleAndSlot(operator.userId.toHexString(), base);
    const appointment = await bookOnline(token, slotId, "db-book-pay-1");
    const initiated = await initiatePayment(
      token,
      String(appointment.id),
      "db-pay-init-1",
    );
    expect(initiated.payment).toMatchObject({
      status: "pending",
      appointmentId: appointment.id,
      stripeCheckoutSessionId: `cs_test_${initiated.payment.tranId}`,
    });
    expect(initiated.checkout.provider).toBe("stripe");
    expect(initiated.checkout.sessionId).toBe(
      `cs_test_${initiated.payment.tranId}`,
    );
    expect(await Payment.countDocuments({}).exec()).toBe(1);
    expect(
      await IdempotencyRecord.countDocuments({ scope: "payment.initiate" }).exec(),
    ).toBe(1);

    currentNow = new Date(NOW.getTime() + 60_000);
    services.gateway.setOutcome(initiated.payment.tranId, {
      status: "paid",
      paidAt: currentNow,
    });
    const ipn = await deliverStripeWebhook(initiated.payment.tranId);
    expect(ipn.status).toBe(200);
    expect(ipn.text).not.toMatch(
      /ownerToken|SENTINEL|client_secret|sk_test|whsec/i,
    );
    const result = dataOf<{
      outcome: string;
      payment: {
        id: string;
        status: string;
        paidAt?: string;
        stripePaymentIntentId?: string;
      };
      appointment: { id: string; status: string };
    }>(ipn);
    expect(result).toMatchObject({
      outcome: "confirmed",
      payment: {
        id: initiated.payment.id,
        status: "paid",
        stripePaymentIntentId: `pi_test_${initiated.payment.tranId}`,
      },
      appointment: { id: appointment.id, status: "confirmed" },
    });
    expect(result.payment.paidAt).toBe(currentNow.toISOString());

    const storedPayment = await Payment.findById(initiated.payment.id).exec();
    expect(storedPayment?.status).toBe("paid");
    expect(storedPayment?.amountPoisha).toBe(150_050);
    expect(storedPayment?.currency).toBe("BDT");
    expect(storedPayment?.method).toBe("stripe");
    expect(storedPayment?.tranId).toBe(initiated.payment.tranId);
    expect(storedPayment?.stripeCheckoutSessionId).toBe(
      `cs_test_${initiated.payment.tranId}`,
    );
    expect(storedPayment?.stripePaymentIntentId).toBe(
      `pi_test_${initiated.payment.tranId}`,
    );
    expect((await Appointment.findById(appointment.id).exec())?.status).toBe(
      "confirmed",
    );
    expect((await Slot.findById(slotId).exec())?.status).toBe("booked");

    const duplicate = await deliverStripeWebhook(initiated.payment.tranId);
    expect(duplicate.status).toBe(200);
    expect(dataOf<{ outcome: string }>(duplicate).outcome).toBe("confirmed");
    expect(await Payment.countDocuments({}).exec()).toBe(1);
    expect(
      await AuditLog.countDocuments({ action: "payment.paid" }).exec(),
    ).toBe(1);
    expect(
      await AuditLog.countDocuments({ action: "appointment.confirmed" }).exec(),
    ).toBe(1);
    const actions = (await AuditLog.find({}).exec()).map((audit) => audit.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "payment.initiated",
        "payment.paid",
        "appointment.confirmed",
      ]),
    );
  });

  it("rejects tampered provider verification data and leaves the payment pending", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const patient = await createPatient();
    const token = await login(patient.email);
    const { slotId } = await createRuleAndSlot(operator.userId.toHexString(), base);
    const appointment = await bookOnline(token, slotId);
    const initiated = await initiatePayment(token, String(appointment.id));
    services.gateway.setOutcome(initiated.payment.tranId, {
      status: "paid",
      paidAt: NOW,
    });
    services.gateway.tamperVerification(initiated.payment.tranId, {
      amountPoisha: 1,
      currency: "USD",
      bookingReference: "tampered-booking",
      transactionId: "tampered-transaction",
    });

    const ipn = await deliverStripeWebhook(initiated.payment.tranId);
    expect(ipn.status).toBe(400);
    expect(ipn.body).toMatchObject({
      success: false,
      error: { code: "PAYMENT_VERIFICATION_FAILED" },
    });
    expect((await Payment.findById(initiated.payment.id).exec())?.status).toBe(
      "pending",
    );
    expect((await Appointment.findById(appointment.id).exec())?.status).toBe(
      "pending",
    );
    expect(
      await AuditLog.countDocuments({
        action: "payment.verification_rejected",
      }).exec(),
    ).toBe(1);
    expect(await AuditLog.countDocuments({ action: "payment.paid" }).exec()).toBe(
      0,
    );
  });

  it("records failed payments, ignores a later paid callback for that transaction, and permits a fresh attempt", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const patient = await createPatient();
    const token = await login(patient.email);
    const { slotId } = await createRuleAndSlot(operator.userId.toHexString(), base);
    const appointment = await bookOnline(token, slotId);
    const first = await initiatePayment(token, String(appointment.id));
    services.gateway.setOutcome(first.payment.tranId, {
      status: "failed",
      failureCode: "synthetic_declined",
    });
    const failed = await deliverStripeWebhook(first.payment.tranId);
    expect(failed.status).toBe(200);
    expect(dataOf<{ outcome: string }>(failed).outcome).toBe("failed");
    expect((await Payment.findById(first.payment.id).exec())?.status).toBe(
      "failed",
    );

    services.gateway.setOutcome(first.payment.tranId, {
      status: "paid",
      paidAt: NOW,
    });
    const late = await deliverStripeWebhook(first.payment.tranId);
    expect(late.status).toBe(200);
    expect(dataOf<{ outcome: string }>(late).outcome).toBe(
      "ignored_terminal_state",
    );
    expect((await Payment.findById(first.payment.id).exec())?.status).toBe(
      "failed",
    );
    expect((await Appointment.findById(appointment.id).exec())?.status).toBe(
      "pending",
    );
    expect(
      await PaymentRecovery.countDocuments({
        reason: "paid_after_terminal_state",
      }).exec(),
    ).toBe(1);

    const second = await initiatePayment(token, String(appointment.id));
    expect(second.payment.id).not.toBe(first.payment.id);
    services.gateway.setOutcome(second.payment.tranId, {
      status: "paid",
      paidAt: NOW,
    });
    const confirmed = await deliverStripeWebhook(second.payment.tranId);
    expect(confirmed.status).toBe(200);
    expect(dataOf<{ outcome: string }>(confirmed).outcome).toBe("confirmed");
    expect((await Appointment.findById(appointment.id).exec())?.status).toBe(
      "confirmed",
    );
  });

  it("serializes concurrent online initiations to one pending payment", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const patient = await createPatient();
    const token = await login(patient.email);
    const { slotId } = await createRuleAndSlot(operator.userId.toHexString(), base);
    const appointment = await bookOnline(token, slotId);

    const [first, second] = await Promise.all([
      request("POST", "/api/v1/payments/initiate", {
        token,
        body: { appointmentId: String(appointment.id) },
      }),
      request("POST", "/api/v1/payments/initiate", {
        token,
        body: { appointmentId: String(appointment.id) },
      }),
    ]);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const firstId = dataOf<{ payment: { id: string } }>(first).payment.id;
    const secondId = dataOf<{ payment: { id: string } }>(second).payment.id;
    expect(firstId).toBe(secondId);

    const stored = await Payment.find({
      appointmentId: new Types.ObjectId(String(appointment.id)),
      status: "pending",
    }).exec();
    expect(stored).toHaveLength(1);
  });

  it("records a late payment without reviving an expired hold", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const patient = await createPatient();
    const token = await login(patient.email);
    const { slotId } = await createRuleAndSlot(operator.userId.toHexString(), base);
    const appointment = await bookOnline(token, slotId);
    const initiated = await initiatePayment(token, String(appointment.id));
    const holdExpiry = new Date(NOW.getTime() + 10 * 60 * 1000);
    currentNow = holdExpiry;
    services.gateway.setOutcome(initiated.payment.tranId, {
      status: "paid",
      paidAt: holdExpiry,
    });

    const ipn = await deliverStripeWebhook(initiated.payment.tranId);
    expect(ipn.status).toBe(200);
    const result = dataOf<{
      outcome: string;
      confirmationReason?: string;
      payment: { status: string };
      appointment: null;
    }>(ipn);
    expect(result).toMatchObject({
      outcome: "paid_booking_not_confirmed",
      confirmationReason: "APPOINTMENT_HOLD_EXPIRED",
      payment: { status: "paid" },
      appointment: null,
    });
    const storedAppointment = await Appointment.findById(appointment.id).exec();
    expect(storedAppointment?.status).toBe("cancelled");
    expect(storedAppointment?.cancellationReason).toBe(
      "Online booking hold expired",
    );
    expect((await Slot.findById(slotId).exec())?.status).toBe("available");
    expect(
      await AuditLog.countDocuments({
        action: "payment.booking_confirmation_failed",
      }).exec(),
    ).toBe(1);
    expect(
      await AuditLog.countDocuments({ action: "appointment.hold_expired" }).exec(),
    ).toBe(1);
    const recovery = await PaymentRecovery.findOne({
      paymentId: initiated.payment.id,
    })
      .lean()
      .exec();
    expect(recovery).toMatchObject({
      reason: "late_paid_booking_not_confirmed",
      status: "open",
      amountPoisha: initiated.payment.amountPoisha,
      appointmentId: new Types.ObjectId(appointment.id),
    });

    const duplicate = await deliverStripeWebhook(initiated.payment.tranId);
    expect(duplicate.status).toBe(200);
    expect(dataOf<{ outcome: string }>(duplicate).outcome).toBe(
      "paid_booking_not_confirmed",
    );
    expect((await Appointment.findById(appointment.id).exec())?.status).toBe(
      "cancelled",
    );
    expect(
      await PaymentRecovery.countDocuments({
        reason: "late_paid_booking_not_confirmed",
      }).exec(),
    ).toBe(1);
  });

  it("rolls back payment creation when the paired audit insert fails", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const patient = await createPatient();
    const token = await login(patient.email);
    const { slotId } = await createRuleAndSlot(operator.userId.toHexString(), base);
    const appointment = await bookOnline(token, slotId);

    await expect(
      services.paymentRepository.initiatePayment({
        appointmentId: String(appointment.id),
        patientId: patient.userId.toHexString(),
        operatorId: operator.userId.toHexString(),
        amountPoisha: 150_050,
        currency: "BDT",
        method: "sslcommerz",
        tranId: "MNROLLBACKTESTTRANSACTION",
        now: currentNow,
        audit: {
          actorType: "user",
          actorId: patient.userId.toHexString(),
          actorRole: "patient",
          action: "x".repeat(101),
          entityType: "Payment",
          redactedSummary: "Synthetic invalid audit",
        },
      }),
    ).rejects.toThrow();
    expect(await Payment.countDocuments({}).exec()).toBe(0);
    expect((await Appointment.findById(appointment.id).exec())?.status).toBe(
      "pending",
    );
  });

  it("records Pay-at-Clinic collections with transactional audit, idempotency, and ownership", async () => {
    const base = await seedBase();
    const operator = await createOperator(base);
    const patient = await createPatient();
    const patientToken = await login(patient.email);
    const operatorToken = await login(operator.email);
    const { slotId } = await createRuleAndSlot(operator.userId.toHexString(), base);

    const booked = await request("POST", "/api/v1/appointments", {
      token: patientToken,
      body: { slotId, paymentMethod: "pay_at_clinic" },
    });
    expect(booked.status).toBe(201);
    const appointment = dataOf<{ appointment: { id: string; bookingType: string } }>(
      booked,
    ).appointment;
    expect(appointment.bookingType).toBe("pay_at_clinic");

    // A paired audit insert failure must roll back the payment and idempotency record.
    await expect(
      services.paymentRepository.collectPayAtClinicPayment({
        appointmentId: appointment.id,
        patientId: patient.userId.toHexString(),
        operatorId: operator.userId.toHexString(),
        amountPoisha: 150_050,
        currency: "BDT",
        now: currentNow,
        audit: {
          actorType: "user",
          actorId: operator.userId.toHexString(),
          actorRole: "operator",
          action: "x".repeat(101),
          entityType: "Payment",
          redactedSummary: "Synthetic invalid audit",
        },
      }),
    ).rejects.toThrow();
    expect(await Payment.countDocuments({}).exec()).toBe(0);
    expect(
      await IdempotencyRecord.countDocuments({ scope: "payment.pay_at_clinic" }).exec(),
    ).toBe(0);

    const path = `/api/v1/operators/me/appointments/${appointment.id}/pay-at-clinic`;
    const collected = await request("POST", path, { token: operatorToken });
    expect(collected.status).toBe(201);
    const result = dataOf<{
      payment: {
        id: string;
        appointmentId: string;
        amountPoisha: number;
        currency: string;
        method: string;
        status: string;
        paidAt: string;
      };
      collected: boolean;
    }>(collected);
    expect(result.collected).toBe(true);
    expect(result.payment).toMatchObject({
      appointmentId: appointment.id,
      amountPoisha: 150_050,
      currency: "BDT",
      method: "pay_at_clinic",
      status: "paid",
      paidAt: NOW.toISOString(),
    });

    const stored = await Payment.findById(result.payment.id).exec();
    expect(stored?.method).toBe("pay_at_clinic");
    expect(stored?.status).toBe("paid");
    expect(stored?.tranId).toBeUndefined();
    expect(stored?.amountPoisha).toBe(150_050);
    expect(stored?.currency).toBe("BDT");
    expect(
      await IdempotencyRecord.countDocuments({ scope: "payment.pay_at_clinic" }).exec(),
    ).toBe(1);
    expect(
      await AuditLog.countDocuments({
        action: "payment.pay_at_clinic_collected",
      }).exec(),
    ).toBe(1);

    const concurrent = await Promise.all([
      request("POST", path, { token: operatorToken }),
      request("POST", path, { token: operatorToken }),
    ]);
    for (const replay of concurrent) {
      expect(replay.status).toBe(200);
      const replayData = dataOf<{ payment: { id: string }; collected: boolean }>(
        replay,
      );
      expect(replayData.collected).toBe(false);
      expect(replayData.payment.id).toBe(result.payment.id);
    }
    expect(await Payment.countDocuments({}).exec()).toBe(1);
    expect(
      await AuditLog.countDocuments({
        action: "payment.pay_at_clinic_collected",
      }).exec(),
    ).toBe(1);
    // Collection does not change the Pay-at-Clinic appointment lifecycle.
    expect((await Appointment.findById(appointment.id).exec())?.status).toBe(
      "pending",
    );

    const payments = await request(
      "GET",
      `/api/v1/payments/appointments/${appointment.id}`,
      { token: patientToken },
    );
    expect(payments.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string; method: string }> }>(payments).items,
    ).toEqual([
      expect.objectContaining({ id: result.payment.id, method: "pay_at_clinic" }),
    ]);

    // Another active operator cannot see or collect for this appointment.
    const otherOperator = await createOperator(base);
    const otherToken = await login(otherOperator.email);
    const forbidden = await request("POST", path, { token: otherToken });
    expect(forbidden.status).toBe(404);
  });
});
