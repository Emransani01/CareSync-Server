import { beforeEach, describe, expect, it, vi } from "vitest";

import { MockRefundGateway } from "../src/refunds/mockRefundGateway.js";
import { RefundService } from "../src/refunds/refundService.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryPaymentRepository } from "./helpers/inMemoryPaymentRepository.js";
import { InMemoryRefundRepository } from "./helpers/inMemoryRefundRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const PAYMENT_ID = "660000000000000000000010";
const APPOINTMENT_ID = "660000000000000000000011";
const PATIENT_ID = "660000000000000000000012";
const OPERATOR_ID = "660000000000000000000013";
const ADMIN_ID = "660000000000000000000014";
const PAYMENT_AMOUNT = 150_050;

interface TestContext {
  scheduling: InMemorySchedulingRepository;
  paymentRepository: InMemoryPaymentRepository;
  refundRepository: InMemoryRefundRepository;
  refundService: RefundService;
  gateway: MockRefundGateway;
  notifier: ReturnType<typeof vi.fn>;
  now: () => Date;
  setNow: (date: Date) => void;
}

function buildContext(): TestContext {
  let currentNow = NOW;
  const now = () => currentNow;
  const scheduling = new InMemorySchedulingRepository(now);
  const paymentRepository = new InMemoryPaymentRepository(scheduling, now);
  paymentRepository.payments.push({
    id: PAYMENT_ID,
    appointmentId: APPOINTMENT_ID,
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    amountPoisha: PAYMENT_AMOUNT,
    currency: "BDT",
    method: "stripe",
    status: "paid",
    tranId: "MNPAYMENTTRANSACTION00000000000001",
    stripeCheckoutSessionId: "cs_test_MNPAYMENTTRANSACTION00000000000001",
    stripePaymentIntentId: "pi_test_MNPAYMENTTRANSACTION00000000000001",
    paidAt: new Date(NOW),
    refundedAmountPoisha: 0,
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
  });
  const refundRepository = new InMemoryRefundRepository(
    paymentRepository,
    scheduling,
    now,
  );
  const lockService = new ScheduleLockService({ repository: scheduling, now });
  const gateway = new MockRefundGateway();
  const notifier = vi.fn(async () => undefined);
  const refundService = new RefundService({
    repository: refundRepository,
    paymentRepository,
    lockService,
    gateway,
    notifier: { notify: notifier },
    now,
  });
  return {
    scheduling,
    paymentRepository,
    refundRepository,
    refundService,
    gateway,
    notifier,
    now,
    setNow: (date) => {
      currentNow = date;
    },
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

function paymentOf(context: TestContext) {
  const payment = context.paymentRepository.payments.find(
    (entry) => entry.id === PAYMENT_ID,
  );
  if (!payment) throw new Error("Expected the synthetic payment.");
  return payment;
}

describe("RefundService", () => {
  let context: TestContext;

  beforeEach(() => {
    context = buildContext();
  });

  it("records a partial refund, then a second refund that fully refunds the payment", async () => {
    const first = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 50_050,
      reason: "Synthetic partial refund",
      idempotencyKey: "refund-partial-1",
    });
    expect(first.providerStatus).toBe("completed");
    expect(first.refund).toMatchObject({
      paymentId: PAYMENT_ID,
      appointmentId: APPOINTMENT_ID,
      patientId: PATIENT_ID,
      operatorId: OPERATOR_ID,
      amountPoisha: 50_050,
      currency: "BDT",
      status: "completed",
      idempotencyKey: "refund-partial-1",
    });
    expect(first.refund.amount.display).toBe("BDT 500.50");
    expect(first.refund.gatewayRefundId).toMatch(/^RF[A-F0-9]{24}$/);
    expect(context.gateway.calls[0]).toMatchObject({
      refundId: first.refund.id,
      paymentTransactionId: "MNPAYMENTTRANSACTION00000000000001",
      paymentIntentId: "pi_test_MNPAYMENTTRANSACTION00000000000001",
      amountPoisha: 50_050,
      currency: "BDT",
    });
    expect(paymentOf(context)).toMatchObject({
      status: "partially_refunded",
      refundedAmountPoisha: 50_050,
    });

    const second = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 100_000,
      idempotencyKey: "refund-partial-2",
    });
    expect(second.refund.status).toBe("completed");
    expect(paymentOf(context)).toMatchObject({
      status: "refunded",
      refundedAmountPoisha: PAYMENT_AMOUNT,
    });
    expect(context.refundRepository.refunds).toHaveLength(2);
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "refund.completed",
      ),
    ).toHaveLength(2);
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "payment.refunded",
      ),
    ).toHaveLength(2);
  });

  it("rejects refunds beyond the remaining verified amount and does not mutate the ledger", async () => {
    await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 100_000,
      idempotencyKey: "refund-limit-1",
    });

    await expectAppError(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 50_051,
        idempotencyKey: "refund-limit-2",
      }),
      409,
      "REFUND_AMOUNT_EXCEEDS_REMAINING",
    );
    expect(context.refundRepository.refunds).toHaveLength(1);
    expect(paymentOf(context).refundedAmountPoisha).toBe(100_000);
    expect(paymentOf(context).status).toBe("partially_refunded");
  });

  it("replays the same idempotent request and rejects a conflicting reuse", async () => {
    const first = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 25_000,
      idempotencyKey: "refund-idem-1",
    });

    const replay = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 25_000,
      idempotencyKey: "refund-idem-1",
    });
    expect(replay.providerStatus).toBe("replayed");
    expect(replay.refund.id).toBe(first.refund.id);
    expect(context.refundRepository.refunds).toHaveLength(1);
    expect(context.gateway.calls).toHaveLength(1);

    await expectAppError(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 25_001,
        idempotencyKey: "refund-idem-1",
      }),
      409,
      "IDEMPOTENCY_CONFLICT",
    );
    expect(context.refundRepository.refunds).toHaveLength(1);
  });

  it("rejects non-paid payments and invalid amounts", async () => {
    paymentOf(context).status = "pending";
    await expectAppError(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 1_000,
        idempotencyKey: "refund-not-paid",
      }),
      409,
      "REFUND_PAYMENT_NOT_REFUNDABLE",
    );

    paymentOf(context).status = "paid";
    await expectAppError(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 0,
        idempotencyKey: "refund-invalid",
      }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 1.5,
        idempotencyKey: "refund-invalid-fraction",
      }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 1_000,
        idempotencyKey: "not a valid key",
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("records provider failure without changing the payment or consuming the refundable amount", async () => {
    context.gateway.setOutcome({
      status: "failed",
      failureCode: "synthetic_refund_declined",
    });
    await expectAppError(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 40_000,
        idempotencyKey: "refund-failed-1",
      }),
      502,
      "REFUND_PROVIDER_FAILED",
    );
    expect(context.refundRepository.refunds).toHaveLength(1);
    expect(context.refundRepository.refunds[0]).toMatchObject({
      status: "failed",
      amountPoisha: 40_000,
    });
    expect(paymentOf(context)).toMatchObject({
      status: "paid",
      refundedAmountPoisha: 0,
    });
    expect(
      context.scheduling.audits.some(
        (audit) => audit.action === "refund.failed",
      ),
    ).toBe(true);

    context.gateway.setOutcome({ status: "completed" });
    const retried = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 40_000,
      idempotencyKey: "refund-failed-2",
    });
    expect(retried.refund.status).toBe("completed");
    expect(paymentOf(context).refundedAmountPoisha).toBe(40_000);
  });

  it("records a gateway exception as a failed ledger attempt and returns 502", async () => {
    context.gateway.failNextRefund = true;
    await expectAppError(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 10_000,
        idempotencyKey: "refund-error-1",
      }),
      502,
      "REFUND_PROVIDER_FAILED",
    );
    expect(context.refundRepository.refunds[0]?.status).toBe("failed");
    expect(paymentOf(context).refundedAmountPoisha).toBe(0);
  });

  it("keeps a provider-processing refund reserved until it is resolved", async () => {
    context.gateway.setOutcome({ status: "pending" });
    const result = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "refund-processing-1",
    });
    expect(result.providerStatus).toBe("processing");
    expect(result.refund.status).toBe("processing");
    expect(paymentOf(context).refundedAmountPoisha).toBe(0);

    await expectAppError(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 60_051,
        idempotencyKey: "refund-processing-2",
      }),
      409,
      "REFUND_AMOUNT_EXCEEDS_REMAINING",
    );
  });

  it("serializes concurrent refunds so cumulative completed amounts never exceed the payment", async () => {
    const results = await Promise.allSettled([
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 100_000,
        idempotencyKey: "refund-concurrent-1",
      }),
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 100_000,
        idempotencyKey: "refund-concurrent-2",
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
    expect(paymentOf(context).refundedAmountPoisha).toBe(100_000);
    expect(context.refundRepository.refunds).toHaveLength(1);
  });

  it("does not create a refund ledger entry when the paired audit append fails", async () => {
    context.refundRepository.failNextAuditAppend = true;
    await expect(
      context.refundService.createRefund(ADMIN_ID, {
        paymentId: PAYMENT_ID,
        amountPoisha: 10_000,
        idempotencyKey: "refund-audit-failure",
      }),
    ).rejects.toThrow(/audit append failure/i);
    expect(context.refundRepository.refunds).toHaveLength(0);
    expect(paymentOf(context).refundedAmountPoisha).toBe(0);
  });

  it("lists refunds for a payment in creation order and hides missing ids", async () => {
    const first = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 10_000,
      idempotencyKey: "refund-list-1",
    });
    context.setNow(new Date(NOW.getTime() + 1_000));
    const second = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 10_000,
      idempotencyKey: "refund-list-2",
    });

    const listed = await context.refundService.listRefundsByPaymentId(
      PAYMENT_ID,
    );
    expect(listed.map((refund) => refund.id)).toEqual([
      first.refund.id,
      second.refund.id,
    ]);
    await expectAppError(
      context.refundService.getRefund("660000000000000000000099"),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("reconciles a provider-processing refund to completed and refunds the payment once", async () => {
    context.gateway.setOutcome({ status: "pending" });
    const created = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "reconcile-complete-1",
    });
    expect(created.refund.status).toBe("processing");
    const gatewayRefundId = created.refund.gatewayRefundId!;
    expect(
      context.gateway.setRefundOutcome(gatewayRefundId, {
        status: "completed",
      }),
    ).toBe(true);

    const reconciled = await context.refundService.reconcileRefund(
      ADMIN_ID,
      created.refund.id,
    );
    expect(reconciled.outcome).toBe("completed");
    expect(reconciled.refund.status).toBe("completed");
    expect(reconciled.refund.lastReconciledAt).toBeDefined();
    expect(paymentOf(context).refundedAmountPoisha).toBe(90_000);
    expect(context.notifier).toHaveBeenCalledTimes(1);
    expect(
      context.scheduling.audits.some(
        (audit) =>
          audit.action === "refund.reconciled" &&
          audit.redactedSummary.includes("completed"),
      ),
    ).toBe(true);

    const repeated = await context.refundService.reconcileRefund(
      ADMIN_ID,
      created.refund.id,
    );
    expect(repeated.outcome).toBe("terminal");
    expect(paymentOf(context).refundedAmountPoisha).toBe(90_000);
  });

  it("reconciles a provider-processing refund to failed without changing the payment", async () => {
    context.gateway.setOutcome({ status: "pending" });
    const created = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "reconcile-fail-1",
    });
    const gatewayRefundId = created.refund.gatewayRefundId!;
    context.gateway.setRefundOutcome(gatewayRefundId, {
      status: "failed",
      failureCode: "expired_or_canceled",
    });

    const reconciled = await context.refundService.reconcileRefund(
      ADMIN_ID,
      created.refund.id,
    );
    expect(reconciled.outcome).toBe("failed");
    expect(reconciled.refund.status).toBe("failed");
    expect(reconciled.refund.providerFailureCode).toBe("expired_or_canceled");
    expect(paymentOf(context).refundedAmountPoisha).toBe(0);
  });

  it("keeps a still-pending provider refund processing and records reconciliation state", async () => {
    context.gateway.setOutcome({ status: "pending" });
    const created = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "reconcile-pending-1",
    });

    const reconciled = await context.refundService.reconcileRefund(
      ADMIN_ID,
      created.refund.id,
    );
    expect(reconciled.outcome).toBe("pending");
    expect(reconciled.refund.status).toBe("processing");
    expect(reconciled.refund.lastReconciledAt).toBeDefined();
    expect(paymentOf(context).refundedAmountPoisha).toBe(0);
  });

  it("returns 502 on provider retrieval timeout without changing the refund", async () => {
    context.gateway.setOutcome({ status: "pending" });
    const created = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "reconcile-timeout-1",
    });
    context.gateway.failNextRetrieve = true;

    await expectAppError(
      context.refundService.reconcileRefund(ADMIN_ID, created.refund.id),
      502,
      "REFUND_PROVIDER_FAILED",
    );
    expect(context.refundRepository.refunds[0]?.status).toBe("processing");
    expect(paymentOf(context).refundedAmountPoisha).toBe(0);
  });

  it("keeps a refund unresolved when the provider record is missing", async () => {
    context.gateway.setOutcome({ status: "pending" });
    const created = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "reconcile-missing-1",
    });
    context.refundRepository.refunds[0]!.gatewayRefundId = "RFMISSING";

    const reconciled = await context.refundService.reconcileRefund(
      ADMIN_ID,
      created.refund.id,
    );
    expect(reconciled.outcome).toBe("provider_not_found");
    expect(reconciled.refund.status).toBe("processing");
    expect(paymentOf(context).refundedAmountPoisha).toBe(0);
  });

  it("does not apply a mismatched provider refund snapshot", async () => {
    context.gateway.setOutcome({ status: "pending" });
    const created = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "reconcile-mismatch-1",
    });
    context.gateway.tamperRefund(created.refund.gatewayRefundId!, {
      amountPoisha: 1,
    });

    const reconciled = await context.refundService.reconcileRefund(
      ADMIN_ID,
      created.refund.id,
    );
    expect(reconciled.outcome).toBe("mismatch");
    expect(reconciled.refund.status).toBe("processing");
    expect(paymentOf(context).refundedAmountPoisha).toBe(0);
    expect(
      context.scheduling.audits.some(
        (audit) =>
          audit.action === "refund.reconciled" &&
          audit.redactedSummary.includes("mismatch"),
      ),
    ).toBe(true);
  });

  it("resumes unfinished provider work on replay without creating a second refund", async () => {
    context.gateway.setOutcome({ status: "pending" });
    const created = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "replay-resume-1",
    });
    expect(created.providerStatus).toBe("processing");
    const createCallsBefore = context.gateway.calls.length;
    context.gateway.setRefundOutcome(created.refund.gatewayRefundId!, {
      status: "completed",
    });

    const replayed = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "replay-resume-1",
    });
    expect(replayed.providerStatus).toBe("completed");
    expect(replayed.refund.status).toBe("completed");
    expect(context.gateway.calls).toHaveLength(createCallsBefore);
    expect(context.refundRepository.refunds).toHaveLength(1);
    expect(paymentOf(context).refundedAmountPoisha).toBe(90_000);
  });

  it("re-drives provider creation for a pending refund with no provider identity", async () => {
    context.refundRepository.refunds.push({
      id: "660000000000000000000021",
      paymentId: PAYMENT_ID,
      appointmentId: APPOINTMENT_ID,
      patientId: PATIENT_ID,
      operatorId: OPERATOR_ID,
      amountPoisha: 40_000,
      currency: "BDT",
      idempotencyKey: "resume-pending-1",
      status: "pending",
      requestedBy: ADMIN_ID,
      createdAt: NOW,
      updatedAt: NOW,
    });

    const resumed = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 40_000,
      idempotencyKey: "resume-pending-1",
    });
    expect(context.gateway.calls).toHaveLength(1);
    expect(context.gateway.calls[0]?.refundId).toBe(
      "660000000000000000000021",
    );
    expect(resumed.providerStatus).toBe("completed");
    expect(paymentOf(context).refundedAmountPoisha).toBe(40_000);
  });

  it("replays a completed refund without contacting the provider", async () => {
    const created = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 10_000,
      idempotencyKey: "replay-terminal-1",
    });
    expect(created.providerStatus).toBe("completed");
    const createCallsBefore = context.gateway.calls.length;

    const replayed = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 10_000,
      idempotencyKey: "replay-terminal-1",
    });
    expect(replayed.providerStatus).toBe("replayed");
    expect(context.gateway.calls).toHaveLength(createCallsBefore);
  });

  it("serializes concurrent reconciliations so the payment is refunded once", async () => {
    context.gateway.setOutcome({ status: "pending" });
    const created = await context.refundService.createRefund(ADMIN_ID, {
      paymentId: PAYMENT_ID,
      amountPoisha: 90_000,
      idempotencyKey: "reconcile-concurrent-1",
    });
    context.gateway.setRefundOutcome(created.refund.gatewayRefundId!, {
      status: "completed",
    });

    const results = await Promise.allSettled([
      context.refundService.reconcileRefund(ADMIN_ID, created.refund.id),
      context.refundService.reconcileRefund(ADMIN_ID, created.refund.id),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled").length,
    ).toBeGreaterThanOrEqual(1);
    expect(paymentOf(context).refundedAmountPoisha).toBe(90_000);
    expect(context.refundRepository.refunds).toHaveLength(1);
  });
});
