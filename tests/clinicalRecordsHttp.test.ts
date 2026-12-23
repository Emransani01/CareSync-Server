import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import { AuthService } from "../src/auth/authService.js";
import { ClinicalRecordService } from "../src/clinical/clinicalRecordService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryClinicalRecordRepository } from "./helpers/inMemoryClinicalRecordRepository.js";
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
  clinicalRepository: InMemoryClinicalRecordRepository;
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
  const clinicalRepository = new InMemoryClinicalRecordRepository();
  const operatorDepartmentId = operatorRepository.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
  });
  const authService = new AuthService({
    repository: authRepository,
    config,
    now,
  });
  const clinicalRecordService = new ClinicalRecordService({
    repository: clinicalRepository,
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
    clinicalRecordRepository: clinicalRepository,
    clinicalRecordService,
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
    clinicalRepository,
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
    status: input.status ?? "confirmed",
    attendance: "not_marked",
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
  const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: response.status, body, text };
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

function historyPayload(overrides: Record<string, unknown> = {}) {
  return {
    recordType: "medical_history",
    title: "Asthma history",
    description: "Childhood asthma, exercise-induced.",
    ...overrides,
  };
}

function symptomPayload(overrides: Record<string, unknown> = {}) {
  return {
    recordType: "symptom_log",
    title: "Evening symptoms",
    symptoms: ["Cough", "Wheezing"],
    severity: "mild",
    ...overrides,
  };
}

const PATIENT_PATH = "/api/v1/clinical-records";

describe("clinical record HTTP access control", () => {
  it("enforces authentication and role boundaries", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");
    const admin = await seedUser(context, "admin");
    const operatorPath = `/api/v1/operators/me/patients/${patient.id}/clinical-records`;

    for (const [method, path, body] of [
      ["POST", PATIENT_PATH, historyPayload()],
      ["GET", PATIENT_PATH, undefined],
      ["GET", operatorPath, undefined],
      ["POST", operatorPath, historyPayload()],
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
      await request(context.baseUrl, "GET", operatorPath, {
        token: patient.token,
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

  it("scopes patient records to the session user", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const otherPatient = await seedUser(context, "patient");

    const created = await request(context.baseUrl, "POST", PATIENT_PATH, {
      token: patient.token,
      body: historyPayload(),
    });
    expect(created.status).toBe(201);
    const record = dataOf<{ record: { id: string; patientId: string } }>(
      created,
    ).record;
    expect(record.patientId).toBe(patient.id);

    const list = await request(context.baseUrl, "GET", PATIENT_PATH, {
      token: patient.token,
    });
    expect(
      dataOf<{ items: Array<{ id: string }> }>(list).items.map(
        (item) => item.id,
      ),
    ).toEqual([record.id]);

    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${PATIENT_PATH}/${record.id}`,
        { token: otherPatient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    const otherList = await request(context.baseUrl, "GET", PATIENT_PATH, {
      token: otherPatient.token,
    });
    expect(dataOf<{ items: unknown[] }>(otherList).items).toHaveLength(0);

    // A patient cannot attach another patient's appointment.
    const appointment = addAppointment(context, {
      patientId: otherPatient.id,
      operatorId: newId(),
    });
    expectError(
      await request(context.baseUrl, "POST", PATIENT_PATH, {
        token: patient.token,
        body: historyPayload({ appointmentId: appointment.id }),
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("lets only related operators read and author clinical records", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");
    const unrelatedOperator = await seedUser(context, "operator");
    const appointment = addAppointment(context, {
      patientId: patient.id,
      operatorId: operator.id,
    });
    addAppointment(context, {
      patientId: patient.id,
      operatorId: unrelatedOperator.id,
      status: "cancelled",
    });

    const created = await request(context.baseUrl, "POST", PATIENT_PATH, {
      token: patient.token,
      body: historyPayload({ appointmentId: appointment.id }),
    });
    expect(created.status).toBe(201);
    const record = dataOf<{ record: { id: string } }>(created).record;

    const operatorPath = `/api/v1/operators/me/patients/${patient.id}/clinical-records`;
    const list = await request(context.baseUrl, "GET", operatorPath, {
      token: operator.token,
    });
    expect(list.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string }> }>(list).items.map(
        (item) => item.id,
      ),
    ).toEqual([record.id]);

    const authored = await request(context.baseUrl, "POST", operatorPath, {
      token: operator.token,
      body: symptomPayload({ appointmentId: appointment.id }),
    });
    expect(authored.status).toBe(201);
    expect(
      dataOf<{ record: { recordedByRole: string; recordedBy: string } }>(
        authored,
      ).record,
    ).toMatchObject({ recordedByRole: "operator", recordedBy: operator.id });

    const detail = await request(
      context.baseUrl,
      "GET",
      `/api/v1/operators/me/clinical-records/${record.id}`,
      { token: operator.token },
    );
    expect(detail.status).toBe(200);

    for (const [method, path, body] of [
      ["GET", operatorPath, undefined],
      ["POST", operatorPath, historyPayload()],
      [
        "GET",
        `/api/v1/operators/me/clinical-records/${record.id}`,
        undefined,
      ],
    ] as const) {
      expectError(
        await request(context.baseUrl, method, path, {
          token: unrelatedOperator.token,
          ...(body !== undefined ? { body } : {}),
        }),
        404,
        "RESOURCE_NOT_FOUND",
      );
    }
  });

  it("rejects invalid payloads, ids, and unknown fields", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");

    for (const body of [
      {},
      historyPayload({ recordType: "diagnosis" }),
      historyPayload({ title: "" }),
      historyPayload({ patientId: newId() }),
      symptomPayload({ symptoms: [] }),
      symptomPayload({ severity: "critical" }),
    ]) {
      expectError(
        await request(context.baseUrl, "POST", PATIENT_PATH, {
          token: patient.token,
          body,
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
    expectError(
      await request(context.baseUrl, "GET", `${PATIENT_PATH}/not-an-id`, {
        token: patient.token,
      }),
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
    expect(context.clinicalRepository.records).toHaveLength(0);
  });
});
