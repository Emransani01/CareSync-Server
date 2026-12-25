import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { AppointmentService } from "../src/appointments/appointmentService.js";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import {
  getOutstandingCapturedAmountPoisha,
  hasOutstandingCapturedBalance,
} from "../src/payments/paymentStates.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { AppError } from "../src/utils/appError.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemoryPaymentRepository } from "./helpers/inMemoryPaymentRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const MONDAY_0900 = new Date("2026-08-03T03:00:00.000Z");
const MONDAY_0930 = new Date("2026-08-03T03:30:00.000Z");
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

interface ServiceContext {
  scheduling: InMemorySchedulingRepository;
  appointments: InMemoryAppointmentRepository;
  payments: InMemoryPaymentRepository;
  service: AppointmentService;
  operatorId: string;
  patientId: string;
  clinicId: string;
  departmentId: string;
}

function buildServiceContext(): ServiceContext {
  const scheduling = new InMemorySchedulingRepository(() => NOW);
  const departmentId = scheduling.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
  });
  const clinicId = scheduling.addClinic({
    name: "Synthetic Verified Clinic",
    city: "Dhaka",
    address: "1 Synthetic Road",
    verificationStatus: "verified",
  });
  const operatorId = "661000000000000000000001";
  const patientId = "661000000000000000000002";
  scheduling.addAccount({
    id: operatorId,
    name: "Synthetic Operator",
    role: "operator",
    status: "active",
  });
  scheduling.addProfile({
    userId: operatorId,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus: "verified",
  });
  scheduling.addAccount({
    id: patientId,
    name: "Synthetic Patient",
    role: "patient",
    status: "active",
  });

  const appointments = new InMemoryAppointmentRepository(scheduling, () => NOW);
  const payments = new InMemoryPaymentRepository(scheduling, () => NOW);
  const lockService = new ScheduleLockService({
    repository: scheduling,
    now: () => NOW,
  });
  const service = new AppointmentService({
    repository: appointments,
    lockService,
    payments,
    now: () => NOW,
  });
  return {
    scheduling,
    appointments,
    payments,
    service,
    operatorId,
    patientId,
    clinicId,
    departmentId,
  };
}

function seedAppointment(
  context: ServiceContext,
  options: { status?: "pending" | "confirmed"; bookingType?: "online" | "pay_at_clinic" } = {},
): { appointmentId: string; slotId: string; amountPoisha: number } {
  const appointmentId = new Types.ObjectId().toHexString();
  const slotId = new Types.ObjectId().toHexString();
  const amountPoisha = 150_000;
  const status = options.status ?? "confirmed";
  const bookingType = options.bookingType ?? "pay_at_clinic";
  context.scheduling.slots.push({
    id: slotId,
    operatorId: context.operatorId,
    clinicId: context.clinicId,
    departmentId: context.departmentId,
    availabilityRuleId: "681000000000000000000001",
    startsAt: MONDAY_0900,
    endsAt: MONDAY_0930,
    mode: "online",
    feePoisha: amountPoisha,
    status: status === "cancelled" ? "available" : "booked",
    createdAt: NOW,
    updatedAt: NOW,
  });
  context.appointments.appointments.push({
    id: appointmentId,
    patientId: context.patientId,
    operatorId: context.operatorId,
    clinicId: context.clinicId,
    departmentId: context.departmentId,
    slotId,
    mode: "online",
    status,
    attendance: "not_marked",
    startsAt: MONDAY_0900,
    endsAt: MONDAY_0930,
    consultationFeePoisha: amountPoisha,
    ...(bookingType === "online"
      ? { holdExpiresAt: new Date(NOW.getTime() + 10 * 60 * 1000) }
      : {}),
    ...(status === "confirmed" ? { confirmedAt: new Date(NOW) } : {}),
    createdAt: NOW,
    updatedAt: NOW,
  });
  return { appointmentId, slotId, amountPoisha };
}

function seedPayment(
  context: ServiceContext,
  input: {
    appointmentId: string;
    amountPoisha: number;
    status: "pending" | "paid" | "failed" | "cancelled" | "partially_refunded" | "refunded";
    refundedAmountPoisha?: number;
  },
): string {
  const id = new Types.ObjectId().toHexString();
  context.payments.payments.push({
    id,
    appointmentId: input.appointmentId,
    patientId: context.patientId,
    operatorId: context.operatorId,
    amountPoisha: input.amountPoisha,
    currency: "BDT",
    method: "stripe",
    status: input.status,
    tranId: `MN${id.toUpperCase()}`,
    refundedAmountPoisha: input.refundedAmountPoisha ?? 0,
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
  });
  return id;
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

describe("payment balance helpers", () => {
  it("counts only settled statuses and subtracts refunded amounts", () => {
    expect(
      getOutstandingCapturedAmountPoisha({
        status: "paid",
        amountPoisha: 150_000,
        refundedAmountPoisha: 0,
      }),
    ).toBe(150_000);
    expect(
      getOutstandingCapturedAmountPoisha({
        status: "partially_refunded",
        amountPoisha: 150_000,
        refundedAmountPoisha: 50_000,
      }),
    ).toBe(100_000);
    expect(
      hasOutstandingCapturedBalance({
        status: "refunded",
        amountPoisha: 150_000,
        refundedAmountPoisha: 150_000,
      }),
    ).toBe(false);
    expect(
      hasOutstandingCapturedBalance({
        status: "refunded",
        amountPoisha: 150_000,
        refundedAmountPoisha: 0,
      }),
    ).toBe(false);
    for (const status of ["pending", "failed", "cancelled"] as const) {
      expect(
        hasOutstandingCapturedBalance({
          status,
          amountPoisha: 150_000,
          refundedAmountPoisha: 0,
        }),
      ).toBe(false);
    }
  });
});

describe("appointment cancellation payment integrity", () => {
  it("blocks patient and operator cancellation while a captured balance is unrefunded", async () => {
    const context = buildServiceContext();
    const { appointmentId, slotId, amountPoisha } = seedAppointment(context, {
      status: "confirmed",
    });
    seedPayment(context, {
      appointmentId,
      amountPoisha,
      status: "partially_refunded",
      refundedAmountPoisha: 50_000,
    });

    for (const [actorId, role] of [
      [context.patientId, "patient"],
      [context.operatorId, "operator"],
    ] as const) {
      await expectAppError(
        context.service.cancelAppointment(
          actorId,
          role,
          appointmentId,
          { reason: "Synthetic cancellation" },
        ),
        409,
        "APPOINTMENT_REFUND_REQUIRED",
      );
    }

    const appointment = await context.appointments.findAppointmentById(
      appointmentId,
    );
    expect(appointment?.status).toBe("confirmed");
    expect(appointment?.cancelledAt).toBeUndefined();
    const slot = context.scheduling.slots.find((entry) => entry.id === slotId);
    expect(slot?.status).toBe("booked");
    expect(
      context.scheduling.audits.filter(
        (entry) => entry.action === "appointment.cancelled",
      ),
    ).toHaveLength(0);
  });

  it("allows cancellation after the captured balance is fully refunded", async () => {
    const context = buildServiceContext();
    const { appointmentId, amountPoisha } = seedAppointment(context, {
      status: "confirmed",
    });
    const paymentId = seedPayment(context, {
      appointmentId,
      amountPoisha,
      status: "refunded",
      refundedAmountPoisha: amountPoisha,
    });

    const cancelled = await context.service.cancelAppointment(
      context.patientId,
      "patient",
      appointmentId,
      { reason: "Refund already processed" },
    );
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancelledBy).toBe(context.patientId);
    expect(
      (await context.payments.findPaymentById(paymentId))?.status,
    ).toBe("refunded");
  });

  it("allows cancellation when a partially-refunded payment has no remaining balance", async () => {
    const context = buildServiceContext();
    const { appointmentId, amountPoisha } = seedAppointment(context, {
      status: "confirmed",
    });
    seedPayment(context, {
      appointmentId,
      amountPoisha,
      status: "partially_refunded",
      refundedAmountPoisha: amountPoisha,
    });

    const cancelled = await context.service.cancelAppointment(
      context.operatorId,
      "operator",
      appointmentId,
      {},
    );
    expect(cancelled.status).toBe("cancelled");
  });

  it("keeps cancellation working for unpaid and unsettled payments", async () => {
    for (const status of ["pending", "failed", "cancelled"] as const) {
      const context = buildServiceContext();
      const { appointmentId, amountPoisha } = seedAppointment(context, {
        status: "pending",
        bookingType: "pay_at_clinic",
      });
      seedPayment(context, { appointmentId, amountPoisha, status });

      const cancelled = await context.service.cancelAppointment(
        context.patientId,
        "patient",
        appointmentId,
        {},
      );
      expect(cancelled.status).toBe("cancelled");
    }
  });

  it("returns a safe 409 envelope from the HTTP API and never auto-refunds", async () => {
    const authRepository = new InMemoryAuthRepository(() => NOW);
    const operatorRepository = new InMemoryOperatorRepository(
      authRepository,
      () => NOW,
    );
    const schedulingRepository = new InMemorySchedulingRepository(() => NOW);
    const appointmentRepository = new InMemoryAppointmentRepository(
      schedulingRepository,
      () => NOW,
    );
    const paymentRepository = new InMemoryPaymentRepository(
      schedulingRepository,
      () => NOW,
    );
    const authService = new AuthService({
      repository: authRepository,
      config,
      now: () => NOW,
    });
    const user = await authRepository.createUser({
      name: "Synthetic Patient",
      email: "cancel-integrity@example.test",
      role: "patient",
      status: "active",
      emailVerified: true,
    });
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
    const operatorId = new Types.ObjectId().toHexString();
    schedulingRepository.addAccount({
      id: user.id,
      name: user.name,
      role: "patient",
      status: "active",
    });
    schedulingRepository.addAccount({
      id: operatorId,
      name: "Synthetic Operator",
      role: "operator",
      status: "active",
    });
    schedulingRepository.addProfile({
      userId: operatorId,
      departmentId,
      clinicIds: [clinicId],
      verificationStatus: "verified",
    });
    const appointmentId = new Types.ObjectId().toHexString();
    const slotId = new Types.ObjectId().toHexString();
    const amountPoisha = 150_000;
    schedulingRepository.slots.push({
      id: slotId,
      operatorId,
      clinicId,
      departmentId,
      availabilityRuleId: "681000000000000000000001",
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      mode: "online",
      feePoisha: amountPoisha,
      status: "booked",
      createdAt: NOW,
      updatedAt: NOW,
    });
    appointmentRepository.appointments.push({
      id: appointmentId,
      patientId: user.id,
      operatorId,
      clinicId,
      departmentId,
      slotId,
      mode: "online",
      status: "confirmed",
      attendance: "not_marked",
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      consultationFeePoisha: amountPoisha,
      confirmedAt: new Date(NOW),
      createdAt: NOW,
      updatedAt: NOW,
    });
    paymentRepository.payments.push({
      id: new Types.ObjectId().toHexString(),
      appointmentId,
      patientId: user.id,
      operatorId,
      amountPoisha,
      currency: "BDT",
      method: "stripe",
      status: "paid",
      tranId: "MNPAIDCANCELLATION",
      refundedAmountPoisha: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    const app = createApp({
      config,
      repository: authRepository,
      authService,
      discoveryRepository: new InMemoryDiscoveryRepository(),
      operatorRepository,
      schedulingRepository,
      appointmentRepository,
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
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const session = await authService.issueSessionForUser(user);
    const response = await fetch(
      `${baseUrl}/api/v1/appointments/${appointmentId}/cancel`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      },
    );
    const body = (await response.json()) as {
      success: boolean;
      error?: { code: string };
    };
    expect(response.status).toBe(409);
    expect(body).toMatchObject({
      success: false,
      error: { code: "APPOINTMENT_REFUND_REQUIRED" },
    });
    expect(JSON.stringify(body)).not.toMatch(/stripe|paymentIntent|secret/i);

    const stored = await appointmentRepository.findAppointmentById(appointmentId);
    expect(stored?.status).toBe("confirmed");
    expect(paymentRepository.payments).toHaveLength(1);
    expect(paymentRepository.payments[0]?.status).toBe("paid");
    expect(paymentRepository.payments[0]?.refundedAmountPoisha).toBe(0);
  });
});
