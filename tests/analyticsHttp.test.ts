import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AnalyticsService } from "../src/analytics/analyticsService.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAnalyticsRepository } from "./helpers/inMemoryAnalyticsRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import type { PaymentRecord } from "../src/payments/paymentRepository.js";
import type { RefundRecord } from "../src/refunds/refundRepository.js";
import type { ReviewRecord } from "../src/reviews/reviewRepository.js";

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

function expectError(
  result: { status: number; body: unknown },
  status: number,
  code: string,
): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({ success: false, error: { code } });
}

describe("operator analytics HTTP endpoint", () => {
  it("requires an operator session, scopes results to the session operator, and exposes the v1 and compatibility routes", async () => {
    const now = () => NOW;
    const authRepository = new InMemoryAuthRepository(now);
    const authService = new AuthService({ repository: authRepository, config, now });
    const operatorRepository = new InMemoryOperatorRepository(
      authRepository,
      now,
    );

    const operator = await authRepository.createUser({
      name: "Synthetic Operator",
      email: "analytics-operator@example.test",
      role: "operator",
      status: "active",
      emailVerified: true,
    });
    const otherOperator = await authRepository.createUser({
      name: "Synthetic Other Operator",
      email: "analytics-other-operator@example.test",
      role: "operator",
      status: "active",
      emailVerified: true,
    });
    const patient = await authRepository.createUser({
      name: "Synthetic Patient",
      email: "analytics-patient@example.test",
      role: "patient",
      status: "active",
      emailVerified: true,
    });
    const admin = await authRepository.createUser({
      name: "Synthetic Admin",
      email: "analytics-admin@example.test",
      role: "admin",
      status: "active",
      emailVerified: true,
    });
    const operatorToken = (await authService.issueSessionForUser(operator)).accessToken;
    const otherToken = (await authService.issueSessionForUser(otherOperator)).accessToken;
    const patientToken = (await authService.issueSessionForUser(patient)).accessToken;
    const adminToken = (await authService.issueSessionForUser(admin)).accessToken;

    const patientId = patient.id;
    const clinicId = new Types.ObjectId().toHexString();
    const departmentId = operatorRepository.addDepartment({
      name: "Cardiology",
      slug: "cardiology",
    });
    for (const account of [operator, otherOperator]) {
      operatorRepository.addProfile({
        userId: account.id,
        departmentId,
        verificationStatus: "verified",
      });
    }
    const appointments: AppointmentRecord[] = [
      {
        id: new Types.ObjectId().toHexString(),
        patientId,
        operatorId: operator.id,
        clinicId,
        departmentId,
        slotId: new Types.ObjectId().toHexString(),
        mode: "online",
        status: "completed",
        attendance: "not_marked",
        startsAt: NOW,
        endsAt: new Date(NOW.getTime() + 30 * 60_000),
        consultationFeePoisha: 100_000,
        completedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    const payments: PaymentRecord[] = [
      {
        id: new Types.ObjectId().toHexString(),
        appointmentId: appointments[0]!.id,
        patientId,
        operatorId: operator.id,
        amountPoisha: 100_000,
        currency: "BDT",
        method: "sslcommerz",
        status: "paid",
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: new Types.ObjectId().toHexString(),
        appointmentId: new Types.ObjectId().toHexString(),
        patientId,
        operatorId: otherOperator.id,
        amountPoisha: 500_000,
        currency: "BDT",
        method: "pay_at_clinic",
        status: "paid",
        refundedAmountPoisha: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    const refunds: RefundRecord[] = [
      {
        id: new Types.ObjectId().toHexString(),
        paymentId: payments[0]!.id,
        appointmentId: appointments[0]!.id,
        patientId,
        operatorId: operator.id,
        amountPoisha: 25_000,
        currency: "BDT",
        idempotencyKey: "analytics-refund-1",
        status: "completed",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    const reviews: ReviewRecord[] = [
      {
        id: new Types.ObjectId().toHexString(),
        appointmentId: appointments[0]!.id,
        patientId,
        operatorId: operator.id,
        clinicId,
        rating: 4,
        status: "approved",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const analyticsRepository = new InMemoryAnalyticsRepository({
      appointments,
      payments,
      refunds,
      reviews,
      users: [admin, operator, otherOperator, patient].map((user) => ({
        id: user.id,
        role: user.role,
        status: user.status,
      })),
      departments: [
        { id: departmentId, name: "Cardiology", slug: "cardiology" },
      ],
    });
    const analyticsService = new AnalyticsService({
      repository: analyticsRepository,
      now,
    });
    const app = createApp({
      config,
      repository: authRepository,
      authService,
      analyticsRepository,
      analyticsService,
      operatorRepository,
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
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const call = async (path: string, token?: string) => {
      const response = await fetch(`${baseUrl}${path}`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      const text = await response.text();
      return {
        status: response.status,
        body: text.length > 0 ? JSON.parse(text) : undefined,
        text,
      };
    };

    expectError(await call("/api/v1/analytics/operator"), 401, "AUTH_REQUIRED");
    expectError(
      await call("/api/v1/analytics/operator", patientToken),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await call("/api/v1/analytics/operator", adminToken),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await call("/api/analytics/operator", patientToken),
      403,
      "AUTH_FORBIDDEN",
    );

    const v1 = await call(
      `/api/v1/analytics/operator?operatorId=${otherOperator.id}`,
      operatorToken,
    );
    expect(v1.status).toBe(200);
    const data = (v1.body as {
      success: true;
      data: {
        analytics: {
          operatorId: string;
          collections: {
            grossPoisha: number;
            refundsPoisha: number;
            netPoisha: number;
          };
          rating: { averageRating: number; reviewCount: number };
        };
      };
    }).data.analytics;
    // Query parameters must not switch the operator scope away from the session.
    expect(data.operatorId).toBe(operator.id);
    expect(data.collections).toMatchObject({
      grossPoisha: 100_000,
      refundsPoisha: 25_000,
      netPoisha: 75_000,
    });
    expect(data.rating).toMatchObject({ averageRating: 4, reviewCount: 1 });
    expect(v1.text).not.toContain(otherOperator.id);

    const alias = await call("/api/analytics/operator", operatorToken);
    expect(alias.status).toBe(200);
    expect((alias.body as { data: unknown }).data).toEqual(
      (v1.body as { data: unknown }).data,
    );

    // The other operator sees only their own Pay-at-Clinic collection.
    const other = await call("/api/v1/analytics/operator", otherToken);
    expect(other.status).toBe(200);
    const otherData = (other.body as {
      data: { analytics: { operatorId: string; collections: { grossPoisha: number } } };
    }).data.analytics;
    expect(otherData.operatorId).toBe(otherOperator.id);
    expect(otherData.collections.grossPoisha).toBe(500_000);

    // Admin global analytics is admin-only.
    expectError(await call("/api/v1/admin/analytics"), 401, "AUTH_REQUIRED");
    expectError(
      await call("/api/v1/admin/analytics", patientToken),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await call("/api/v1/admin/analytics", operatorToken),
      403,
      "AUTH_FORBIDDEN",
    );
    const adminAnalyticsResponse = await call(
      "/api/v1/admin/analytics",
      adminToken,
    );
    expect(adminAnalyticsResponse.status).toBe(200);
    const adminAnalytics = (adminAnalyticsResponse.body as {
      success: true;
      data: {
        analytics: {
          revenue: {
            grossPoisha: number;
            onlinePaidPoisha: number;
            payAtClinicCollectedPoisha: number;
            refundsPoisha: number;
            netPoisha: number;
          };
          users: {
            total: number;
            byRole: { admin: number; operator: number; patient: number };
          };
          appointments: { active: { total: number } };
          topDepartments: Array<{
            departmentId: string;
            name: string;
            totalAppointments: number;
          }>;
        };
      };
    }).data.analytics;
    expect(adminAnalytics.revenue).toMatchObject({
      grossPoisha: 600_000,
      onlinePaidPoisha: 100_000,
      payAtClinicCollectedPoisha: 500_000,
      refundsPoisha: 25_000,
      netPoisha: 575_000,
    });
    expect(adminAnalytics.users).toMatchObject({
      total: 4,
      byRole: { admin: 1, operator: 2, patient: 1 },
    });
    expect(adminAnalytics.appointments.active.total).toBe(0);
    expect(adminAnalytics.topDepartments).toEqual([
      {
        departmentId,
        name: "Cardiology",
        slug: "cardiology",
        totalAppointments: 1,
        completedAppointments: 1,
        activeAppointments: 0,
        cancelledAppointments: 0,
      },
    ]);
    expect(adminAnalyticsResponse.text).not.toMatch(
      /passwordHash|JWT_ACCESS_SECRET|AUTH_COOKIE_SECRET|STRIPE_SECRET_KEY/i,
    );
  });
});
