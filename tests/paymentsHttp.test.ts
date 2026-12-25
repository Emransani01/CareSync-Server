import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AppointmentService } from "../src/appointments/appointmentService.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { PaymentService } from "../src/payments/paymentService.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { SchedulingService } from "../src/scheduling/schedulingService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { FakeStripeGateway } from "./helpers/fakeStripeGateway.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemoryPaymentRecoveryRepository } from "./helpers/inMemoryPaymentRecoveryRepository.js";
import { InMemoryPaymentRepository } from "./helpers/inMemoryPaymentRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const MONDAY_0900 = new Date("2026-08-03T03:00:00.000Z");
const MONDAY_0930 = new Date("2026-08-03T03:30:00.000Z");
const MONDAY_1000 = new Date("2026-08-03T04:00:00.000Z");
const MONDAY_1030 = new Date("2026-08-03T04:30:00.000Z");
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
  gateway: FakeStripeGateway;
  authRepository: InMemoryAuthRepository;
  operatorRepository: InMemoryOperatorRepository;
  authService: AuthService;
  departmentId: string;
  clinicId: string;
  addSlot: (startsAt: Date, endsAt: Date, feePoisha?: number) => string;
}

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const operatorRepository = new InMemoryOperatorRepository(authRepository, now);
  const discoveryRepository = new InMemoryDiscoveryRepository();
  const schedulingRepository = new InMemorySchedulingRepository(now);
  const appointmentRepository = new InMemoryAppointmentRepository(
    schedulingRepository,
    now,
  );
  const paymentRepository = new InMemoryPaymentRepository(
    schedulingRepository,
    now,
  );
  const authService = new AuthService({ repository: authRepository, config, now });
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
  const paymentRecoveries = new InMemoryPaymentRecoveryRepository(now);
  const paymentService = new PaymentService({
    repository: paymentRepository,
    appointmentRepository,
    appointmentService,
    gateway,
    recoveries: paymentRecoveries,
    now,
  });

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    discoveryRepository,
    operatorRepository,
    schedulingRepository,
    scheduleLockService: lockService,
    schedulingService,
    appointmentRepository,
    appointmentService,
    paymentRepository,
    paymentService,
    paymentGateway: gateway,
    paymentRecoveryRepository: paymentRecoveries,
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

  const departmentId = schedulingRepository.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
  });
  const clinicId = schedulingRepository.addClinic({
    name: "Synthetic Verified Clinic",
    city: "Dhaka",
    address: "1 Synthetic Road",
    verificationStatus: "verified",
  });

  let slotSequence = 0;
  const addSlot = (startsAt: Date, endsAt: Date, feePoisha = 150_000) => {
    slotSequence += 1;
    const id = new Types.ObjectId(
      `69000000000000000000${String(slotSequence).padStart(4, "0")}`,
    ).toHexString();
    schedulingRepository.slots.push({
      id,
      operatorId: "placeholder",
      clinicId,
      departmentId,
      availabilityRuleId: "680000000000000000000001",
      startsAt,
      endsAt,
      mode: "online",
      feePoisha,
      status: "available",
      createdAt: NOW,
      updatedAt: NOW,
    });
    return id;
  };

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    schedulingRepository,
    paymentRepository,
    gateway,
    authRepository,
    operatorRepository,
    authService,
    departmentId,
    clinicId,
    addSlot,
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

async function seedOperator(
  context: TestContext,
): Promise<{ id: string; token: string }> {
  const user = await seedUser(context, "operator");
  context.schedulingRepository.addProfile({
    userId: user.id,
    departmentId: context.departmentId,
    clinicIds: [context.clinicId],
    verificationStatus: "verified",
  });
  context.operatorRepository.addProfile({
    userId: user.id,
    departmentId: context.departmentId,
    verificationStatus: "verified",
  });
  return user;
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
  context: TestContext,
  tranId: string,
  options: Parameters<FakeStripeGateway["buildWebhook"]>[1] = {},
): Promise<HttpResult> {
  const signed = context.gateway.buildWebhook(tranId, options);
  return request(
    context.baseUrl,
    "POST",
    "/api/v1/payments/stripe/webhook",
    {
      rawBody: signed.payload,
      headers: { "stripe-signature": signed.signature },
    },
  );
}

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({ success: false, error: { code } });
  expect(result.text).not.toMatch(/SENTINEL|passwordHash|ownerToken/i);
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

async function seedAppointment(
  context: TestContext,
): Promise<{ appointmentId: string; token: string; slotId: string }> {
  const patient = await seedUser(context, "patient");
  const operator = await seedOperator(context);
  const slotId = context.addSlot(MONDAY_0900, MONDAY_0930, 150_050);
  const slot = context.schedulingRepository.slots.find(
    (entry) => entry.id === slotId,
  );
  if (!slot) throw new Error("Expected slot.");
  slot.operatorId = operator.id;
  const booked = await request(context.baseUrl, "POST", "/api/v1/appointments", {
    token: patient.token,
    body: { slotId, paymentMethod: "stripe" },
  });
  expect(booked.status).toBe(201);
  const appointment = dataOf<{ appointment: { id: string } }>(booked).appointment;
  return { appointmentId: appointment.id, token: patient.token, slotId };
}

describe("payment HTTP endpoints", () => {
  it("enforces patient authentication and role boundaries", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedOperator(context);
    const admin = await seedUser(context, "admin");

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/payments/initiate", {
        body: { appointmentId: "690000000000000000000001" },
      }),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/payments/initiate", {
        token: operator.token,
        body: { appointmentId: "690000000000000000000001" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/payments/initiate", {
        token: admin.token,
        body: { appointmentId: "690000000000000000000001" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/payments/initiate", {
        token: patient.token,
        body: { appointmentId: "not-an-object-id" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        "/api/v1/payments/690000000000000000000001",
        { token: patient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/payments/me"),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/payments/me", {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/payments/me", {
        token: admin.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
  });

  it("paginates only the authenticated patient's payment history", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const otherPatient = await seedUser(context, "patient");
    const operator = await seedOperator(context);
    const base = new Date("2026-09-10T08:00:00.000Z");

    const addPayment = (
      patientId: string,
      hoursAgo: number,
      status: "paid" | "refunded",
    ): string => {
      const id = new Types.ObjectId().toHexString();
      const createdAt = new Date(base.getTime() - hoursAgo * 3_600_000);
      context.paymentRepository.payments.push({
        id,
        appointmentId: new Types.ObjectId().toHexString(),
        patientId,
        operatorId: operator.id,
        amountPoisha: 150_000,
        currency: "BDT",
        method: "stripe",
        status,
        tranId: `PATIENT-ME-${id}`,
        paidAt: createdAt,
        refundedAmountPoisha: status === "refunded" ? 150_000 : 0,
        ...(status === "refunded" ? { refundedAt: createdAt } : {}),
        createdAt,
        updatedAt: createdAt,
      });
      return id;
    };

    const newestId = addPayment(patient.id, 1, "paid");
    const middleId = addPayment(patient.id, 2, "refunded");
    const oldestId = addPayment(patient.id, 3, "paid");
    const otherPatientPaymentId = addPayment(otherPatient.id, 0, "paid");

    const firstPage = await request(
      context.baseUrl,
      "GET",
      "/api/v1/payments/me?page=1&limit=2",
      { token: patient.token },
    );
    expect(firstPage.status).toBe(200);
    const pageOne = dataOf<{
      items: Array<{
        id: string;
        patientId: string;
        status: string;
        appointmentId: string;
      }>;
      pagination: {
        page: number;
        limit: number;
        totalItems: number;
        totalPages: number;
        hasNextPage: boolean;
        hasPreviousPage: boolean;
      };
    }>(firstPage);
    expect(pageOne.items.map((item) => item.id)).toEqual([
      newestId,
      middleId,
    ]);
    expect(pageOne.items.every((item) => item.patientId === patient.id)).toBe(
      true,
    );
    expect(pageOne.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });

    const secondPage = await request(
      context.baseUrl,
      "GET",
      "/api/v1/payments/me?page=2&limit=2",
      { token: patient.token },
    );
    expect(secondPage.status).toBe(200);
    const pageTwo = dataOf<{
      items: Array<{ id: string; patientId: string }>;
      pagination: {
        page: number;
        totalItems: number;
        totalPages: number;
        hasNextPage: boolean;
        hasPreviousPage: boolean;
      };
    }>(secondPage);
    expect(pageTwo.items.map((item) => item.id)).toEqual([oldestId]);
    expect(pageTwo.items[0]?.patientId).toBe(patient.id);
    expect(pageTwo.pagination).toMatchObject({
      page: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const otherPage = await request(
      context.baseUrl,
      "GET",
      "/api/v1/payments/me",
      { token: otherPatient.token },
    );
    expect(otherPage.status).toBe(200);
    const otherResult = dataOf<{
      items: Array<{ id: string; patientId: string }>;
      pagination: {
        page: number;
        limit: number;
        totalItems: number;
        totalPages: number;
      };
    }>(otherPage);
    expect(otherResult.items.map((item) => item.id)).toEqual([
      otherPatientPaymentId,
    ]);
    expect(otherResult.items[0]?.patientId).toBe(otherPatient.id);
    expect(otherResult.pagination).toEqual({
      page: 1,
      limit: 10,
      totalItems: 1,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });

    const patientPages = JSON.stringify([pageOne, pageTwo]);
    expect(patientPages).not.toContain(otherPatientPaymentId);
  });

  it("rejects patient payment-history queries that try to override identity or bounds", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const otherPatient = await seedUser(context, "patient");

    for (const query of [
      `patientId=${otherPatient.id}`,
      "page=0",
      "limit=101",
      "unexpected=true",
    ]) {
      expectError(
        await request(
          context.baseUrl,
          "GET",
          `/api/v1/payments/me?${query}`,
          { token: patient.token },
        ),
        400,
        "VALIDATION_ERROR",
      );
    }
  });

  it("initiates Stripe Checkout, verifies via signed webhook, hides ownership, and is idempotent", async () => {
    const context = await startTestApp();
    const seeded = await seedAppointment(context);
    const otherPatient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");

    const initiated = await request(
      context.baseUrl,
      "POST",
      "/api/v1/payments/initiate",
      {
        token: seeded.token,
        body: { appointmentId: seeded.appointmentId },
        headers: { "idempotency-key": "http-pay-1" },
      },
    );
    expect(initiated.status).toBe(201);
    const initiation = dataOf<{
      payment: {
        id: string;
        appointmentId: string;
        amountPoisha: number;
        status: string;
        tranId: string;
        stripeCheckoutSessionId?: string;
        method: string;
      };
      checkout: { provider: string; redirectUrl: string; sessionId?: string };
      reused: boolean;
    }>(initiated);
    expect(initiation.payment).toMatchObject({
      appointmentId: seeded.appointmentId,
      amountPoisha: 150_050,
      status: "pending",
      method: "stripe",
      stripeCheckoutSessionId: `cs_test_${initiation.payment.tranId}`,
    });
    expect(initiation.checkout.provider).toBe("stripe");
    expect(initiation.checkout.sessionId).toBe(
      initiation.payment.stripeCheckoutSessionId,
    );
    expect(initiation.checkout.redirectUrl).toBe(
      `https://checkout.stripe.test/pay/cs_test_${initiation.payment.tranId}`,
    );
    expect(initiated.text).not.toMatch(
      /ownerToken|SENTINEL|client_secret|sk_test|whsec/i,
    );

    const replay = await request(
      context.baseUrl,
      "POST",
      "/api/v1/payments/initiate",
      {
        token: seeded.token,
        body: { appointmentId: seeded.appointmentId },
        headers: { "idempotency-key": "http-pay-1" },
      },
    );
    expect(replay.status).toBe(201);
    expect(
      dataOf<{ payment: { id: string }; reused: boolean }>(replay),
    ).toMatchObject({
      payment: { id: initiation.payment.id },
      reused: true,
    });
    expect(context.paymentRepository.payments).toHaveLength(1);

    const own = await request(
      context.baseUrl,
      "GET",
      `/api/v1/payments/${initiation.payment.id}`,
      { token: seeded.token },
    );
    expect(own.status).toBe(200);
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/payments/${initiation.payment.id}`,
        { token: otherPatient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/payments/${initiation.payment.id}`,
        { token: operator.token },
      ),
      403,
      "AUTH_FORBIDDEN",
    );

    const list = await request(
      context.baseUrl,
      "GET",
      `/api/v1/payments/appointments/${seeded.appointmentId}`,
      { token: seeded.token },
    );
    expect(
      dataOf<{ items: Array<{ id: string }> }>(list).items.map((item) => item.id),
    ).toEqual([initiation.payment.id]);

    context.gateway.setOutcome(initiation.payment.tranId, {
      status: "paid",
      paidAt: NOW,
    });
    const ipn = await deliverStripeWebhook(
      context,
      initiation.payment.tranId,
    );
    expect(ipn.status).toBe(200);
    const verified = dataOf<{
      outcome: string;
      payment: { status: string; stripePaymentIntentId?: string };
      appointment: { id: string; status: string } | null;
    }>(ipn);
    expect(verified).toMatchObject({
      outcome: "confirmed",
      payment: {
        status: "paid",
        stripePaymentIntentId: `pi_test_${initiation.payment.tranId}`,
      },
      appointment: { id: seeded.appointmentId, status: "confirmed" },
    });

    const duplicate = await deliverStripeWebhook(
      context,
      initiation.payment.tranId,
    );
    expect(duplicate.status).toBe(200);
    expect(
      dataOf<{ outcome: string; payment: { status: string } }>(duplicate),
    ).toMatchObject({ outcome: "confirmed", payment: { status: "paid" } });
    expect(context.paymentRepository.payments).toHaveLength(1);
    expect(
      context.schedulingRepository.audits.filter(
        (audit) => audit.action === "payment.paid",
      ),
    ).toHaveLength(1);
  });

  it("never trusts browser status/amount fields, rejects invalid signatures, and rejects tampered provider data", async () => {
    const context = await startTestApp();
    const seeded = await seedAppointment(context);
    const initiated = await request(
      context.baseUrl,
      "POST",
      "/api/v1/payments/initiate",
      { token: seeded.token, body: { appointmentId: seeded.appointmentId } },
    );
    const tranId = dataOf<{ payment: { tranId: string } }>(initiated).payment
      .tranId;

    // Unsigned or forged payloads never reach the payment state machine.
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/payments/stripe/webhook", {
        rawBody: JSON.stringify({ tranId, status: "paid", amountPoisha: 1 }),
      }),
      400,
      "PAYMENT_WEBHOOK_SIGNATURE_INVALID",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/payments/stripe/webhook", {
        rawBody: JSON.stringify({ tranId, status: "paid", amountPoisha: 1 }),
        headers: { "stripe-signature": "t=1,v1=forged" },
      }),
      400,
      "PAYMENT_WEBHOOK_SIGNATURE_INVALID",
    );

    const unknown = await deliverStripeWebhook(context, "MNUNKNOWN");
    expect(unknown.status).toBe(200);
    expect(
      dataOf<{ outcome: string; payment: null }>(unknown),
    ).toMatchObject({ outcome: "ignored_unknown_payment", payment: null });
    expect(context.paymentRepository.payments[0]?.status).toBe("pending");

    context.gateway.setOutcome(tranId, { status: "paid", paidAt: NOW });
    context.gateway.tamperVerification(tranId, { amountPoisha: 1 });
    expectError(
      await deliverStripeWebhook(context, tranId),
      400,
      "PAYMENT_VERIFICATION_FAILED",
    );
    expect(context.paymentRepository.payments[0]?.status).toBe("pending");
  });

  it("reconciles a pending payment only through the admin-only endpoint", async () => {
    const context = await startTestApp();
    const seeded = await seedAppointment(context);
    const admin = await seedUser(context, "admin");

    const initiated = await request(
      context.baseUrl,
      "POST",
      "/api/v1/payments/initiate",
      {
        token: seeded.token,
        body: { appointmentId: seeded.appointmentId },
      },
    );
    expect(initiated.status).toBe(201);
    const payment = dataOf<{ payment: { id: string; tranId: string } }>(
      initiated,
    ).payment;
    context.gateway.setOutcome(payment.tranId, {
      status: "paid",
      paidAt: NOW,
    });

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/admin/payments/${payment.id}/reconcile`,
        { token: seeded.token },
      ),
      403,
      "AUTH_FORBIDDEN",
    );

    const reconciled = await request(
      context.baseUrl,
      "POST",
      `/api/v1/admin/payments/${payment.id}/reconcile`,
      { token: admin.token },
    );
    expect(reconciled.status).toBe(200);
    const result = dataOf<{
      outcome: string;
      payment: { status: string };
    }>(reconciled);
    expect(result.outcome).toBe("reconciled_paid");
    expect(result.payment.status).toBe("paid");
  });

  it("lets the owning operator record a Pay-at-Clinic collection idempotently", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedOperator(context);
    const otherOperator = await seedOperator(context);
    const admin = await seedUser(context, "admin");

    const slotId = context.addSlot(MONDAY_0900, MONDAY_0930, 150_050);
    const slot = context.schedulingRepository.slots.find(
      (entry) => entry.id === slotId,
    );
    if (!slot) throw new Error("Expected slot.");
    slot.operatorId = operator.id;
    slot.mode = "in_person";
    const booked = await request(context.baseUrl, "POST", "/api/v1/appointments", {
      token: patient.token,
      body: { slotId, paymentMethod: "pay_at_clinic" },
    });
    expect(booked.status).toBe(201);
    const appointmentId = dataOf<{ appointment: { id: string } }>(booked)
      .appointment.id;

    const path = `/api/v1/operators/me/appointments/${appointmentId}/pay-at-clinic`;
    expectError(await request(context.baseUrl, "POST", path), 401, "AUTH_REQUIRED");
    expectError(
      await request(context.baseUrl, "POST", path, { token: patient.token }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", path, { token: admin.token }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", path, { token: otherOperator.token }),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const collected = await request(context.baseUrl, "POST", path, {
      token: operator.token,
    });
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
      appointmentId,
      amountPoisha: 150_050,
      currency: "BDT",
      method: "pay_at_clinic",
      status: "paid",
      paidAt: NOW.toISOString(),
    });

    const replay = await request(context.baseUrl, "POST", path, {
      token: operator.token,
    });
    expect(replay.status).toBe(200);
    const replayResult = dataOf<{
      payment: { id: string };
      collected: boolean;
    }>(replay);
    expect(replayResult.collected).toBe(false);
    expect(replayResult.payment.id).toBe(result.payment.id);
    expect(context.paymentRepository.payments).toHaveLength(1);
    expect(
      context.schedulingRepository.audits.filter(
        (audit) => audit.action === "payment.pay_at_clinic_collected",
      ),
    ).toHaveLength(1);

    const payments = await request(
      context.baseUrl,
      "GET",
      `/api/v1/payments/appointments/${appointmentId}`,
      { token: patient.token },
    );
    expect(payments.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string; method: string }> }>(payments).items,
    ).toEqual([
      expect.objectContaining({ id: result.payment.id, method: "pay_at_clinic" }),
    ]);

    const appointmentState = await request(
      context.baseUrl,
      "GET",
      `/api/v1/appointments/${appointmentId}`,
      { token: patient.token },
    );
    expect(
      dataOf<{ appointment: { status: string } }>(appointmentState).appointment
        .status,
    ).toBe("pending");

    // Online (hold-based) appointments cannot be collected as Pay-at-Clinic.
    const onlineSlotId = context.addSlot(MONDAY_1000, MONDAY_1030, 150_000);
    const onlineSlot = context.schedulingRepository.slots.find(
      (entry) => entry.id === onlineSlotId,
    );
    if (!onlineSlot) throw new Error("Expected slot.");
    onlineSlot.operatorId = operator.id;
    const onlineBooked = await request(
      context.baseUrl,
      "POST",
      "/api/v1/appointments",
      {
        token: patient.token,
        body: { slotId: onlineSlotId, paymentMethod: "stripe" },
      },
    );
    expect(onlineBooked.status).toBe(201);
    const onlineAppointmentId = dataOf<{ appointment: { id: string } }>(
      onlineBooked,
    ).appointment.id;
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/operators/me/appointments/${onlineAppointmentId}/pay-at-clinic`,
        { token: operator.token },
      ),
      409,
      "PAYMENT_NOT_ELIGIBLE",
    );
  });
});
