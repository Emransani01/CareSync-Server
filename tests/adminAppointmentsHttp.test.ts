import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AppointmentService } from "../src/appointments/appointmentService.js";
import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryAuditLogRepository } from "./helpers/inMemoryAuditLogRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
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
  appointmentRepository: InMemoryAppointmentRepository;
  auditRepository: InMemoryAuditLogRepository;
  admin: { id: string; token: string };
  patient: { id: string; token: string };
  operator: { id: string; token: string };
}

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const schedulingRepository = new InMemorySchedulingRepository(now);
  const appointmentRepository = new InMemoryAppointmentRepository(
    schedulingRepository,
    now,
  );
  const auditRepository = new InMemoryAuditLogRepository(now);
  const authService = new AuthService({ repository: authRepository, config, now });
  const lockService = new ScheduleLockService({
    repository: schedulingRepository,
    now,
  });
  const appointmentService = new AppointmentService({
    repository: appointmentRepository,
    lockService,
    audit: auditRepository,
    now,
  });

  const seedUser = async (role: "admin" | "patient" | "operator") => {
    const suffix = new Types.ObjectId().toHexString();
    const user = await authRepository.createUser({
      name: `Synthetic ${role}`,
      email: `admin-appointments-${role}-${suffix}@example.test`,
      role,
      status: "active",
      emailVerified: true,
    });
    const session = await authService.issueSessionForUser(user);
    return { id: user.id, token: session.accessToken };
  };
  const admin = await seedUser("admin");
  const patient = await seedUser("patient");
  const operator = await seedUser("operator");

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    schedulingRepository,
    appointmentRepository,
    appointmentService,
    auditLogRepository: auditRepository,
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
    appointmentRepository,
    auditRepository,
    admin,
    patient,
    operator,
  };
}

function seedAppointment(
  context: TestContext,
  input: {
    id?: string;
    patientId: string;
    operatorId: string;
    clinicId: string;
    departmentId: string;
    status: AppointmentRecord["status"];
    startsAt: Date;
    cancellationReason?: string;
  },
): AppointmentRecord {
  const id = input.id ?? new Types.ObjectId().toHexString();
  const record: AppointmentRecord = {
    id,
    patientId: input.patientId,
    operatorId: input.operatorId,
    clinicId: input.clinicId,
    departmentId: input.departmentId,
    slotId: new Types.ObjectId().toHexString(),
    mode: "online",
    status: input.status,
    attendance: "not_marked",
    startsAt: input.startsAt,
    endsAt: new Date(input.startsAt.getTime() + 30 * 60 * 1000),
    consultationFeePoisha: 150_000,
    holdExpiresAt: new Date(input.startsAt.getTime() - 5 * 60 * 1000),
    ...(input.status === "cancelled"
      ? {
          cancelledAt: new Date(input.startsAt.getTime() - 60 * 60 * 1000),
          cancelledBy: input.patientId,
          ...(input.cancellationReason
            ? { cancellationReason: input.cancellationReason }
            : {}),
        }
      : {}),
    createdAt: new Date("2026-07-20T10:00:00.000Z"),
    updatedAt: new Date("2026-07-20T10:00:00.000Z"),
  };
  context.appointmentRepository.appointments.push(record);
  return record;
}

interface HttpResult {
  status: number;
  body: unknown;
  text: string;
}

async function request(
  context: TestContext,
  path: string,
  token?: string,
): Promise<HttpResult> {
  const response = await fetch(`${context.baseUrl}${path}`, {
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

interface AppointmentItem {
  id: string;
  patientId: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  slotId: string;
  status: string;
  attendance: string;
  bookingType: string;
  consultationFeePoisha: number;
  startsAt: string;
  startsAtDhaka: string;
  cancellationReason?: string;
}

interface AppointmentListData {
  items: AppointmentItem[];
  pagination: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

function listDataOf(result: HttpResult): AppointmentListData {
  expect(result.status).toBe(200);
  const body = result.body as {
    success: true;
    data: AppointmentListData;
  };
  expect(body.success).toBe(true);
  return body.data;
}

function detailAppointmentOf(result: HttpResult): AppointmentItem {
  expect(result.status).toBe(200);
  const body = result.body as {
    success: true;
    data: { appointment: AppointmentItem };
  };
  expect(body.success).toBe(true);
  return body.data.appointment;
}

interface SeededWorld {
  context: TestContext;
  appointments: {
    a: AppointmentRecord;
    b: AppointmentRecord;
    c: AppointmentRecord;
    d: AppointmentRecord;
  };
  patientOneId: string;
  patientTwoId: string;
  operatorOneId: string;
  operatorTwoId: string;
  clinicOneId: string;
  clinicTwoId: string;
  departmentOneId: string;
  departmentTwoId: string;
}

async function seedWorld(): Promise<SeededWorld> {
  const context = await startTestApp();
  const patientOneId = new Types.ObjectId().toHexString();
  const patientTwoId = new Types.ObjectId().toHexString();
  const operatorOneId = new Types.ObjectId().toHexString();
  const operatorTwoId = new Types.ObjectId().toHexString();
  const clinicOneId = new Types.ObjectId().toHexString();
  const clinicTwoId = new Types.ObjectId().toHexString();
  const departmentOneId = new Types.ObjectId().toHexString();
  const departmentTwoId = new Types.ObjectId().toHexString();

  // Asia/Dhaka dates: Mon 03, Tue 04, Wed 05, Thu 06 August 2026.
  const a = seedAppointment(context, {
    patientId: patientOneId,
    operatorId: operatorOneId,
    clinicId: clinicOneId,
    departmentId: departmentOneId,
    status: "confirmed",
    startsAt: new Date("2026-08-03T03:00:00.000Z"),
  });
  const b = seedAppointment(context, {
    patientId: patientTwoId,
    operatorId: operatorOneId,
    clinicId: clinicOneId,
    departmentId: departmentOneId,
    status: "completed",
    startsAt: new Date("2026-08-04T03:00:00.000Z"),
  });
  const c = seedAppointment(context, {
    patientId: patientOneId,
    operatorId: operatorTwoId,
    clinicId: clinicTwoId,
    departmentId: departmentTwoId,
    status: "confirmed",
    startsAt: new Date("2026-08-05T03:00:00.000Z"),
  });
  const d = seedAppointment(context, {
    patientId: patientTwoId,
    operatorId: operatorTwoId,
    clinicId: clinicTwoId,
    departmentId: departmentTwoId,
    status: "cancelled",
    startsAt: new Date("2026-08-06T03:00:00.000Z"),
    cancellationReason: "Synthetic admin oversight cancellation reason",
  });
  return {
    context,
    appointments: { a, b, c, d },
    patientOneId,
    patientTwoId,
    operatorOneId,
    operatorTwoId,
    clinicOneId,
    clinicTwoId,
    departmentOneId,
    departmentTwoId,
  };
}

describe("admin appointment oversight HTTP endpoints", () => {
  it("requires an admin session and rejects non-admin roles", async () => {
    const context = await startTestApp();
    expectError(
      await request(context, "/api/v1/admin/appointments"),
      401,
      "AUTH_REQUIRED",
    );
    for (const token of [context.patient.token, context.operator.token]) {
      expectError(
        await request(context, "/api/v1/admin/appointments", token),
        403,
        "AUTH_FORBIDDEN",
      );
    }
    const admin = await request(
      context,
      "/api/v1/admin/appointments",
      context.admin.token,
    );
    expect(admin.status).toBe(200);
    expect(listDataOf(admin)).toMatchObject({
      items: [],
      pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 },
    });
    // The authenticated admin bootstrap above seeded the admin's scheduling
    // account only in auth; no appointment data is required for access control.
    expect(context.appointmentRepository.appointments).toHaveLength(0);
  });

  it("lists platform-wide appointments with safe fields, sorting, pagination, and strict filters", async () => {
    const { context, appointments, patientOneId, patientTwoId, operatorTwoId, clinicOneId, clinicTwoId, departmentOneId, departmentTwoId } =
      await seedWorld();

    const all = await request(
      context,
      "/api/v1/admin/appointments",
      context.admin.token,
    );
    const allData = listDataOf(all);
    expect(allData.items.map((item) => item.id)).toEqual([
      appointments.d.id,
      appointments.c.id,
      appointments.b.id,
      appointments.a.id,
    ]);
    expect(allData.pagination).toEqual({
      page: 1,
      limit: 20,
      totalItems: 4,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    expect(all.text).not.toMatch(/_id|__v|ownerToken|stripe|paymentIntent/i);
    expect(allData.items[0]).toMatchObject({
      id: appointments.d.id,
      status: "cancelled",
      bookingType: "online",
      consultationFeePoisha: 150_000,
      dateDhaka: "2026-08-06",
    });

    const ascending = listDataOf(
      await request(
        context,
        "/api/v1/admin/appointments?sort=asc",
        context.admin.token,
      ),
    );
    expect(ascending.items.map((item) => item.id)).toEqual([
      appointments.a.id,
      appointments.b.id,
      appointments.c.id,
      appointments.d.id,
    ]);

    const pageOne = listDataOf(
      await request(
        context,
        "/api/v1/admin/appointments?page=1&limit=2",
        context.admin.token,
      ),
    );
    expect(pageOne.items.map((item) => item.id)).toEqual([
      appointments.d.id,
      appointments.c.id,
    ]);
    expect(pageOne.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 4,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    const pageTwo = listDataOf(
      await request(
        context,
        "/api/v1/admin/appointments?page=2&limit=2",
        context.admin.token,
      ),
    );
    expect(pageTwo.items.map((item) => item.id)).toEqual([
      appointments.b.id,
      appointments.a.id,
    ]);
    expect(pageTwo.pagination).toMatchObject({
      page: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const confirmed = listDataOf(
      await request(
        context,
        "/api/v1/admin/appointments?status=confirmed",
        context.admin.token,
      ),
    );
    expect(confirmed.items.map((item) => item.id)).toEqual([
      appointments.c.id,
      appointments.a.id,
    ]);

    const byPatient = listDataOf(
      await request(
        context,
        `/api/v1/admin/appointments?patientId=${patientOneId}`,
        context.admin.token,
      ),
    );
    expect(byPatient.items.map((item) => item.id)).toEqual([
      appointments.c.id,
      appointments.a.id,
    ]);

    const byOperator = listDataOf(
      await request(
        context,
        `/api/v1/admin/appointments?operatorId=${operatorTwoId}`,
        context.admin.token,
      ),
    );
    expect(byOperator.items.map((item) => item.id)).toEqual([
      appointments.d.id,
      appointments.c.id,
    ]);

    const byClinicAndDepartment = listDataOf(
      await request(
        context,
        `/api/v1/admin/appointments?clinicId=${clinicOneId}&departmentId=${departmentOneId}`,
        context.admin.token,
      ),
    );
    expect(byClinicAndDepartment.items.map((item) => item.id)).toEqual([
      appointments.b.id,
      appointments.a.id,
    ]);

    const byDhakaDate = listDataOf(
      await request(
        context,
        "/api/v1/admin/appointments?date=2026-08-03",
        context.admin.token,
      ),
    );
    expect(byDhakaDate.items.map((item) => item.id)).toEqual([
      appointments.a.id,
    ]);

    const combined = listDataOf(
      await request(
        context,
        `/api/v1/admin/appointments?status=confirmed&operatorId=${operatorTwoId}&patientId=${patientOneId}&clinicId=${clinicTwoId}&departmentId=${departmentTwoId}`,
        context.admin.token,
      ),
    );
    expect(combined.items.map((item) => item.id)).toEqual([
      appointments.c.id,
    ]);

    const none = listDataOf(
      await request(
        context,
        `/api/v1/admin/appointments?patientId=${patientTwoId}&status=confirmed`,
        context.admin.token,
      ),
    );
    expect(none.items).toEqual([]);

    // Every list read is audit-logged with metadata-only summaries.
    const listAudits = context.auditRepository.records.filter(
      (entry) => entry.action === "admin.appointments_listed",
    );
    expect(listAudits).toHaveLength(11);
    expect(listAudits[0]).toMatchObject({
      actorType: "user",
      actorId: context.admin.id,
      actorRole: "admin",
      entityType: "User",
      entityId: context.admin.id,
    });
    expect(JSON.stringify(listAudits)).not.toContain(
      "Synthetic admin oversight cancellation reason",
    );
  });

  it("rejects malformed or unexpected admin appointment filters with a safe 400", async () => {
    const context = await startTestApp();
    const invalidQueries = [
      "unknown=1",
      "patientId=not-an-object-id",
      "operatorId=123",
      "clinicId=not-an-object-id",
      "departmentId=not-an-object-id",
      "status=unknown",
      "date=2026-02-30",
      "from=2026-08-03T00:00:00.000Z&to=2026-08-03T00:00:00.000Z",
      "from=2026-08-04T00:00:00.000Z&to=2026-08-03T00:00:00.000Z",
      "date=2026-08-03&from=2026-08-03T00:00:00.000Z",
      "page=0",
      "limit=0",
      "limit=101",
      "sort=random",
    ];
    for (const query of invalidQueries) {
      const result = await request(
        context,
        `/api/v1/admin/appointments?${query}`,
        context.admin.token,
      );
      expectError(result, 400, "VALIDATION_ERROR");
      expect(result.text).not.toMatch(/ownerToken|stripe|at Object\./i);
    }
    expect(context.auditRepository.records).toHaveLength(0);
  });

  it("returns any appointment detail to admins with audit logging and safe non-enumeration errors", async () => {
    const { context, appointments } = await seedWorld();
    const target = `/api/v1/admin/appointments/${appointments.d.id}`;

    expectError(
      await request(context, target),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context, target, context.patient.token),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context, target, context.operator.token),
      403,
      "AUTH_FORBIDDEN",
    );

    const detail = await request(context, target, context.admin.token);
    const appointment = detailAppointmentOf(detail);
    expect(appointment).toMatchObject({
      id: appointments.d.id,
      patientId: appointments.d.patientId,
      operatorId: appointments.d.operatorId,
      status: "cancelled",
      cancellationReason: "Synthetic admin oversight cancellation reason",
    });
    expect(detail.text).not.toMatch(/_id|__v|ownerToken|stripe|paymentIntent/i);

    const viewAudits = context.auditRepository.records.filter(
      (entry) => entry.action === "admin.appointment_viewed",
    );
    expect(viewAudits).toHaveLength(1);
    expect(viewAudits[0]).toMatchObject({
      actorType: "user",
      actorId: context.admin.id,
      actorRole: "admin",
      entityType: "Appointment",
      entityId: appointments.d.id,
    });
    expect(viewAudits[0]?.redactedSummary).not.toContain(
      "Synthetic admin oversight cancellation reason",
    );

    expectError(
      await request(
        context,
        "/api/v1/admin/appointments/not-an-object-id",
        context.admin.token,
      ),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context,
        `/api/v1/admin/appointments/${new Types.ObjectId().toHexString()}`,
        context.admin.token,
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expect(
      context.auditRepository.records.filter(
        (entry) => entry.action === "admin.appointment_viewed",
      ),
    ).toHaveLength(1);
  });

  it("fails closed without returning appointment data when the oversight audit cannot be written", async () => {
    const { context, appointments } = await seedWorld();
    context.auditRepository.failNextAppend = true;
    const detail = await request(
      context,
      `/api/v1/admin/appointments/${appointments.a.id}`,
      context.admin.token,
    );
    expectError(detail, 500, "INTERNAL_SERVER_ERROR");
    expect(detail.text).not.toContain(appointments.a.id);
    expect(detail.text).not.toMatch(/Synthetic audit append failure|ownerToken|stripe/i);

    context.auditRepository.failNextAppend = true;
    const list = await request(
      context,
      "/api/v1/admin/appointments",
      context.admin.token,
    );
    expectError(list, 500, "INTERNAL_SERVER_ERROR");
    expect(list.text).not.toContain(appointments.a.id);
  });
});
