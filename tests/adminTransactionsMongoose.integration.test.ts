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

import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { Payment } from "../src/models/Payment.model.js";
import type { PaymentGateway } from "../src/payments/paymentGateway.js";
import { createMongoosePaymentRepository } from "../src/payments/mongoosePaymentRepository.js";
import { PaymentService } from "../src/payments/paymentService.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryPaymentRecoveryRepository } from "./helpers/inMemoryPaymentRecoveryRepository.js";

const TEST_DB_NAME = "caresync_admin_transactions_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-09-10T12:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let service: PaymentService;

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
      "Refusing to run admin transactions integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearPayments(): Promise<void> {
  assertIsolatedTestConnection();
  await Payment.deleteMany({});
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
  await Payment.createIndexes();
  const paymentRepository = createMongoosePaymentRepository();
  service = new PaymentService({
    repository: paymentRepository,
    appointmentRepository: {
      findAppointmentById: async () => null,
    },
    appointmentService: {
      confirmAfterPayment: async () => {
        throw new Error("Not used by admin transaction listing.");
      },
    },
    gateway: {} as PaymentGateway,
    recoveries: new InMemoryPaymentRecoveryRepository(() => NOW),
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
  await clearPayments();
});

function basePayment(
  appointmentId: Types.ObjectId,
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(),
    appointmentId,
    patientId: new Types.ObjectId(),
    operatorId: new Types.ObjectId(),
    amountPoisha: 100_000,
    currency: "BDT",
    method: "stripe",
    status: "paid",
    refundedAmountPoisha: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("admin transaction audit Mongoose integration", () => {
  it("lists platform-wide transactions newest first with status and Dhaka calendar-date filters", async () => {
    const appointmentOne = new Types.ObjectId();
    const appointmentTwo = new Types.ObjectId();
    const appointmentThree = new Types.ObjectId();
    const appointmentFour = new Types.ObjectId();
    const appointmentFive = new Types.ObjectId();

    await Payment.collection.insertMany([
      // 2026-09-01 16:00 Asia/Dhaka (paid, online)
      basePayment(appointmentOne, {
        amountPoisha: 100_000,
        status: "paid",
        tranId: "INT-TRAN-1",
        paidAt: new Date("2026-09-01T10:05:00.000Z"),
        createdAt: new Date("2026-09-01T10:00:00.000Z"),
        updatedAt: new Date("2026-09-01T10:05:00.000Z"),
      }),
      // 2026-09-02 16:00 Asia/Dhaka (failed)
      basePayment(appointmentTwo, {
        amountPoisha: 50_000,
        status: "failed",
        tranId: "INT-TRAN-2",
        failedAt: new Date("2026-09-02T10:01:00.000Z"),
        createdAt: new Date("2026-09-02T10:00:00.000Z"),
        updatedAt: new Date("2026-09-02T10:01:00.000Z"),
      }),
      // 2026-09-03 16:00 Asia/Dhaka (refunded pay-at-clinic without tranId)
      basePayment(appointmentThree, {
        amountPoisha: 75_000,
        method: "pay_at_clinic",
        status: "refunded",
        refundedAmountPoisha: 75_000,
        refundedAt: new Date("2026-09-03T11:00:00.000Z"),
        createdAt: new Date("2026-09-03T10:00:00.000Z"),
        updatedAt: new Date("2026-09-03T11:00:00.000Z"),
      }),
      // 2026-08-31 23:59:59 Asia/Dhaka (paid, online) - excluded by from=2026-09-01
      basePayment(appointmentFour, {
        amountPoisha: 25_000,
        status: "paid",
        tranId: "INT-TRAN-4",
        paidAt: new Date("2026-08-31T17:59:59.000Z"),
        createdAt: new Date("2026-08-31T17:59:59.000Z"),
        updatedAt: new Date("2026-08-31T17:59:59.000Z"),
      }),
      // 2026-09-01 02:00 Asia/Dhaka (paid, online) - included by from=2026-09-01
      basePayment(appointmentFive, {
        amountPoisha: 30_000,
        status: "paid",
        tranId: "INT-TRAN-5",
        paidAt: new Date("2026-08-31T20:05:00.000Z"),
        createdAt: new Date("2026-08-31T20:00:00.000Z"),
        updatedAt: new Date("2026-08-31T20:05:00.000Z"),
      }),
    ]);

    // Newest first with pagination: Sep 3, Sep 2, Sep 1 16:00, Sep 1 02:00, Aug 31 23:59.
    const firstPage = await service.listAdminTransactions({
      page: "1",
      limit: "2",
    });
    expect(
      firstPage.items.map((item) => item.bookingReference),
    ).toEqual([
      appointmentThree.toHexString(),
      appointmentTwo.toHexString(),
    ]);
    expect(firstPage.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 5,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: false,
    });

    const thirdPage = await service.listAdminTransactions({
      page: "3",
      limit: "2",
    });
    expect(
      thirdPage.items.map((item) => item.bookingReference),
    ).toEqual([appointmentFour.toHexString()]);
    expect(thirdPage.pagination).toMatchObject({
      page: 3,
      totalItems: 5,
      totalPages: 3,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const refundedItem = firstPage.items[0]!;
    expect(refundedItem).toMatchObject({
      bookingReference: appointmentThree.toHexString(),
      appointmentId: appointmentThree.toHexString(),
      transactionId: null,
      amountPoisha: 75_000,
      status: "refunded",
      method: "pay_at_clinic",
      refundedAmountPoisha: 75_000,
    });
    expect(refundedItem.tranId).toBeUndefined();

    const paidItem = firstPage.items[1]!;
    expect(paidItem).toMatchObject({
      transactionId: "INT-TRAN-2",
      bookingReference: appointmentTwo.toHexString(),
      amountPoisha: 50_000,
      status: "failed",
      method: "stripe",
      currency: "BDT",
    });

    // Status filter.
    const paidOnly = await service.listAdminTransactions({
      status: "paid",
    });
    expect(paidOnly.items.map((item) => item.bookingReference)).toEqual([
      appointmentOne.toHexString(),
      appointmentFive.toHexString(),
      appointmentFour.toHexString(),
    ]);

    // Inclusive Dhaka calendar-date filter across the UTC day boundary.
    const septemberFirst = await service.listAdminTransactions({
      from: "2026-09-01",
      to: "2026-09-01",
    });
    expect(
      septemberFirst.items.map((item) => item.bookingReference),
    ).toEqual([
      appointmentOne.toHexString(),
      appointmentFive.toHexString(),
    ]);

    // Combined status + date filter.
    const combined = await service.listAdminTransactions({
      status: "paid",
      from: "2026-09-01",
      to: "2026-09-02",
    });
    expect(combined.items.map((item) => item.bookingReference)).toEqual([
      appointmentOne.toHexString(),
      appointmentFive.toHexString(),
    ]);

    // Empty result.
    const empty = await service.listAdminTransactions({
      status: "cancelled",
    });
    expect(empty.items).toEqual([]);
    expect(empty.pagination).toEqual({
      page: 1,
      limit: 20,
      totalItems: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
    });

    // Safe fields only.
    const serialized = JSON.stringify([firstPage, paidOnly]);
    expect(serialized).not.toMatch(
      /sk_test_caresync_test_only|whsec_caresync_test_only|JWT_ACCESS_SECRET|AUTH_COOKIE_SECRET/i,
    );
  });

  it("validates query parameters before querying the repository", async () => {
    for (const query of [
      { status: "unknown" },
      { from: "2026-9-1" },
      { to: "2026-02-30" },
      { from: "2026-09-05", to: "2026-09-01" },
      { page: "0" },
      { limit: "101" },
      { unexpected: "true" },
    ]) {
      const caught = await service
        .listAdminTransactions(query)
        .then(() => undefined, (error: unknown) => error);
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).statusCode).toBe(400);
      expect((caught as AppError).code).toBe("VALIDATION_ERROR");
    }
  });

  it("lists only one patient's payments with deterministic pagination", async () => {
    const patient = new Types.ObjectId();
    const otherPatient = new Types.ObjectId();
    const newestAppointment = new Types.ObjectId();
    const middleAppointment = new Types.ObjectId();
    const oldestAppointment = new Types.ObjectId();
    const otherAppointment = new Types.ObjectId();

    await Payment.collection.insertMany([
      basePayment(newestAppointment, {
        patientId: patient,
        status: "paid",
        tranId: "PATIENT-ME-1",
        paidAt: new Date("2026-09-10T10:05:00.000Z"),
        createdAt: new Date("2026-09-10T10:00:00.000Z"),
        updatedAt: new Date("2026-09-10T10:05:00.000Z"),
      }),
      basePayment(middleAppointment, {
        patientId: patient,
        status: "refunded",
        refundedAmountPoisha: 100_000,
        refundedAt: new Date("2026-09-09T10:05:00.000Z"),
        createdAt: new Date("2026-09-09T10:00:00.000Z"),
        updatedAt: new Date("2026-09-09T10:05:00.000Z"),
      }),
      basePayment(oldestAppointment, {
        patientId: patient,
        status: "paid",
        tranId: "PATIENT-ME-3",
        paidAt: new Date("2026-09-08T10:05:00.000Z"),
        createdAt: new Date("2026-09-08T10:00:00.000Z"),
        updatedAt: new Date("2026-09-08T10:05:00.000Z"),
      }),
      basePayment(otherAppointment, {
        patientId: otherPatient,
        status: "paid",
        tranId: "PATIENT-ME-OTHER",
        paidAt: new Date("2026-09-11T10:05:00.000Z"),
        createdAt: new Date("2026-09-11T10:00:00.000Z"),
        updatedAt: new Date("2026-09-11T10:05:00.000Z"),
      }),
    ]);

    const firstPage = await service.listPatientPayments(patient.toHexString(), {
      page: "1",
      limit: "2",
    });
    expect(firstPage.items.map((item) => item.appointmentId)).toEqual([
      newestAppointment.toHexString(),
      middleAppointment.toHexString(),
    ]);
    expect(firstPage.items.every((item) => item.patientId === patient.toHexString())).toBe(
      true,
    );
    expect(firstPage.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });

    const secondPage = await service.listPatientPayments(patient.toHexString(), {
      page: "2",
      limit: "2",
    });
    expect(secondPage.items.map((item) => item.appointmentId)).toEqual([
      oldestAppointment.toHexString(),
    ]);
    expect(secondPage.pagination).toMatchObject({
      page: 2,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const otherResult = await service.listPatientPayments(
      otherPatient.toHexString(),
      {},
    );
    expect(otherResult.items.map((item) => item.appointmentId)).toEqual([
      otherAppointment.toHexString(),
    ]);
    expect(otherResult.pagination).toEqual({
      page: 1,
      limit: 10,
      totalItems: 1,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
  });

  it("rejects patient payment-history query overrides and invalid bounds", async () => {
    const patientId = new Types.ObjectId().toHexString();
    const otherPatientId = new Types.ObjectId().toHexString();
    for (const query of [
      { patientId: otherPatientId },
      { page: "0" },
      { limit: "101" },
      { unexpected: "true" },
    ]) {
      const caught = await service
        .listPatientPayments(patientId, query)
        .then(() => undefined, (error: unknown) => error);
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).statusCode).toBe(400);
      expect((caught as AppError).code).toBe("VALIDATION_ERROR");
    }
  });
});
