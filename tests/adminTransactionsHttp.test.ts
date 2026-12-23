import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import type { PaymentRecord } from "../src/payments/paymentRepository.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryPaymentRepository } from "./helpers/inMemoryPaymentRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-09-10T12:00:00.000Z");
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
  paymentRepository: InMemoryPaymentRepository;
  adminToken: string;
  operatorToken: string;
  patientToken: string;
}

function paymentRecord(
  overrides: Partial<PaymentRecord> & { id: string; appointmentId: string },
): PaymentRecord {
  return {
    patientId: new Types.ObjectId().toHexString(),
    operatorId: new Types.ObjectId().toHexString(),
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

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const schedulingRepository = new InMemorySchedulingRepository(now);
  const paymentRepository = new InMemoryPaymentRepository(
    schedulingRepository,
    now,
  );
  const authService = new AuthService({ repository: authRepository, config, now });

  const admin = await authRepository.createUser({
    name: "Synthetic Admin",
    email: "transactions-admin@example.test",
    role: "admin",
    status: "active",
    emailVerified: true,
  });
  const operator = await authRepository.createUser({
    name: "Synthetic Operator",
    email: "transactions-operator@example.test",
    role: "operator",
    status: "active",
    emailVerified: true,
  });
  const patient = await authRepository.createUser({
    name: "Synthetic Patient",
    email: "transactions-patient@example.test",
    role: "patient",
    status: "active",
    emailVerified: true,
  });
  const adminToken = (await authService.issueSessionForUser(admin)).accessToken;
  const operatorToken = (await authService.issueSessionForUser(operator)).accessToken;
  const patientToken = (await authService.issueSessionForUser(patient)).accessToken;

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    schedulingRepository,
    paymentRepository,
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
    paymentRepository,
    adminToken,
    operatorToken,
    patientToken,
  };
}

interface HttpResult {
  status: number;
  body: unknown;
  text: string;
}

async function request(
  baseUrl: string,
  path: string,
  token?: string,
): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text.length > 0 ? JSON.parse(text) : undefined,
    text,
  };
}

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({ success: false, error: { code } });
}

interface TransactionListData {
  items: Array<{
    id: string;
    transactionId: string | null;
    bookingReference: string;
    appointmentId: string;
    patientId: string;
    operatorId: string;
    amountPoisha: number;
    amount: { poisha: number; currency: string; amount: string; display: string };
    currency: string;
    method: string;
    status: string;
    tranId?: string;
    refundedAmountPoisha: number;
    createdAt: string;
  }>;
  pagination: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

function dataOf(result: HttpResult): TransactionListData {
  expect(result.status).toBe(200);
  const body = result.body as { success: true; data: TransactionListData };
  expect(body.success).toBe(true);
  return body.data;
}

describe("admin transaction audit HTTP endpoint", () => {
  it("requires an admin session and rejects non-admin roles", async () => {
    const context = await startTestApp();
    expectError(
      await request(context.baseUrl, "/api/v1/admin/transactions"),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions",
        context.patientToken,
      ),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions",
        context.operatorToken,
      ),
      403,
      "AUTH_FORBIDDEN",
    );
    const admin = await request(
      context.baseUrl,
      "/api/v1/admin/transactions",
      context.adminToken,
    );
    expect(admin.status).toBe(200);
    expect(dataOf(admin).items).toEqual([]);
  });

  it("lists platform-wide transactions newest first with safe fields, pagination, status, and Dhaka date filters", async () => {
    const context = await startTestApp();
    const appointmentOne = new Types.ObjectId().toHexString();
    const appointmentTwo = new Types.ObjectId().toHexString();
    const appointmentThree = new Types.ObjectId().toHexString();
    const appointmentFour = new Types.ObjectId().toHexString();
    const appointmentFive = new Types.ObjectId().toHexString();
    const records: PaymentRecord[] = [
      paymentRecord({
        id: new Types.ObjectId().toHexString(),
        appointmentId: appointmentOne,
        amountPoisha: 100_000,
        status: "paid",
        tranId: "MN-TRAN-1",
        stripeCheckoutSessionId: "cs_test_safe_1",
        stripePaymentIntentId: "pi_test_safe_1",
        paidAt: new Date("2026-09-01T10:05:00.000Z"),
        // 2026-09-01 16:00 Asia/Dhaka.
        createdAt: new Date("2026-09-01T10:00:00.000Z"),
        updatedAt: new Date("2026-09-01T10:05:00.000Z"),
      }),
      paymentRecord({
        id: new Types.ObjectId().toHexString(),
        appointmentId: appointmentTwo,
        amountPoisha: 50_000,
        status: "failed",
        tranId: "MN-TRAN-2",
        failedAt: new Date("2026-09-02T10:01:00.000Z"),
        createdAt: new Date("2026-09-02T10:00:00.000Z"),
        updatedAt: new Date("2026-09-02T10:01:00.000Z"),
      }),
      paymentRecord({
        id: new Types.ObjectId().toHexString(),
        appointmentId: appointmentThree,
        amountPoisha: 75_000,
        method: "pay_at_clinic",
        status: "refunded",
        tranId: "MN-TRAN-3",
        refundedAmountPoisha: 75_000,
        refundedAt: new Date("2026-09-03T11:00:00.000Z"),
        createdAt: new Date("2026-09-03T10:00:00.000Z"),
        updatedAt: new Date("2026-09-03T11:00:00.000Z"),
      }),
      paymentRecord({
        id: new Types.ObjectId().toHexString(),
        appointmentId: appointmentFour,
        amountPoisha: 25_000,
        status: "paid",
        tranId: "MN-TRAN-4",
        paidAt: new Date("2026-08-31T20:05:00.000Z"),
        // 2026-08-31 20:00 UTC = 2026-09-01 02:00 Asia/Dhaka.
        createdAt: new Date("2026-08-31T20:00:00.000Z"),
        updatedAt: new Date("2026-08-31T20:05:00.000Z"),
      }),
      paymentRecord({
        id: new Types.ObjectId().toHexString(),
        appointmentId: appointmentFive,
        amountPoisha: 10_000,
        method: "pay_at_clinic",
        status: "pending",
        createdAt: new Date("2026-09-05T10:00:00.000Z"),
        updatedAt: new Date("2026-09-05T10:00:00.000Z"),
      }),
    ];
    context.paymentRepository.payments.push(...records);
    const byAppointment = new Map(
      records.map((record) => [record.appointmentId, record]),
    );

    const firstPage = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?page=1&limit=2",
        context.adminToken,
      ),
    );
    expect(firstPage.items.map((item) => item.bookingReference)).toEqual([
      appointmentFive,
      appointmentThree,
    ]);
    expect(firstPage.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 5,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: false,
    });

    const secondPage = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?page=2&limit=2",
        context.adminToken,
      ),
    );
    expect(secondPage.items.map((item) => item.bookingReference)).toEqual([
      appointmentTwo,
      appointmentOne,
    ]);
    expect(secondPage.pagination).toMatchObject({
      page: 2,
      totalItems: 5,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: true,
    });

    const thirdPage = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?page=3&limit=2",
        context.adminToken,
      ),
    );
    expect(thirdPage.items.map((item) => item.bookingReference)).toEqual([
      appointmentFour,
    ]);
    expect(thirdPage.pagination).toMatchObject({
      page: 3,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    // Safe transaction fields: transaction ID, booking reference, amount.
    const firstItem = firstPage.items[0]!;
    expect(firstItem).toMatchObject({
      bookingReference: appointmentFive,
      appointmentId: appointmentFive,
      transactionId: null,
      amountPoisha: 10_000,
      status: "pending",
      method: "pay_at_clinic",
      currency: "BDT",
    });
    expect(firstItem.tranId).toBeUndefined();
    const paidItem = secondPage.items[1]!;
    const paidRecord = byAppointment.get(appointmentOne)!;
    expect(paidItem).toMatchObject({
      id: paidRecord.id,
      transactionId: "MN-TRAN-1",
      tranId: "MN-TRAN-1",
      bookingReference: appointmentOne,
      appointmentId: appointmentOne,
      patientId: paidRecord.patientId,
      operatorId: paidRecord.operatorId,
      amountPoisha: 100_000,
      amount: {
        poisha: 100_000,
        currency: "BDT",
        amount: "1,000.00",
        display: "BDT 1,000.00",
      },
      status: "paid",
      method: "stripe",
      createdAt: "2026-09-01T10:00:00.000Z",
    });
    expect(paidItem).not.toHaveProperty("passwordHash");
    expect(paidItem).not.toHaveProperty("stripeSecretKey");
    expect(paidItem).not.toHaveProperty("webhookSecret");

    // Status filters.
    const paidOnly = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?status=paid",
        context.adminToken,
      ),
    );
    expect(paidOnly.items.map((item) => item.bookingReference)).toEqual([
      appointmentOne,
      appointmentFour,
    ]);
    const failedOnly = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?status=failed",
        context.adminToken,
      ),
    );
    expect(failedOnly.items.map((item) => item.bookingReference)).toEqual([
      appointmentTwo,
    ]);
    const refundedOnly = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?status=refunded",
        context.adminToken,
      ),
    );
    expect(refundedOnly.items[0]).toMatchObject({
      bookingReference: appointmentThree,
      transactionId: "MN-TRAN-3",
      refundedAmountPoisha: 75_000,
    });

    // Inclusive Dhaka calendar-date filter: both records created on 2026-09-01
    // in Asia/Dhaka are returned (including the UTC Aug 31 record).
    const septemberFirst = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?from=2026-09-01&to=2026-09-01",
        context.adminToken,
      ),
    );
    expect(
      septemberFirst.items.map((item) => item.bookingReference),
    ).toEqual([appointmentOne, appointmentFour]);

    const fromOnly = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?from=2026-09-03",
        context.adminToken,
      ),
    );
    expect(fromOnly.items.map((item) => item.bookingReference)).toEqual([
      appointmentFive,
      appointmentThree,
    ]);

    const combined = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?status=paid&from=2026-09-01&to=2026-09-02",
        context.adminToken,
      ),
    );
    expect(combined.items.map((item) => item.bookingReference)).toEqual([
      appointmentOne,
      appointmentFour,
    ]);

    // Empty result.
    const empty = dataOf(
      await request(
        context.baseUrl,
        "/api/v1/admin/transactions?status=cancelled",
        context.adminToken,
      ),
    );
    expect(empty.items).toEqual([]);
    expect(empty.pagination).toEqual({
      page: 1,
      limit: 20,
      totalItems: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
    });

    // Validation failures and no sensitive configuration leakage.
    for (const query of [
      "status=unknown",
      "from=2026-9-1",
      "to=2026-02-30",
      "from=2026-09-05&to=2026-09-01",
      "page=0",
      "limit=101",
      "unexpected=true",
    ]) {
      expectError(
        await request(
          context.baseUrl,
          `/api/v1/admin/transactions?${query}`,
          context.adminToken,
        ),
        400,
        "VALIDATION_ERROR",
      );
    }
    const responseText = JSON.stringify(secondPage);
    expect(responseText).not.toMatch(
      /sk_test_caresync_test_only|whsec_caresync_test_only|pk_test_caresync_test_only|JWT_ACCESS_SECRET|AUTH_COOKIE_SECRET/i,
    );
  });
});
