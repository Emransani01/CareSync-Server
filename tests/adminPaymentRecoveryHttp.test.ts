import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import type { PaymentStatus } from "../src/models/shared/enums.js";
import type { PaymentRecord } from "../src/payments/paymentRepository.js";
import { PaymentRecoveryService } from "../src/payments/paymentRecoveryService.js";
import type { PaymentService } from "../src/payments/paymentService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryPaymentRecoveryRepository } from "./helpers/inMemoryPaymentRecoveryRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];

const PAYMENT_ID = "690000000000000000000001";
const APPOINTMENT_ID = "690000000000000000000002";
const PATIENT_ID = "690000000000000000000003";
const OPERATOR_ID = "690000000000000000000004";
const AMOUNT_POISHA = 150_050;

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

interface TestContext {
  baseUrl: string;
  authRepository: InMemoryAuthRepository;
  recoveryRepository: InMemoryPaymentRecoveryRepository;
  reconcilePayment: ReturnType<typeof vi.fn>;
  recoveryId: string;
  setPaymentStatus: (status: PaymentStatus) => void;
}

async function startTestApp(
  options: { paymentStatus?: PaymentStatus } = {},
): Promise<TestContext> {
  const authRepository = new InMemoryAuthRepository(() => NOW);
  const recoveryRepository = new InMemoryPaymentRecoveryRepository(() => NOW);
  const authService = new AuthService({
    repository: authRepository,
    config,
    now: () => NOW,
  });

  let paymentStatus: PaymentStatus = options.paymentStatus ?? "paid";
  const payment: PaymentRecord = {
    id: PAYMENT_ID,
    appointmentId: APPOINTMENT_ID,
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    amountPoisha: AMOUNT_POISHA,
    currency: "BDT",
    method: "stripe",
    status: paymentStatus,
    tranId: `MN${"A".repeat(32)}`,
    stripeCheckoutSessionId: "cs_test_recovery",
    stripePaymentIntentId: "pi_test_recovery",
    paidAt: NOW,
    refundedAmountPoisha: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const recoveryService = new PaymentRecoveryService({
    repository: recoveryRepository,
    payments: {
      findPaymentById: async (paymentId) =>
        paymentId === PAYMENT_ID
          ? { ...payment, status: paymentStatus }
          : null,
    },
    now: () => NOW,
  });

  const reconcilePayment = vi.fn(async () => ({
    payment: { id: PAYMENT_ID, status: "paid" },
    appointment: null,
    outcome: "reconciled_paid",
  }));
  const paymentService = {
    reconcilePayment,
  } as unknown as PaymentService;

  const recovery = await recoveryRepository.createOrGet({
    dedupeKey: `late_paid_booking_not_confirmed:${PAYMENT_ID}`,
    reason: "late_paid_booking_not_confirmed",
    paymentId: PAYMENT_ID,
    appointmentId: APPOINTMENT_ID,
    provider: "stripe",
    tranId: payment.tranId,
    stripeCheckoutSessionId: payment.stripeCheckoutSessionId,
    stripePaymentIntentId: payment.stripePaymentIntentId,
    amountPoisha: AMOUNT_POISHA,
    currency: "BDT",
    details: "Payment was captured but the booking could not be confirmed.",
    audit: {
      actorType: "system",
      action: "payment.recovery.opened",
      entityType: "PaymentRecovery",
      redactedSummary: "Payment recovery opened",
    },
  });

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    paymentService,
    paymentRecoveryService: recoveryService,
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
    recoveryRepository,
    reconcilePayment,
    recoveryId: recovery.id,
    setPaymentStatus: (status) => {
      paymentStatus = status;
    },
  };
}

async function seedUser(
  context: TestContext,
  role: "admin" | "operator" | "patient",
): Promise<{ id: string; token: string }> {
  const suffix = new Types.ObjectId().toHexString();
  const user = await context.authRepository.createUser({
    name: `Synthetic ${role}`,
    email: `${role}-${suffix}@example.test`,
    role,
    status: "active",
    emailVerified: true,
  });
  const authService = new AuthService({
    repository: context.authRepository,
    config,
    now: () => NOW,
  });
  const issued = await authService.issueSessionForUser(user);
  return { id: user.id, token: issued.accessToken };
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
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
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
  expect(result.body).toMatchObject({ success: false, error: { code } });
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

const RECOVERIES = "/api/v1/admin/payments/recoveries";
const acknowledgement = {
  paymentId: PAYMENT_ID,
  amountPoisha: AMOUNT_POISHA,
};

describe("admin payment recovery endpoints", () => {
  it("requires authentication", async () => {
    const context = await startTestApp();
    const paymentId = new Types.ObjectId().toHexString();
    for (const [method, path, body] of [
      ["POST", `/api/v1/admin/payments/${paymentId}/reconcile`, undefined],
      ["GET", RECOVERIES, undefined],
      ["GET", `${RECOVERIES}/${context.recoveryId}`, undefined],
      [
        "POST",
        `${RECOVERIES}/${context.recoveryId}/resolve`,
        { status: "resolved", note: "Reviewed" },
      ],
    ] as const) {
      expectError(
        await request(context.baseUrl, method, path, {
          ...(body !== undefined ? { body } : {}),
        }),
        401,
        "AUTH_REQUIRED",
      );
    }
  });

  it("blocks non-admin roles", async () => {
    const context = await startTestApp();
    for (const role of ["patient", "operator"] as const) {
      const actor = await seedUser(context, role);
      expectError(
        await request(context.baseUrl, "GET", RECOVERIES, {
          token: actor.token,
        }),
        403,
        "AUTH_FORBIDDEN",
      );
      expectError(
        await request(
          context.baseUrl,
          "POST",
          `${RECOVERIES}/${context.recoveryId}/resolve`,
          {
            token: actor.token,
            body: {
              status: "resolved",
              note: "Reviewed",
              acknowledge: acknowledgement,
            },
          },
        ),
        403,
        "AUTH_FORBIDDEN",
      );
    }
    expect(context.recoveryRepository.records[0]?.status).toBe("open");
  });

  it("lists and inspects recoveries with metadata-only audits", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");

    const list = await request(context.baseUrl, "GET", RECOVERIES, {
      token: admin.token,
    });
    expect(list.status).toBe(200);
    const page = dataOf<{
      items: Array<{ id: string; reason: string; status: string }>;
      pagination: { totalItems: number };
    }>(list);
    expect(page.items).toEqual([
      expect.objectContaining({
        id: context.recoveryId,
        reason: "late_paid_booking_not_confirmed",
        status: "open",
      }),
    ]);
    expect(page.pagination.totalItems).toBe(1);
    expect(list.text).not.toContain("dedupeKey");
    expect(list.text).not.toMatch(/sk_test|whsec_/i);

    const filtered = await request(
      context.baseUrl,
      "GET",
      `${RECOVERIES}?status=open&reason=late_paid_booking_not_confirmed`,
      { token: admin.token },
    );
    expect(dataOf<{ items: unknown[] }>(filtered).items).toHaveLength(1);

    const detail = await request(
      context.baseUrl,
      "GET",
      `${RECOVERIES}/${context.recoveryId}`,
      { token: admin.token },
    );
    expect(
      dataOf<{ recovery: { id: string; status: string } }>(detail).recovery,
    ).toMatchObject({ id: context.recoveryId, status: "open" });

    const actions = context.recoveryRepository.audits.map(
      (audit) => audit.action,
    );
    expect(actions).toContain("payment.recovery.listed");
    expect(actions).toContain("payment.recovery.viewed");
  });

  it("requires a note, acknowledgement, and resolved financial state", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const resolve = (body: unknown) =>
      request(
        context.baseUrl,
        "POST",
        `${RECOVERIES}/${context.recoveryId}/resolve`,
        { token: admin.token, body },
      );

    expectError(await resolve({ status: "resolved" }), 400, "VALIDATION_ERROR");
    expectError(
      await resolve({ status: "resolved", note: "   " }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await resolve({ status: "resolved", note: "Reviewed" }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await resolve({
        status: "resolved",
        note: "Reviewed",
        acknowledge: { ...acknowledgement, amountPoisha: AMOUNT_POISHA - 1 },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await resolve({
        status: "resolved",
        note: "Reviewed",
        acknowledge: acknowledgement,
      }),
      409,
      "PAYMENT_RECOVERY_UNRESOLVED",
    );
    expectError(
      await resolve({
        status: "ignored",
        note: "Ignoring",
        acknowledge: acknowledgement,
      }),
      409,
      "PAYMENT_RECOVERY_UNRESOLVED",
    );

    context.setPaymentStatus("refunded");
    const resolved = await resolve({
      status: "resolved",
      note: "Refund confirmed in provider ledger",
      acknowledge: acknowledgement,
    });
    expect(resolved.status).toBe(200);
    expect(
      dataOf<{ recovery: { status: string } }>(resolved).recovery.status,
    ).toBe("resolved");

    expectError(
      await resolve({
        status: "resolved",
        note: "Again",
        acknowledge: acknowledgement,
      }),
      409,
      "PAYMENT_RECOVERY_INVALID_TRANSITION",
    );
  });

  it("allows an explicitly acknowledged manual override of an unresolved payment", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");

    const result = await request(
      context.baseUrl,
      "POST",
      `${RECOVERIES}/${context.recoveryId}/resolve`,
      {
        token: admin.token,
        body: {
          status: "ignored",
          note: "Reviewed Stripe dashboard; refund issued manually (provider ref recorded offline)",
          acknowledge: acknowledgement,
          overrideUnresolved: true,
        },
      },
    );
    expect(result.status).toBe(200);
    expect(
      dataOf<{ recovery: { status: string } }>(result).recovery.status,
    ).toBe("ignored");
    expect(JSON.stringify(context.recoveryRepository.audits)).toContain(
      "override",
    );
  });

  it("allows ignoring a recovery with no linked payment", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const unknown = await context.recoveryRepository.createOrGet({
      dedupeKey: "unknown_paid_event:evt_synthetic_1",
      reason: "unknown_paid_event",
      provider: "stripe",
      providerEventId: "evt_synthetic_1",
      amountPoisha: 100,
      currency: "BDT",
      audit: {
        actorType: "system",
        action: "payment.recovery.opened",
        entityType: "PaymentRecovery",
        redactedSummary: "Payment recovery opened",
      },
    });

    const result = await request(
      context.baseUrl,
      "POST",
      `${RECOVERIES}/${unknown.id}/resolve`,
      {
        token: admin.token,
        body: { status: "ignored", note: "Unrelated synthetic test event" },
      },
    );
    expect(result.status).toBe(200);
    expect(
      dataOf<{ recovery: { status: string } }>(result).recovery.status,
    ).toBe("ignored");
  });

  it("validates identifiers and rejects unknown records", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");

    expectError(
      await request(context.baseUrl, "GET", `${RECOVERIES}/not-an-id`, {
        token: admin.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${RECOVERIES}/${new Types.ObjectId().toHexString()}`,
        { token: admin.token },
      ),
      404,
      "PAYMENT_RECOVERY_NOT_FOUND",
    );
  });

  it("runs admin-triggered reconciliation", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const paymentId = new Types.ObjectId().toHexString();

    const result = await request(
      context.baseUrl,
      "POST",
      `/api/v1/admin/payments/${paymentId}/reconcile`,
      { token: admin.token },
    );
    expect(result.status).toBe(200);
    expect(dataOf<{ outcome: string }>(result).outcome).toBe("reconciled_paid");
    expect(context.reconcilePayment).toHaveBeenCalledWith(
      admin.id,
      paymentId,
    );
  });
});
