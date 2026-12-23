import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { MockRefundGateway } from "../src/refunds/mockRefundGateway.js";
import { RefundService } from "../src/refunds/refundService.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemoryPaymentRepository } from "./helpers/inMemoryPaymentRepository.js";
import { InMemoryRefundRepository } from "./helpers/inMemoryRefundRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const PAYMENT_AMOUNT = 150_050;
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) continue;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

interface TestContext {
  baseUrl: string;
  schedulingRepository: InMemorySchedulingRepository;
  paymentRepository: InMemoryPaymentRepository;
  refundRepository: InMemoryRefundRepository;
  gateway: MockRefundGateway;
  authRepository: InMemoryAuthRepository;
  authService: AuthService;
}

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const operatorRepository = new InMemoryOperatorRepository(authRepository, now);
  const schedulingRepository = new InMemorySchedulingRepository(now);
  const paymentRepository = new InMemoryPaymentRepository(
    schedulingRepository,
    now,
  );
  const refundRepository = new InMemoryRefundRepository(
    paymentRepository,
    schedulingRepository,
    now,
  );
  const authService = new AuthService({ repository: authRepository, config, now });
  const lockService = new ScheduleLockService({
    repository: schedulingRepository,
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

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    discoveryRepository: new InMemoryDiscoveryRepository(),
    operatorRepository,
    schedulingRepository,
    scheduleLockService: lockService,
    paymentRepository,
    refundRepository,
    refundService,
    refundGateway: gateway,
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
    schedulingRepository,
    paymentRepository,
    refundRepository,
    gateway,
    authRepository,
    authService,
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
  const session = await context.authService.issueSessionForUser(user);
  context.schedulingRepository.addAccount({
    id: user.id,
    name: user.name,
    role,
    status: "active",
  });
  return { id: user.id, token: session.accessToken };
}

function seedPayment(
  context: TestContext,
  overrides: {
    status?: "pending" | "paid" | "failed" | "cancelled" | "partially_refunded" | "refunded";
    amountPoisha?: number;
    refundedAmountPoisha?: number;
  } = {},
): { id: string; patientId: string; operatorId: string } {
  const id = new Types.ObjectId().toHexString();
  const patientId = new Types.ObjectId().toHexString();
  const operatorId = new Types.ObjectId().toHexString();
  const amountPoisha = overrides.amountPoisha ?? PAYMENT_AMOUNT;
  context.paymentRepository.payments.push({
    id,
    appointmentId: new Types.ObjectId().toHexString(),
    patientId,
    operatorId,
    amountPoisha,
    currency: "BDT",
    method: "sslcommerz",
    status: overrides.status ?? "paid",
    tranId: `MN${new Types.ObjectId().toHexString().toUpperCase()}`,
    ...(overrides.status === undefined || overrides.status === "paid"
      ? { paidAt: new Date(NOW) }
      : {}),
    refundedAmountPoisha: overrides.refundedAmountPoisha ?? 0,
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
  });
  return { id, patientId, operatorId };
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
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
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

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({ success: false, error: { code } });
  expect(result.text).not.toMatch(/SENTINEL|passwordHash|client_secret/i);
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

describe("admin refund HTTP endpoints", () => {
  it("enforces admin authentication and role boundaries", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");
    const payment = seedPayment(context);

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        body: { paymentId: payment.id, amountPoisha: 1_000, idempotencyKey: "auth-1" },
      }),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        token: patient.token,
        body: { paymentId: payment.id, amountPoisha: 1_000, idempotencyKey: "auth-2" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        token: operator.token,
        body: { paymentId: payment.id, amountPoisha: 1_000, idempotencyKey: "auth-3" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", `/api/v1/admin/refunds/${payment.id}`, {
        token: patient.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
  });

  it("creates, replays, reads, and lists refunds through the admin API", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const payment = seedPayment(context);

    const created = await request(
      context.baseUrl,
      "POST",
      "/api/v1/admin/refunds",
      {
        token: admin.token,
        body: {
          paymentId: payment.id,
          amountPoisha: 50_050,
          reason: "Synthetic partial refund",
          notes: "Synthetic notes",
        },
        headers: { "idempotency-key": "http-refund-1" },
      },
    );
    expect(created.status).toBe(201);
    const creation = dataOf<{
      refund: {
        id: string;
        status: string;
        amountPoisha: number;
        amount: { display: string };
        idempotencyKey: string;
      };
      providerStatus: string;
    }>(created);
    expect(creation.providerStatus).toBe("completed");
    expect(creation.refund).toMatchObject({
      status: "completed",
      amountPoisha: 50_050,
      amount: { display: "BDT 500.50" },
      idempotencyKey: "http-refund-1",
    });
    expect(created.text).not.toMatch(/tranId|client_secret|SENTINEL/i);

    const replay = await request(
      context.baseUrl,
      "POST",
      "/api/v1/admin/refunds",
      {
        token: admin.token,
        body: {
          paymentId: payment.id,
          amountPoisha: 50_050,
        },
        headers: { "idempotency-key": "http-refund-1" },
      },
    );
    expect(replay.status).toBe(200);
    expect(
      dataOf<{ refund: { id: string }; providerStatus: string }>(replay),
    ).toMatchObject({
      refund: { id: creation.refund.id },
      providerStatus: "replayed",
    });
    expect(context.refundRepository.refunds).toHaveLength(1);

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        token: admin.token,
        body: { paymentId: payment.id, amountPoisha: 50_051 },
        headers: { "idempotency-key": "http-refund-1" },
      }),
      409,
      "IDEMPOTENCY_CONFLICT",
    );

    const read = await request(
      context.baseUrl,
      "GET",
      `/api/v1/admin/refunds/${creation.refund.id}`,
      { token: admin.token },
    );
    expect(read.status).toBe(200);
    expect(
      dataOf<{ refund: { id: string; status: string } }>(read).refund,
    ).toMatchObject({ id: creation.refund.id, status: "completed" });

    const list = await request(
      context.baseUrl,
      "GET",
      `/api/v1/admin/refunds/payment/${payment.id}`,
      { token: admin.token },
    );
    expect(list.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string }> }>(list).items.map((item) => item.id),
    ).toEqual([creation.refund.id]);

    expectError(
      await request(
        context.baseUrl,
        "GET",
        "/api/v1/admin/refunds/660000000000000000000099",
        { token: admin.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("validates refund input and reports non-refundable or over-limit payments safely", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const paid = seedPayment(context);
    const pending = seedPayment(context, { status: "pending" });

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        token: admin.token,
        body: { paymentId: paid.id, amountPoisha: 1_000 },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        token: admin.token,
        body: { paymentId: paid.id, amountPoisha: 0, idempotencyKey: "invalid-1" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        token: admin.token,
        body: {
          paymentId: "not-an-object-id",
          amountPoisha: 1_000,
          idempotencyKey: "invalid-2",
        },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        token: admin.token,
        body: {
          paymentId: pending.id,
          amountPoisha: 1_000,
          idempotencyKey: "pending-1",
        },
      }),
      409,
      "REFUND_PAYMENT_NOT_REFUNDABLE",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        token: admin.token,
        body: {
          paymentId: paid.id,
          amountPoisha: PAYMENT_AMOUNT + 1,
          idempotencyKey: "over-limit-1",
        },
      }),
      409,
      "REFUND_AMOUNT_EXCEEDS_REMAINING",
    );
  });

  it("reconciles a provider-processing refund and resumes it on replay", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const patient = await seedUser(context, "patient");
    const payment = seedPayment(context);
    context.gateway.setOutcome({ status: "pending" });

    const created = await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
      token: admin.token,
      body: {
        paymentId: payment.id,
        amountPoisha: 25_000,
        idempotencyKey: "reconcile-http-1",
      },
    });
    expect(created.status).toBe(202);
    const createdRefund = dataOf<{
      refund: { id: string; gatewayRefundId: string; status: string };
    }>(created).refund;
    expect(createdRefund.status).toBe("processing");

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/admin/refunds/${createdRefund.id}/reconcile`,
        { token: patient.token },
      ),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        "/api/v1/admin/refunds/not-an-id/reconcile",
        { token: admin.token },
      ),
      400,
      "VALIDATION_ERROR",
    );

    context.gateway.setRefundOutcome(createdRefund.gatewayRefundId, {
      status: "completed",
    });
    const reconciled = await request(
      context.baseUrl,
      "POST",
      `/api/v1/admin/refunds/${createdRefund.id}/reconcile`,
      { token: admin.token },
    );
    expect(reconciled.status).toBe(200);
    expect(dataOf<{ outcome: string }>(reconciled).outcome).toBe("completed");
    expect(
      context.paymentRepository.payments.find((entry) => entry.id === payment.id)
        ?.refundedAmountPoisha,
    ).toBe(25_000);

    // Same idempotency key on a new unfinished refund resumes provider work.
    context.gateway.setOutcome({ status: "pending" });
    const second = await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
      token: admin.token,
      body: {
        paymentId: payment.id,
        amountPoisha: 25_000,
        idempotencyKey: "replay-http-1",
      },
    });
    const secondRefund = dataOf<{
      refund: { id: string; gatewayRefundId: string };
    }>(second).refund;
    context.gateway.setRefundOutcome(secondRefund.gatewayRefundId, {
      status: "completed",
    });
    const replayed = await request(
      context.baseUrl,
      "POST",
      "/api/v1/admin/refunds",
      {
        token: admin.token,
        body: {
          paymentId: payment.id,
          amountPoisha: 25_000,
          idempotencyKey: "replay-http-1",
        },
      },
    );
    expect(replayed.status).toBe(201);
    expect(
      dataOf<{ providerStatus: string }>(replayed).providerStatus,
    ).toBe("completed");
  });

  it("returns 502 when the provider fails and leaves the payment unrefunded", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const payment = seedPayment(context);
    context.gateway.setOutcome({
      status: "failed",
      failureCode: "synthetic_declined",
    });

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/admin/refunds", {
        token: admin.token,
        body: {
          paymentId: payment.id,
          amountPoisha: 25_000,
          idempotencyKey: "failed-http-1",
        },
      }),
      502,
      "REFUND_PROVIDER_FAILED",
    );
    expect(context.refundRepository.refunds[0]?.status).toBe("failed");
    expect(
      context.paymentRepository.payments.find((entry) => entry.id === payment.id),
    ).toMatchObject({ status: "paid", refundedAmountPoisha: 0 });
  });
});
