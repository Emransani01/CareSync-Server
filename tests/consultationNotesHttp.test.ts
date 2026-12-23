import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import { AuthService } from "../src/auth/authService.js";
import { ConsultationNoteService } from "../src/clinical/consultationNoteService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryConsultationNoteRepository } from "./helpers/inMemoryConsultationNoteRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-09-10T08:00:00.000Z");
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];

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

function newId(): string {
  return new Types.ObjectId().toHexString();
}

interface TestContext {
  baseUrl: string;
  authRepository: InMemoryAuthRepository;
  appointmentRepository: InMemoryAppointmentRepository;
  noteRepository: InMemoryConsultationNoteRepository;
  operatorRepository: InMemoryOperatorRepository;
  operatorDepartmentId: string;
  authService: AuthService;
}

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const operatorRepository = new InMemoryOperatorRepository(
    authRepository,
    now,
  );
  const schedulingRepository = new InMemorySchedulingRepository(now);
  const appointmentRepository = new InMemoryAppointmentRepository(
    schedulingRepository,
    now,
  );
  const noteRepository = new InMemoryConsultationNoteRepository();
  const operatorDepartmentId = operatorRepository.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
  });
  const authService = new AuthService({
    repository: authRepository,
    config,
    now,
  });
  const consultationNoteService = new ConsultationNoteService({
    repository: noteRepository,
    appointments: appointmentRepository,
    now,
  });

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    operatorRepository,
    schedulingRepository,
    appointmentRepository,
    consultationNoteRepository: noteRepository,
    consultationNoteService,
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
    appointmentRepository,
    noteRepository,
    operatorRepository,
    operatorDepartmentId,
    authService,
  };
}

async function seedUser(
  context: TestContext,
  role: "admin" | "operator" | "patient",
): Promise<{ id: string; token: string }> {
  const suffix = newId();
  const user = await context.authRepository.createUser({
    name: `Synthetic ${role}`,
    email: `${role}-${suffix}@example.test`,
    role,
    status: "active",
    emailVerified: true,
  });
  const session = await context.authService.issueSessionForUser(user);
  if (role === "operator") {
    context.operatorRepository.addProfile({
      userId: user.id,
      departmentId: context.operatorDepartmentId,
      verificationStatus: "verified",
    });
  }
  return { id: user.id, token: session.accessToken };
}

function addAppointment(
  context: TestContext,
  input: {
    patientId: string;
    operatorId: string;
    status?: AppointmentRecord["status"];
  },
): AppointmentRecord {
  const record: AppointmentRecord = {
    id: newId(),
    patientId: input.patientId,
    operatorId: input.operatorId,
    clinicId: newId(),
    departmentId: newId(),
    slotId: newId(),
    mode: "online",
    status: input.status ?? "in_progress",
    attendance: "present",
    startsAt: NOW,
    endsAt: new Date(NOW.getTime() + 30 * 60_000),
    consultationFeePoisha: 100_000,
    createdAt: NOW,
    updatedAt: NOW,
  };
  context.appointmentRepository.appointments.push(record);
  return record;
}

interface HttpResult {
  status: number;
  body: unknown;
  text: string;
  headers: Headers;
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
      ...(options.token
        ? { authorization: `Bearer ${options.token}` }
        : {}),
      ...(options.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
    },
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text.length > 0 ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  return { status: response.status, body, text, headers: response.headers };
}

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({
    success: false,
    error: { code },
  });
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

const notePayload = (overrides: Record<string, unknown> = {}) => ({
  content:
    "Assessment: stable angina. Plan: continue beta blocker, review in two weeks.",
  ...overrides,
});

const PATIENT_PATH = "/api/v1/consultation-notes";
const OPERATOR_PATH = "/api/v1/operators/me";

describe("consultation note HTTP endpoints", () => {
  it("enforces authentication and role boundaries", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");
    const admin = await seedUser(context, "admin");
    const appointment = addAppointment(context, {
      patientId: patient.id,
      operatorId: operator.id,
    });
    const createPath = `${OPERATOR_PATH}/appointments/${appointment.id}/consultation-notes`;

    for (const [method, path, body] of [
      ["GET", PATIENT_PATH, undefined],
      ["POST", createPath, notePayload()],
      ["GET", `${OPERATOR_PATH}/consultation-notes`, undefined],
    ] as const) {
      expectError(
        await request(context.baseUrl, method, path, {
          ...(body !== undefined ? { body } : {}),
        }),
        401,
        "AUTH_REQUIRED",
      );
    }

    expectError(
      await request(context.baseUrl, "GET", PATIENT_PATH, {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", createPath, {
        token: patient.token,
        body: notePayload(),
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", PATIENT_PATH, {
        token: admin.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
  });

  it("creates, updates, retrieves, and downloads notes with ownership rules", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const otherPatient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");
    const otherOperator = await seedUser(context, "operator");
    const appointment = addAppointment(context, {
      patientId: patient.id,
      operatorId: operator.id,
      status: "in_progress",
    });
    const pendingAppointment = addAppointment(context, {
      patientId: patient.id,
      operatorId: operator.id,
      status: "pending",
    });
    const createPath = `${OPERATOR_PATH}/appointments/${appointment.id}/consultation-notes`;

    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${OPERATOR_PATH}/appointments/${pendingAppointment.id}/consultation-notes`,
        { token: operator.token, body: notePayload() },
      ),
      409,
      "CONSULTATION_NOTE_NOT_ALLOWED",
    );
    expectError(
      await request(context.baseUrl, "POST", createPath, {
        token: otherOperator.token,
        body: notePayload(),
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const created = await request(context.baseUrl, "POST", createPath, {
      token: operator.token,
      body: notePayload(),
    });
    expect(created.status).toBe(201);
    const note = dataOf<{
      note: {
        id: string;
        patientId: string;
        operatorId: string;
        appointmentId: string;
        content: string;
      };
    }>(created).note;
    expect(note).toMatchObject({
      patientId: patient.id,
      operatorId: operator.id,
      appointmentId: appointment.id,
    });

    expectError(
      await request(context.baseUrl, "POST", createPath, {
        token: operator.token,
        body: notePayload(),
      }),
      409,
      "CONSULTATION_NOTE_ALREADY_EXISTS",
    );

    const updated = await request(
      context.baseUrl,
      "PATCH",
      `${OPERATOR_PATH}/consultation-notes/${note.id}`,
      { token: operator.token, body: { content: "Updated assessment and plan." } },
    );
    expect(updated.status).toBe(200);
    expect(
      dataOf<{ note: { content: string } }>(updated).note.content,
    ).toBe("Updated assessment and plan.");
    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `${OPERATOR_PATH}/consultation-notes/${note.id}`,
        { token: otherOperator.token, body: { content: "Injected" } },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const patientList = await request(context.baseUrl, "GET", PATIENT_PATH, {
      token: patient.token,
    });
    expect(
      dataOf<{ items: Array<{ id: string }> }>(patientList).items.map(
        (item) => item.id,
      ),
    ).toEqual([note.id]);
    expect(
      (
        await request(
          context.baseUrl,
          "GET",
          `${PATIENT_PATH}/${note.id}`,
          { token: patient.token },
        )
      ).status,
    ).toBe(200);
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${PATIENT_PATH}/${note.id}`,
        { token: otherPatient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const operatorDownload = await request(
      context.baseUrl,
      "GET",
      `${OPERATOR_PATH}/consultation-notes/${note.id}/download`,
      { token: operator.token },
    );
    expect(operatorDownload.status).toBe(200);
    expect(operatorDownload.headers.get("content-type")).toContain(
      "text/plain",
    );
    expect(operatorDownload.headers.get("cache-control")).toBe("no-store");
    expect(operatorDownload.headers.get("x-content-type-options")).toBe(
      "nosniff",
    );
    expect(operatorDownload.headers.get("content-disposition")).toContain(
      "attachment",
    );
    expect(operatorDownload.text).toContain("CareSync Consultation Note");
    expect(operatorDownload.text).toContain("Updated assessment and plan.");

    const patientDownload = await request(
      context.baseUrl,
      "GET",
      `${PATIENT_PATH}/${note.id}/download`,
      { token: patient.token },
    );
    expect(patientDownload.status).toBe(200);
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${PATIENT_PATH}/${note.id}/download`,
        { token: otherPatient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    expect(
      context.noteRepository.audits.filter(
        (audit) => audit.action === "consultation_note.downloaded",
      ),
    ).toHaveLength(2);
  });

  it("rejects invalid payloads, ids, and query parameters", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");
    const appointment = addAppointment(context, {
      patientId: patient.id,
      operatorId: operator.id,
    });
    const createPath = `${OPERATOR_PATH}/appointments/${appointment.id}/consultation-notes`;

    for (const body of [
      {},
      { content: "" },
      { content: "x".repeat(10_001) },
      { content: "Synthetic", patientId: patient.id },
    ]) {
      expectError(
        await request(context.baseUrl, "POST", createPath, {
          token: operator.token,
          body,
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${OPERATOR_PATH}/appointments/not-an-id/consultation-notes`,
        { token: operator.token, body: notePayload() },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "GET", `${PATIENT_PATH}?limit=51`, {
        token: patient.token,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expect(context.noteRepository.records).toHaveLength(0);
  });
});
