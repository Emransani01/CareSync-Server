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
import { AuditLog } from "../src/models/AuditLog.model.js";
import { Payment } from "../src/models/Payment.model.js";
import { Refund } from "../src/models/Refund.model.js";
import { ScheduleLock } from "../src/models/ScheduleLock.model.js";
import { MockRefundGateway } from "../src/refunds/mockRefundGateway.js";
import { createMongooseRefundRepository } from "../src/refunds/mongooseRefundRepository.js";
import { RefundService } from "../src/refunds/refundService.js";
import { createMongoosePaymentRepository } from "../src/payments/mongoosePaymentRepository.js";
import { createMongooseSchedulingRepository } from "../src/scheduling/mongooseSchedulingRepository.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { AppError } from "../src/utils/appError.js";

const TEST_DB_NAME = "caresync_refunds_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-08-01T10:00:00.000Z");
const PAYMENT_AMOUNT = 150_050;

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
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
      "Refusing to run refund integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearTestCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await Promise.all([
    Payment.deleteMany({}),
    Refund.deleteMany({}),
    AuditLog.deleteMany({}),
    ScheduleLock.deleteMany({}),
  ]);
  currentNow = NOW;
}

interface Services {
  paymentRepository: ReturnType<typeof createMongoosePaymentRepository>;
  refundRepository: ReturnType<typeof createMongooseRefundRepository>;
  refundService: RefundService;
  gateway: MockRefundGateway;
}

let services: Services;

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
    Payment.createIndexes(),
    Refund.createIndexes(),
    AuditLog.createIndexes(),
    ScheduleLock.createIndexes(),
  ]);

  const paymentRepository = createMongoosePaymentRepository();
  const refundRepository = createMongooseRefundRepository();
  const lockService = new ScheduleLockService({
    repository: createMongooseSchedulingRepository(),
    now,
  });
  const gateway = new MockRefundGateway();
  const refundService = new RefundService({
    repository: refundRepository,
    paymentRepository,
    lockService,
    gateway,
    now,
  });
  services = {
    paymentRepository,
    refundRepository,
    refundService,
    gateway,
  };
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
  await clearTestCollections();
  services.gateway.calls.length = 0;
  services.gateway.setOutcome({ status: "completed" });
});

async function createPaidPayment(): Promise<{
  paymentId: string;
  operatorId: string;
  appointmentId: string;
  patientId: string;
}> {
  const appointmentId = new Types.ObjectId();
  const patientId = new Types.ObjectId();
  const operatorId = new Types.ObjectId();
  const payment = await Payment.create({
    appointmentId,
    patientId,
    operatorId,
    amountPoisha: PAYMENT_AMOUNT,
    currency: "BDT",
    method: "sslcommerz",
    status: "paid",
    tranId: `MN${new Types.ObjectId().toHexString().toUpperCase()}`,
    paidAt: NOW,
    refundedAmountPoisha: 0,
  });
  return {
    paymentId: payment._id.toString(),
    operatorId: operatorId.toString(),
    appointmentId: appointmentId.toString(),
    patientId: patientId.toString(),
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<AppError> {
  const caught = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(AppError);
  const appError = caught as AppError;
  expect(appError.statusCode).toBe(statusCode);
  expect(appError.code).toBe(code);
  return appError;
}

describe("refund Mongoose integration (replica set)", () => {
  it("persists partial and full refunds transactionally with ledger and audit records", async () => {
    const seeded = await createPaidPayment();
    const first = await services.refundService.createRefund(
      new Types.ObjectId().toHexString(),
      {
        paymentId: seeded.paymentId,
        amountPoisha: 50_050,
        reason: "Synthetic partial refund",
        idempotencyKey: "db-refund-partial",
      },
    );
    expect(first.refund.status).toBe("completed");
    expect(await Refund.countDocuments({}).exec()).toBe(1);
    const partialPayment = await Payment.findById(seeded.paymentId).exec();
    expect(partialPayment?.status).toBe("partially_refunded");
    expect(partialPayment?.refundedAmountPoisha).toBe(50_050);

    const second = await services.refundService.createRefund(
      new Types.ObjectId().toHexString(),
      {
        paymentId: seeded.paymentId,
        amountPoisha: 100_000,
        idempotencyKey: "db-refund-full",
      },
    );
    expect(second.refund.status).toBe("completed");
    const fullPayment = await Payment.findById(seeded.paymentId).exec();
    expect(fullPayment?.status).toBe("refunded");
    expect(fullPayment?.refundedAmountPoisha).toBe(PAYMENT_AMOUNT);
    expect(await Refund.countDocuments({}).exec()).toBe(2);
    expect(
      await AuditLog.countDocuments({ action: "refund.completed" }).exec(),
    ).toBe(2);
    expect(
      await AuditLog.countDocuments({ action: "payment.refunded" }).exec(),
    ).toBe(2);
    expect(
      await AuditLog.countDocuments({ action: "refund.requested" }).exec(),
    ).toBe(2);
  });

  it("enforces the cumulative limit against persisted refunds", async () => {
    const seeded = await createPaidPayment();
    await services.refundService.createRefund(
      new Types.ObjectId().toHexString(),
      {
        paymentId: seeded.paymentId,
        amountPoisha: 100_000,
        idempotencyKey: "db-refund-limit-1",
      },
    );
    await expectAppError(
      services.refundService.createRefund(new Types.ObjectId().toHexString(), {
        paymentId: seeded.paymentId,
        amountPoisha: 50_051,
        idempotencyKey: "db-refund-limit-2",
      }),
      409,
      "REFUND_AMOUNT_EXCEEDS_REMAINING",
    );
    expect(await Refund.countDocuments({}).exec()).toBe(1);
    expect((await Payment.findById(seeded.paymentId).exec())?.refundedAmountPoisha).toBe(
      100_000,
    );
  });

  it("replays idempotent requests and rejects conflicting reuse", async () => {
    const seeded = await createPaidPayment();
    const adminId = new Types.ObjectId().toHexString();
    const first = await services.refundService.createRefund(adminId, {
      paymentId: seeded.paymentId,
      amountPoisha: 25_000,
      idempotencyKey: "db-refund-idem",
    });
    const replay = await services.refundService.createRefund(adminId, {
      paymentId: seeded.paymentId,
      amountPoisha: 25_000,
      idempotencyKey: "db-refund-idem",
    });
    expect(replay.providerStatus).toBe("replayed");
    expect(replay.refund.id).toBe(first.refund.id);
    expect(await Refund.countDocuments({}).exec()).toBe(1);
    expect(services.gateway.calls).toHaveLength(1);

    await expectAppError(
      services.refundService.createRefund(adminId, {
        paymentId: seeded.paymentId,
        amountPoisha: 25_001,
        idempotencyKey: "db-refund-idem",
      }),
      409,
      "IDEMPOTENCY_CONFLICT",
    );
  });

  it("records provider failure and permits a new attempt without over-refunding", async () => {
    const seeded = await createPaidPayment();
    services.gateway.setOutcome({
      status: "failed",
      failureCode: "synthetic_declined",
    });
    await expectAppError(
      services.refundService.createRefund(new Types.ObjectId().toHexString(), {
        paymentId: seeded.paymentId,
        amountPoisha: 40_000,
        idempotencyKey: "db-refund-failed",
      }),
      502,
      "REFUND_PROVIDER_FAILED",
    );
    const failed = await Refund.findOne({
      idempotencyKey: "db-refund-failed",
    }).exec();
    expect(failed?.status).toBe("failed");
    const failedPayment = await Payment.findById(seeded.paymentId).exec();
    expect(failedPayment?.status).toBe("paid");
    expect(failedPayment?.refundedAmountPoisha).toBe(0);
    expect(
      await AuditLog.countDocuments({ action: "refund.failed" }).exec(),
    ).toBe(1);

    services.gateway.setOutcome({ status: "completed" });
    const retried = await services.refundService.createRefund(
      new Types.ObjectId().toHexString(),
      {
        paymentId: seeded.paymentId,
        amountPoisha: 40_000,
        idempotencyKey: "db-refund-retry",
      },
    );
    expect(retried.refund.status).toBe("completed");
    expect((await Payment.findById(seeded.paymentId).exec())?.refundedAmountPoisha).toBe(
      40_000,
    );
  });

  it("serializes concurrent refund requests without exceeding the payment amount", async () => {
    const seeded = await createPaidPayment();
    const adminId = new Types.ObjectId().toHexString();
    const results = await Promise.allSettled([
      services.refundService.createRefund(adminId, {
        paymentId: seeded.paymentId,
        amountPoisha: 100_000,
        idempotencyKey: "db-refund-concurrent-1",
      }),
      services.refundService.createRefund(adminId, {
        paymentId: seeded.paymentId,
        amountPoisha: 100_000,
        idempotencyKey: "db-refund-concurrent-2",
      }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      1,
    );
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toBeDefined();
    if (rejected?.status === "rejected") {
      expect(rejected.reason).toBeInstanceOf(AppError);
      expect([
        "REFUND_AMOUNT_EXCEEDS_REMAINING",
        "SCHEDULE_LOCK_BUSY",
      ]).toContain((rejected.reason as AppError).code);
    }
    expect(await Refund.countDocuments({}).exec()).toBe(1);
    expect((await Payment.findById(seeded.paymentId).exec())?.refundedAmountPoisha).toBe(
      100_000,
    );
  });

  it("reconciles a provider-processing refund transactionally and updates the payment", async () => {
    const seeded = await createPaidPayment();
    const adminId = new Types.ObjectId().toHexString();
    services.gateway.setOutcome({ status: "pending" });
    const created = await services.refundService.createRefund(adminId, {
      paymentId: seeded.paymentId,
      amountPoisha: 90_000,
      idempotencyKey: "reconcile-integration-1",
    });
    expect(created.providerStatus).toBe("processing");
    const gatewayRefundId = created.refund.gatewayRefundId!;
    services.gateway.setRefundOutcome(gatewayRefundId, {
      status: "completed",
    });
    currentNow = new Date(NOW.getTime() + 60_000);

    const reconciled = await services.refundService.reconcileRefund(
      adminId,
      created.refund.id,
    );
    expect(reconciled.outcome).toBe("completed");

    const refund = await Refund.findById(created.refund.id).lean().exec();
    expect(refund?.status).toBe("completed");
    expect(refund?.lastReconciledAt).toBeInstanceOf(Date);
    const payment = await Payment.findById(seeded.paymentId).lean().exec();
    expect(payment?.refundedAmountPoisha).toBe(90_000);
    expect(payment?.status).toBe("partially_refunded");
    expect(
      await AuditLog.countDocuments({ action: "payment.refunded" }).exec(),
    ).toBe(1);
  });

  it("rolls back the refund ledger when the paired audit insert fails", async () => {
    const seeded = await createPaidPayment();
    await expect(
      services.refundRepository.createRefund({
        paymentId: seeded.paymentId,
        amountPoisha: 10_000,
        idempotencyKey: "db-refund-rollback",
        requestedBy: new Types.ObjectId().toHexString(),
        now: NOW,
        audit: {
          actorType: "user",
          actorId: new Types.ObjectId().toHexString(),
          actorRole: "admin",
          action: "x".repeat(101),
          entityType: "Refund",
          redactedSummary: "Synthetic invalid audit",
        },
      }),
    ).rejects.toThrow();
    expect(await Refund.countDocuments({}).exec()).toBe(0);
    expect((await Payment.findById(seeded.paymentId).exec())?.refundedAmountPoisha).toBe(
      0,
    );
  });
});
