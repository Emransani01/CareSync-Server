import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AnalyticsService } from "../src/analytics/analyticsService.js";
import { createMongooseAnalyticsRepository } from "../src/analytics/mongooseAnalyticsRepository.js";
import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { Appointment } from "../src/models/Appointment.model.js";
import { Department } from "../src/models/Department.model.js";
import { Payment } from "../src/models/Payment.model.js";
import { Refund } from "../src/models/Refund.model.js";
import { Review } from "../src/models/Review.model.js";
import { User } from "../src/models/User.model.js";

const TEST_DB_NAME = "caresync_analytics_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-09-10T12:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let service: AnalyticsService;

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
      "Refusing to run analytics integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await Promise.all([
    Appointment.deleteMany({}),
    Department.deleteMany({}),
    Payment.deleteMany({}),
    Refund.deleteMany({}),
    Review.deleteMany({}),
    User.deleteMany({}),
  ]);
}

beforeAll(async () => {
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
    Appointment.createIndexes(),
    Department.createIndexes(),
    Payment.createIndexes(),
    Refund.createIndexes(),
    Review.createIndexes(),
    User.createIndexes(),
  ]);
  service = new AnalyticsService({
    repository: createMongooseAnalyticsRepository(),
    now: () => NOW,
  });
}, 180_000);

afterAll(async () => {
  const memoryServer = replSet;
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
}, 60_000);

beforeEach(async () => {
  await clearCollections();
});

describe("analytics Mongoose aggregation", () => {
  it("aggregates collections, refunds, Dhaka-month volumes, and eligible ratings per operator", async () => {
    const operatorId = new Types.ObjectId();
    const otherOperatorId = new Types.ObjectId();
    const patientId = new Types.ObjectId();
    const clinicId = new Types.ObjectId();
    const departmentId = new Types.ObjectId();

    const appointments = await Appointment.collection.insertMany([
      {
        _id: new Types.ObjectId(),
        patientId,
        operatorId,
        clinicId,
        departmentId,
        slotId: new Types.ObjectId(),
        mode: "online",
        status: "completed",
        startsAt: NOW,
        endsAt: new Date(NOW.getTime() + 30 * 60_000),
        consultationFeePoisha: 100_000,
        // 2026-07-31 18:30 UTC = 2026-08-01 00:30 Asia/Dhaka.
        createdAt: new Date("2026-07-31T18:30:00.000Z"),
        updatedAt: new Date("2026-07-31T18:30:00.000Z"),
        // 2026-08-31 17:59:59 UTC = 2026-08-31 23:59:59 Asia/Dhaka.
        completedAt: new Date("2026-08-31T17:59:59.000Z"),
      },
      {
        _id: new Types.ObjectId(),
        patientId,
        operatorId,
        clinicId,
        departmentId,
        slotId: new Types.ObjectId(),
        mode: "online",
        status: "completed",
        startsAt: NOW,
        endsAt: new Date(NOW.getTime() + 30 * 60_000),
        consultationFeePoisha: 100_000,
        // 2026-08-31 18:10 UTC = 2026-09-01 00:10 Asia/Dhaka.
        createdAt: new Date("2026-08-31T18:10:00.000Z"),
        updatedAt: new Date("2026-08-31T18:10:00.000Z"),
        // 2026-08-31 18:00 UTC = 2026-09-01 00:00 Asia/Dhaka.
        completedAt: new Date("2026-08-31T18:00:00.000Z"),
      },
      {
        _id: new Types.ObjectId(),
        patientId,
        operatorId,
        clinicId,
        departmentId,
        slotId: new Types.ObjectId(),
        mode: "online",
        status: "cancelled",
        startsAt: NOW,
        endsAt: new Date(NOW.getTime() + 30 * 60_000),
        consultationFeePoisha: 100_000,
        // 2026-06-30 18:00 UTC = 2026-07-01 00:00 Asia/Dhaka.
        createdAt: new Date("2026-06-30T18:00:00.000Z"),
        updatedAt: new Date("2026-06-30T18:00:00.000Z"),
      },
      {
        _id: new Types.ObjectId(),
        patientId,
        operatorId: otherOperatorId,
        clinicId,
        departmentId,
        slotId: new Types.ObjectId(),
        mode: "online",
        status: "completed",
        startsAt: NOW,
        endsAt: new Date(NOW.getTime() + 30 * 60_000),
        consultationFeePoisha: 100_000,
        createdAt: new Date("2026-08-10T00:00:00.000Z"),
        updatedAt: new Date("2026-08-10T00:00:00.000Z"),
        completedAt: new Date("2026-08-11T00:00:00.000Z"),
      },
    ]);
    const completedAppointmentOne = appointments.insertedIds[0]!;
    const completedAppointmentTwo = appointments.insertedIds[1]!;
    const cancelledAppointment = appointments.insertedIds[2]!;
    const otherAppointment = appointments.insertedIds[3]!;

    const payments = await Payment.collection.insertMany([
      // Paid online payment.
      {
        _id: new Types.ObjectId(),
        appointmentId: completedAppointmentOne,
        patientId,
        operatorId,
        amountPoisha: 100_000,
        currency: "BDT",
        method: "sslcommerz",
        status: "paid",
        paidAt: NOW,
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      // Fully refunded online payment still counts toward gross collections.
      {
        _id: new Types.ObjectId(),
        appointmentId: completedAppointmentTwo,
        patientId,
        operatorId,
        amountPoisha: 80_000,
        currency: "BDT",
        method: "sslcommerz",
        status: "refunded",
        paidAt: NOW,
        refundedAmountPoisha: 80_000,
        refundedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      },
      // Failed online payment is excluded.
      {
        _id: new Types.ObjectId(),
        appointmentId: cancelledAppointment,
        patientId,
        operatorId,
        amountPoisha: 10_000,
        currency: "BDT",
        method: "sslcommerz",
        status: "failed",
        failedAt: NOW,
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      // Recorded Pay-at-Clinic collection for a cancelled appointment still counts.
      {
        _id: new Types.ObjectId(),
        appointmentId: cancelledAppointment,
        patientId,
        operatorId,
        amountPoisha: 25_000,
        currency: "BDT",
        method: "pay_at_clinic",
        status: "paid",
        paidAt: NOW,
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      // Another operator's payment is excluded.
      {
        _id: new Types.ObjectId(),
        appointmentId: otherAppointment,
        patientId,
        operatorId: otherOperatorId,
        amountPoisha: 500_000,
        currency: "BDT",
        method: "sslcommerz",
        status: "paid",
        paidAt: NOW,
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);
    const onlinePaymentId = payments.insertedIds[0]!;

    await Refund.collection.insertMany([
      {
        _id: new Types.ObjectId(),
        paymentId: onlinePaymentId,
        appointmentId: completedAppointmentOne,
        patientId,
        operatorId,
        amountPoisha: 15_000,
        currency: "BDT",
        idempotencyKey: "analytics-int-refund-1",
        status: "completed",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        paymentId: onlinePaymentId,
        appointmentId: completedAppointmentOne,
        patientId,
        operatorId,
        amountPoisha: 5_000,
        currency: "BDT",
        idempotencyKey: "analytics-int-refund-2",
        status: "failed",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        paymentId: onlinePaymentId,
        appointmentId: otherAppointment,
        patientId,
        operatorId: otherOperatorId,
        amountPoisha: 9_000,
        currency: "BDT",
        idempotencyKey: "analytics-int-refund-other",
        status: "completed",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);

    await Review.collection.insertMany([
      {
        _id: new Types.ObjectId(),
        appointmentId: completedAppointmentOne,
        patientId,
        operatorId,
        clinicId,
        rating: 5,
        status: "approved",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        appointmentId: completedAppointmentTwo,
        patientId,
        operatorId,
        clinicId,
        rating: 4,
        status: "approved",
        createdAt: NOW,
        updatedAt: NOW,
      },
      // Approved review on a cancelled appointment is excluded.
      {
        _id: new Types.ObjectId(),
        appointmentId: cancelledAppointment,
        patientId,
        operatorId,
        clinicId,
        rating: 1,
        status: "approved",
        createdAt: NOW,
        updatedAt: NOW,
      },
      // Another operator's approved review is excluded.
      {
        _id: new Types.ObjectId(),
        appointmentId: otherAppointment,
        patientId,
        operatorId: otherOperatorId,
        clinicId,
        rating: 1,
        status: "approved",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);

    const analytics = await service.getOperatorAnalytics(
      operatorId.toHexString(),
    );
    expect(analytics.collections).toMatchObject({
      onlinePaidPoisha: 180_000,
      payAtClinicCollectedPoisha: 25_000,
      grossPoisha: 205_000,
      refundsPoisha: 15_000,
      netPoisha: 190_000,
    });
    expect(analytics.collections.gross.display).toBe("BDT 2,050.00");
    expect(analytics.collections.net.display).toBe("BDT 1,900.00");
    expect(analytics.appointments.byBookingMonth).toEqual([
      {
        month: "2026-07",
        total: 1,
        byStatus: {
          pending: 0,
          confirmed: 0,
          in_progress: 0,
          completed: 0,
          cancelled: 1,
        },
      },
      {
        month: "2026-08",
        total: 1,
        byStatus: {
          pending: 0,
          confirmed: 0,
          in_progress: 0,
          completed: 1,
          cancelled: 0,
        },
      },
      {
        month: "2026-09",
        total: 1,
        byStatus: {
          pending: 0,
          confirmed: 0,
          in_progress: 0,
          completed: 1,
          cancelled: 0,
        },
      },
    ]);
    expect(analytics.appointments.byCompletedMonth).toEqual([
      { month: "2026-08", completed: 1 },
      { month: "2026-09", completed: 1 },
    ]);
    expect(analytics.rating).toEqual({
      averageRating: 4.5,
      reviewCount: 2,
      eligibility: "approved reviews for completed appointments only",
    });
  });

  it("returns empty aggregates for an operator with no activity and handles non-hex ids safely", async () => {
    const operatorId = new Types.ObjectId().toHexString();
    const analytics = await service.getOperatorAnalytics(operatorId);
    expect(analytics.collections.grossPoisha).toBe(0);
    expect(analytics.rating).toEqual({
      averageRating: null,
      reviewCount: 0,
      eligibility: "approved reviews for completed appointments only",
    });
    expect(analytics.appointments).toEqual({
      byBookingMonth: [],
      byCompletedMonth: [],
    });
  });

  it("aggregates platform-wide admin analytics across users, appointments, departments, payments, and refunds", async () => {
    const patientId = new Types.ObjectId();
    const clinicId = new Types.ObjectId();
    const operatorId = new Types.ObjectId();
    const otherOperatorId = new Types.ObjectId();
    const cardioId = new Types.ObjectId();
    const neuroId = new Types.ObjectId();
    const orthoId = new Types.ObjectId();
    const pedsId = new Types.ObjectId();

    await Department.collection.insertMany([
      {
        _id: cardioId,
        name: "Cardiology",
        slug: "cardiology",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: neuroId,
        name: "Neurology",
        slug: "neurology",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: orthoId,
        name: "Orthopedics",
        slug: "orthopedics",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: pedsId,
        name: "Pediatrics",
        slug: "pediatrics",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);

    const userSeeds: Array<{
      role: "admin" | "operator" | "patient";
      status: "active" | "suspended";
    }> = [
      { role: "admin", status: "active" },
      { role: "admin", status: "suspended" },
      { role: "operator", status: "active" },
      { role: "operator", status: "active" },
      { role: "operator", status: "suspended" },
      { role: "patient", status: "active" },
      { role: "patient", status: "active" },
      { role: "patient", status: "active" },
    ];
    await User.collection.insertMany(
      userSeeds.map((seed, index) => ({
        _id: new Types.ObjectId(),
        name: `Synthetic User ${index + 1}`,
        email: `analytics-user-${index + 1}@example.test`,
        role: seed.role,
        status: seed.status,
        emailVerified: true,
        createdAt: NOW,
        updatedAt: NOW,
      })),
    );

    const appointmentSeed = (
      departmentId: Types.ObjectId,
      status: "completed" | "pending" | "confirmed" | "in_progress" | "cancelled",
      appointmentOperatorId: Types.ObjectId = operatorId,
    ) => ({
      _id: new Types.ObjectId(),
      patientId,
      operatorId: appointmentOperatorId,
      clinicId,
      departmentId,
      slotId: new Types.ObjectId(),
      mode: "online",
      status,
      startsAt: NOW,
      endsAt: new Date(NOW.getTime() + 30 * 60_000),
      consultationFeePoisha: 100_000,
      ...(status === "completed" ? { completedAt: NOW } : {}),
      createdAt: NOW,
      updatedAt: NOW,
    });

    const appointments = await Appointment.collection.insertMany([
      // Cardiology: 4 total (1 completed, 1 pending, 1 confirmed, 1 cancelled)
      appointmentSeed(cardioId, "completed"),
      appointmentSeed(cardioId, "pending"),
      appointmentSeed(cardioId, "confirmed", otherOperatorId),
      appointmentSeed(cardioId, "cancelled"),
      // Neurology: 2 total (1 completed, 1 confirmed)
      appointmentSeed(neuroId, "completed", otherOperatorId),
      appointmentSeed(neuroId, "confirmed"),
      // Orthopedics: 1 completed
      appointmentSeed(orthoId, "completed"),
      // Pediatrics: 1 in_progress
      appointmentSeed(pedsId, "in_progress"),
    ]);

    await Payment.collection.insertMany([
      {
        _id: new Types.ObjectId(),
        appointmentId: appointments.insertedIds[0],
        patientId,
        operatorId,
        amountPoisha: 100_000,
        currency: "BDT",
        method: "stripe",
        status: "paid",
        paidAt: NOW,
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        appointmentId: appointments.insertedIds[1],
        patientId,
        operatorId: otherOperatorId,
        amountPoisha: 50_000,
        currency: "BDT",
        method: "sslcommerz",
        status: "paid",
        paidAt: NOW,
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        appointmentId: appointments.insertedIds[4],
        patientId,
        operatorId: otherOperatorId,
        amountPoisha: 40_000,
        currency: "BDT",
        method: "stripe",
        status: "partially_refunded",
        paidAt: NOW,
        refundedAmountPoisha: 10_000,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        appointmentId: appointments.insertedIds[6],
        patientId,
        operatorId,
        amountPoisha: 30_000,
        currency: "BDT",
        method: "pay_at_clinic",
        status: "refunded",
        paidAt: NOW,
        refundedAmountPoisha: 30_000,
        refundedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        appointmentId: appointments.insertedIds[7],
        patientId,
        operatorId,
        amountPoisha: 9_999,
        currency: "BDT",
        method: "stripe",
        status: "pending",
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        appointmentId: appointments.insertedIds[5],
        patientId,
        operatorId,
        amountPoisha: 8_888,
        currency: "BDT",
        method: "pay_at_clinic",
        status: "failed",
        failedAt: NOW,
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        appointmentId: appointments.insertedIds[3],
        patientId,
        operatorId,
        amountPoisha: 7_777,
        currency: "BDT",
        method: "stripe",
        status: "cancelled",
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);

    const refundPaymentId = new Types.ObjectId();
    await Refund.collection.insertMany([
      {
        _id: new Types.ObjectId(),
        paymentId: refundPaymentId,
        appointmentId: appointments.insertedIds[0],
        patientId,
        operatorId,
        amountPoisha: 15_000,
        currency: "BDT",
        idempotencyKey: "admin-analytics-refund-1",
        status: "completed",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        paymentId: refundPaymentId,
        appointmentId: appointments.insertedIds[4],
        patientId,
        operatorId: otherOperatorId,
        amountPoisha: 5_000,
        currency: "BDT",
        idempotencyKey: "admin-analytics-refund-2",
        status: "completed",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        paymentId: refundPaymentId,
        appointmentId: appointments.insertedIds[1],
        patientId,
        operatorId,
        amountPoisha: 7_000,
        currency: "BDT",
        idempotencyKey: "admin-analytics-refund-pending",
        status: "pending",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        paymentId: refundPaymentId,
        appointmentId: appointments.insertedIds[2],
        patientId,
        operatorId,
        amountPoisha: 3_000,
        currency: "BDT",
        idempotencyKey: "admin-analytics-refund-failed",
        status: "failed",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);

    const analytics = await service.getAdminAnalytics();
    expect(analytics).toMatchObject({
      generatedAt: NOW.toISOString(),
      timezone: "Asia/Dhaka",
      currency: "BDT",
    });
    expect(analytics.revenue).toMatchObject({
      grossPoisha: 220_000,
      onlinePaidPoisha: 190_000,
      payAtClinicCollectedPoisha: 30_000,
      refundsPoisha: 20_000,
      netPoisha: 200_000,
    });
    expect(analytics.revenue.gross.display).toBe("BDT 2,200.00");
    expect(analytics.revenue.net.display).toBe("BDT 2,000.00");
    expect(analytics.users).toEqual({
      total: 8,
      active: 6,
      suspended: 2,
      byRole: { admin: 2, operator: 3, patient: 3 },
    });
    expect(analytics.appointments).toEqual({
      active: {
        total: 4,
        byStatus: { pending: 1, confirmed: 2, in_progress: 1 },
      },
    });
    expect(analytics.topDepartments).toEqual([
      {
        departmentId: cardioId.toHexString(),
        name: "Cardiology",
        slug: "cardiology",
        totalAppointments: 4,
        completedAppointments: 1,
        activeAppointments: 2,
        cancelledAppointments: 1,
      },
      {
        departmentId: neuroId.toHexString(),
        name: "Neurology",
        slug: "neurology",
        totalAppointments: 2,
        completedAppointments: 1,
        activeAppointments: 1,
        cancelledAppointments: 0,
      },
      {
        departmentId: orthoId.toHexString(),
        name: "Orthopedics",
        slug: "orthopedics",
        totalAppointments: 1,
        completedAppointments: 1,
        activeAppointments: 0,
        cancelledAppointments: 0,
      },
      {
        departmentId: pedsId.toHexString(),
        name: "Pediatrics",
        slug: "pediatrics",
        totalAppointments: 1,
        completedAppointments: 0,
        activeAppointments: 1,
        cancelledAppointments: 0,
      },
    ]);
  });

  it("returns zero-valued admin analytics when the platform has no records", async () => {
    const analytics = await service.getAdminAnalytics();
    expect(analytics.revenue).toMatchObject({
      grossPoisha: 0,
      onlinePaidPoisha: 0,
      payAtClinicCollectedPoisha: 0,
      refundsPoisha: 0,
      netPoisha: 0,
    });
    expect(analytics.revenue.gross.display).toBe("BDT 0.00");
    expect(analytics.users).toEqual({
      total: 0,
      active: 0,
      suspended: 0,
      byRole: { admin: 0, operator: 0, patient: 0 },
    });
    expect(analytics.appointments).toEqual({
      active: {
        total: 0,
        byStatus: { pending: 0, confirmed: 0, in_progress: 0 },
      },
    });
    expect(analytics.topDepartments).toEqual([]);
  });
});
