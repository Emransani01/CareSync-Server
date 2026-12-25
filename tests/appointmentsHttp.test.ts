import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AppointmentService } from "../src/appointments/appointmentService.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { SchedulingService } from "../src/scheduling/schedulingService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const MONDAY_0900 = new Date("2026-08-03T03:00:00.000Z");
const MONDAY_0930 = new Date("2026-08-03T03:30:00.000Z");
const TUESDAY_0900 = new Date("2026-08-04T03:00:00.000Z");
const TUESDAY_0930 = new Date("2026-08-04T03:30:00.000Z");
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
  appointmentRepository: InMemoryAppointmentRepository;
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
  operatorRepository.addDepartment({
    id: departmentId,
    name: "Cardiology",
    slug: "cardiology",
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
    appointmentRepository,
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
  options: { verified?: boolean } = {},
): Promise<{ id: string; token: string }> {
  const user = await seedUser(context, "operator");
  const verificationStatus =
    options.verified === false ? "pending" : "verified";
  context.schedulingRepository.addProfile({
    userId: user.id,
    departmentId: context.departmentId,
    clinicIds: [context.clinicId],
    verificationStatus,
  });
  context.operatorRepository.addProfile({
    userId: user.id,
    departmentId: context.departmentId,
    verificationStatus,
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
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: response.status, body, text };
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

describe("appointment HTTP endpoints", () => {
  it("enforces authentication and role boundaries", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedOperator(context);
    const admin = await seedUser(context, "admin");

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/appointments", {
        body: { slotId: "690000000000000000000001", paymentMethod: "pay_at_clinic" },
      }),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/appointments", {
        body: { slotId: "690000000000000000000001", paymentMethod: "pay_at_clinic" },
      }),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/appointments", {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/appointments/queue", {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/operators/me/appointments", {
        token: patient.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/operators/me/appointments/queue", {
        token: admin.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    const queue = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/appointments/queue",
      { token: operator.token },
    );
    expect(queue.status).toBe(200);
  });

  it("runs booking, ownership, idempotency, lifecycle, cancellation, and reschedule flows", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const otherPatient = await seedUser(context, "patient");
    const operator = await seedOperator(context);
    const otherOperator = await seedOperator(context);
    const slotId = context.addSlot(MONDAY_0900, MONDAY_0930, 150_050);
    const slot = context.schedulingRepository.slots.find((entry) => entry.id === slotId);
    if (!slot) throw new Error("Expected slot.");
    slot.operatorId = operator.id;
    const targetSlotId = context.addSlot(TUESDAY_0900, TUESDAY_0930, 180_000);
    const targetSlot = context.schedulingRepository.slots.find(
      (entry) => entry.id === targetSlotId,
    );
    if (!targetSlot) throw new Error("Expected target slot.");
    targetSlot.operatorId = operator.id;
    const occupiedSlotId = context.addSlot(
      new Date("2026-08-04T04:00:00.000Z"),
      new Date("2026-08-04T04:30:00.000Z"),
    );
    const occupiedSlot = context.schedulingRepository.slots.find(
      (entry) => entry.id === occupiedSlotId,
    );
    if (!occupiedSlot) throw new Error("Expected occupied slot.");
    occupiedSlot.operatorId = operator.id;

    const invalid = await request(context.baseUrl, "POST", "/api/v1/appointments", {
      token: patient.token,
      body: { slotId, paymentMethod: "cash" },
    });
    expectError(invalid, 400, "VALIDATION_ERROR");

    // Online booking with Idempotency-Key header.
    const booked = await request(context.baseUrl, "POST", "/api/v1/appointments", {
      token: patient.token,
      body: { slotId, paymentMethod: "sslcommerz" },
      headers: { "idempotency-key": "http-book-1" },
    });
    expect(booked.status).toBe(201);
    const appointment = dataOf<{ appointment: Record<string, unknown> }>(booked)
      .appointment;
    expect(appointment).toMatchObject({
      slotId,
      status: "pending",
      bookingType: "online",
      consultationFeePoisha: 150_050,
      startsAtDhaka: "2026-08-03T09:00:00+06:00",
      holdExpiresAt: new Date(NOW.getTime() + 10 * 60 * 1000).toISOString(),
    });
    expect(booked.text).not.toMatch(/ownerToken|SENTINEL/);

    const replay = await request(context.baseUrl, "POST", "/api/v1/appointments", {
      token: patient.token,
      body: { slotId, paymentMethod: "sslcommerz" },
      headers: { "idempotency-key": "http-book-1" },
    });
    expect(replay.status).toBe(201);
    expect(dataOf<{ appointment: { id: string } }>(replay).appointment.id).toBe(
      appointment.id,
    );

    // Held slot disappears from public discovery.
    const publicList = await request(
      context.baseUrl,
      "GET",
      "/api/v1/slots?date=2026-08-03",
    );
    expect(dataOf<{ items: unknown[] }>(publicList).items).toHaveLength(0);

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/appointments", {
        token: otherPatient.token,
        body: { slotId, paymentMethod: "pay_at_clinic" },
      }),
      409,
      "SLOT_NOT_AVAILABLE",
    );

    const ownDetail = await request(
      context.baseUrl,
      "GET",
      `/api/v1/appointments/${String(appointment.id)}`,
      { token: patient.token },
    );
    expect(ownDetail.status).toBe(200);
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/appointments/${String(appointment.id)}`,
        { token: otherPatient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/appointments/${String(appointment.id)}/cancel`,
        { token: otherPatient.token, body: {} },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/operators/me/appointments/${String(appointment.id)}`,
        { token: otherOperator.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const patientList = await request(
      context.baseUrl,
      "GET",
      "/api/v1/appointments?status=pending&date=2026-08-03",
      { token: patient.token },
    );
    expect(patientList.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string }> }>(patientList).items.map((item) => item.id),
    ).toEqual([appointment.id]);

    const aliasList = await request(
      context.baseUrl,
      "GET",
      "/api/appointments?status=pending&date=2026-08-03",
      { token: patient.token },
    );
    expect(aliasList.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string }> }>(aliasList).items.map((item) => item.id),
    ).toEqual([appointment.id]);

    const operatorList = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/appointments?date=2026-08-03",
      { token: operator.token },
    );
    expect(operatorList.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string }> }>(operatorList).items.map((item) => item.id),
    ).toEqual([appointment.id]);

    const queue = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/appointments/queue?date=2026-08-03",
      { token: operator.token },
    );
    expect(queue.status).toBe(200);
    const queueData = dataOf<{
      date: string;
      items: Array<{ id: string; queuePosition: number; attendance: string }>;
    }>(queue);
    expect(queueData).toMatchObject({ date: "2026-08-03" });
    expect(queueData.items[0]).toMatchObject({
      id: appointment.id,
      queuePosition: 1,
      attendance: "not_marked",
    });

    // Patient cannot call operator start; operator can start only after payment confirmation.
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/operators/me/appointments/${String(appointment.id)}/start`,
        { token: patient.token },
      ),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/operators/me/appointments/${String(appointment.id)}/start`,
        { token: operator.token },
      ),
      409,
      "APPOINTMENT_INVALID_STATE",
    );

    // Confirm via the service boundary (Phase 8 exposes the payment workflow).
    await context.appointmentRepository.confirmAfterPayment({
      appointmentId: String(appointment.id),
      now: NOW,
      audit: {
        actorType: "system",
        action: "appointment.confirmed",
        entityType: "Appointment",
        redactedSummary: "Synthetic payment confirmation",
      },
      holdExpiredAudit: {
        actorType: "system",
        action: "appointment.hold_expired",
        entityType: "Appointment",
        redactedSummary: "Synthetic hold expiry",
      },
    });

    const started = await request(
      context.baseUrl,
      "POST",
      `/api/v1/operators/me/appointments/${String(appointment.id)}/start`,
      { token: operator.token },
    );
    expect(started.status).toBe(200);
    expect(dataOf<{ appointment: { status: string } }>(started).appointment.status).toBe(
      "in_progress",
    );

    const queueStarted = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/appointments/queue?date=2026-08-03",
      { token: operator.token },
    );
    // Starting the consultation does not derive attendance.
    expect(
      dataOf<{ items: Array<{ attendance: string }> }>(queueStarted).items[0]
        ?.attendance,
    ).toBe("not_marked");

    // Attendance is persisted explicitly by the owning operator.
    const attendancePath = `/api/v1/operators/me/appointments/${String(appointment.id)}/attendance`;
    expectError(
      await request(context.baseUrl, "PATCH", attendancePath, {
        token: patient.token,
        body: { attendance: "present" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "PATCH", attendancePath, {
        token: otherOperator.token,
        body: { attendance: "present" },
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "PATCH", attendancePath, {
        token: operator.token,
        body: { attendance: "waiting" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "PATCH", attendancePath, {
        token: operator.token,
        body: { attendance: "present", status: "completed" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    const marked = await request(context.baseUrl, "PATCH", attendancePath, {
      token: operator.token,
      body: { attendance: "present" },
    });
    expect(marked.status).toBe(200);
    const markedBody = dataOf<{
      appointment: {
        attendance: string;
        attendanceMarkedAt?: string;
        attendanceMarkedBy?: string;
        status: string;
      };
    }>(marked).appointment;
    expect(markedBody).toMatchObject({
      attendance: "present",
      attendanceMarkedBy: operator.id,
      status: "in_progress",
    });
    expect(markedBody.attendanceMarkedAt).toBeDefined();

    const queueMarked = await request(
      context.baseUrl,
      "GET",
      "/api/v1/operators/me/appointments/queue?date=2026-08-03",
      { token: operator.token },
    );
    expect(
      dataOf<{ items: Array<{ attendance: string }> }>(queueMarked).items[0]
        ?.attendance,
    ).toBe("present");

    const completed = await request(
      context.baseUrl,
      "POST",
      `/api/v1/operators/me/appointments/${String(appointment.id)}/complete`,
      { token: operator.token },
    );
    expect(completed.status).toBe(200);
    expect(dataOf<{ appointment: { status: string } }>(completed).appointment.status).toBe(
      "completed",
    );

    // Pay-at-Clinic booking can be started directly.
    const payAtClinicBooking = await request(
      context.baseUrl,
      "POST",
      "/api/v1/appointments",
      {
        token: otherPatient.token,
        body: { slotId: occupiedSlotId, paymentMethod: "pay_at_clinic" },
      },
    );
    expect(payAtClinicBooking.status).toBe(201);
    const payAtClinic = dataOf<{ appointment: { id: string } }>(payAtClinicBooking)
      .appointment;
    const payAtClinicStarted = await request(
      context.baseUrl,
      "POST",
      `/api/v1/operators/me/appointments/${payAtClinic.id}/start`,
      { token: operator.token },
    );
    expect(payAtClinicStarted.status).toBe(200);

    // Reschedule the original booking is no longer possible (completed); book
    // a fresh Pay-at-Clinic pending booking and reschedule it instead.
    const rescheduleSourceSlot = context.addSlot(
      new Date("2026-08-04T05:00:00.000Z"),
      new Date("2026-08-04T05:30:00.000Z"),
    );
    const source = context.schedulingRepository.slots.find(
      (entry) => entry.id === rescheduleSourceSlot,
    );
    if (!source) throw new Error("Expected source slot.");
    source.operatorId = operator.id;
    const sourceBooking = await request(
      context.baseUrl,
      "POST",
      "/api/v1/appointments",
      {
        token: patient.token,
        body: { slotId: rescheduleSourceSlot, paymentMethod: "pay_at_clinic" },
      },
    );
    const sourceAppointment = dataOf<{ appointment: { id: string } }>(sourceBooking)
      .appointment;
    const rescheduled = await request(
      context.baseUrl,
      "POST",
      `/api/v1/appointments/${sourceAppointment.id}/reschedule`,
      {
        token: patient.token,
        body: { targetSlotId },
        headers: { "idempotency-key": "http-resched-1" },
      },
    );
    expect(rescheduled.status).toBe(200);
    expect(
      dataOf<{ appointment: Record<string, unknown> }>(rescheduled).appointment,
    ).toMatchObject({
      slotId: targetSlotId,
      status: "pending",
      bookingType: "pay_at_clinic",
      consultationFeePoisha: 180_000,
      rescheduledFromAppointmentId: sourceAppointment.id,
    });

    // Cancel another pending Pay-at-Clinic appointment as the operator.
    const cancellableSlotId = context.addSlot(
      new Date("2026-08-04T06:00:00.000Z"),
      new Date("2026-08-04T06:30:00.000Z"),
    );
    const cancellableSlot = context.schedulingRepository.slots.find(
      (entry) => entry.id === cancellableSlotId,
    );
    if (!cancellableSlot) throw new Error("Expected cancellable slot.");
    cancellableSlot.operatorId = operator.id;
    const cancellableBooking = await request(
      context.baseUrl,
      "POST",
      "/api/v1/appointments",
      {
        token: otherPatient.token,
        body: { slotId: cancellableSlotId, paymentMethod: "pay_at_clinic" },
      },
    );
    const cancellable = dataOf<{ appointment: { id: string } }>(cancellableBooking)
      .appointment;
    const cancelled = await request(
      context.baseUrl,
      "POST",
      `/api/v1/operators/me/appointments/${cancellable.id}/cancel`,
      { token: operator.token, body: { reason: "Synthetic operator cancellation" } },
    );
    expect(cancelled.status).toBe(200);
    expect(dataOf<{ appointment: { status: string } }>(cancelled).appointment.status).toBe(
      "cancelled",
    );

    // Patient cancel own rescheduled booking releases the slot.
    const cancelledByPatient = await request(
      context.baseUrl,
      "POST",
      `/api/v1/appointments/${dataOf<{ appointment: { id: string } }>(rescheduled).appointment.id}/cancel`,
      { token: patient.token, body: { reason: "Synthetic patient cancellation" } },
    );
    expect(cancelledByPatient.status).toBe(200);
    const releasedSlot = context.schedulingRepository.slots.find(
      (entry) => entry.id === targetSlotId,
    );
    expect(releasedSlot?.status).toBe("available");

    const sourceDetail = await request(
      context.baseUrl,
      "GET",
      `/api/v1/operators/me/appointments/${sourceAppointment.id}`,
      { token: operator.token },
    );
    expect(sourceDetail.status).toBe(200);
    expect(
      dataOf<{ appointment: { status: string } }>(sourceDetail).appointment.status,
    ).toBe("cancelled");
  });

  it("rejects booking slots of unverified operators and invalid queries", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const unverified = await seedOperator(context, { verified: false });
    const slotId = context.addSlot(MONDAY_0900, MONDAY_0930);
    const slot = context.schedulingRepository.slots.find((entry) => entry.id === slotId);
    if (!slot) throw new Error("Expected slot.");
    slot.operatorId = unverified.id;

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/appointments", {
        token: patient.token,
        body: { slotId, paymentMethod: "pay_at_clinic" },
      }),
      409,
      "SLOT_NOT_AVAILABLE",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/appointments?date=2026-08-03&from=2026-08-03T00:00:00.000Z", {
        token: patient.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/appointments?limit=51", {
        token: patient.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/appointments/not-an-id", {
        token: patient.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
  });
});
