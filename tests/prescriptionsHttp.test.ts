import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import { AuthService } from "../src/auth/authService.js";
import { PrescriptionService } from "../src/clinical/prescriptionService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemoryPrescriptionRepository } from "./helpers/inMemoryPrescriptionRepository.js";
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
  prescriptionRepository: InMemoryPrescriptionRepository;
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
  const prescriptionRepository = new InMemoryPrescriptionRepository();
  const operatorDepartmentId = operatorRepository.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
  });
  const authService = new AuthService({
    repository: authRepository,
    config,
    now,
  });
  const prescriptionService = new PrescriptionService({
    repository: prescriptionRepository,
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
    prescriptionRepository,
    prescriptionService,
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
    prescriptionRepository,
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

function prescriptionPayload(overrides: Record<string, unknown> = {}) {
  return {
    diagnosis: "Acute pharyngitis",
    medications: [
      {
        name: "Azithromycin",
        dosage: "250 mg",
        frequency: "Once daily",
        duration: "5 days",
      },
    ],
    advice: "Warm fluids and rest.",
    ...overrides,
  };
}

const PATIENT_PATH = "/api/v1/prescriptions";
const OPERATOR_PATH = "/api/v1/operators/me";

describe("prescription HTTP endpoints", () => {
  it("enforces authentication and role boundaries", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");
    const admin = await seedUser(context, "admin");
    const appointment = addAppointment(context, {
      patientId: patient.id,
      operatorId: operator.id,
    });
    const issuePath = `${OPERATOR_PATH}/appointments/${appointment.id}/prescriptions`;

    for (const [method, path, body] of [
      ["GET", PATIENT_PATH, undefined],
      ["POST", issuePath, prescriptionPayload()],
      ["GET", `${OPERATOR_PATH}/prescriptions`, undefined],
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
      await request(context.baseUrl, "POST", issuePath, {
        token: patient.token,
        body: prescriptionPayload(),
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

  it("issues prescriptions for consultations and scopes retrieval", async () => {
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

    const issuePath = `${OPERATOR_PATH}/appointments/${appointment.id}/prescriptions`;
    expectError(
      await request(context.baseUrl, "POST", issuePath, {
        token: operator.token,
        body: prescriptionPayload({ patientId: otherPatient.id }),
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `${OPERATOR_PATH}/appointments/${pendingAppointment.id}/prescriptions`,
        { token: operator.token, body: prescriptionPayload() },
      ),
      409,
      "PRESCRIPTION_NOT_ALLOWED",
    );
    expectError(
      await request(context.baseUrl, "POST", issuePath, {
        token: otherOperator.token,
        body: prescriptionPayload(),
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const issued = await request(context.baseUrl, "POST", issuePath, {
      token: operator.token,
      body: prescriptionPayload(),
    });
    expect(issued.status).toBe(201);
    const prescription = dataOf<{
      prescription: {
        id: string;
        patientId: string;
        operatorId: string;
        appointmentId: string;
        clinicId: string;
        medications: Array<{ name: string }>;
      };
    }>(issued).prescription;
    expect(prescription).toMatchObject({
      patientId: patient.id,
      operatorId: operator.id,
      appointmentId: appointment.id,
      clinicId: appointment.clinicId,
    });

    const patientList = await request(context.baseUrl, "GET", PATIENT_PATH, {
      token: patient.token,
    });
    expect(
      dataOf<{ items: Array<{ id: string }> }>(patientList).items.map(
        (item) => item.id,
      ),
    ).toEqual([prescription.id]);
    expect(
      (
        await request(
          context.baseUrl,
          "GET",
          `${PATIENT_PATH}/${prescription.id}`,
          { token: patient.token },
        )
      ).status,
    ).toBe(200);
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${PATIENT_PATH}/${prescription.id}`,
        { token: otherPatient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const operatorList = await request(
      context.baseUrl,
      "GET",
      `${OPERATOR_PATH}/prescriptions?appointmentId=${appointment.id}`,
      { token: operator.token },
    );
    expect(
      dataOf<{ items: Array<{ id: string }> }>(operatorList).items.map(
        (item) => item.id,
      ),
    ).toEqual([prescription.id]);
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${OPERATOR_PATH}/prescriptions/${prescription.id}`,
        { token: otherOperator.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("rejects invalid payloads, ids, and query parameters", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedUser(context, "operator");
    const appointment = addAppointment(context, {
      patientId: patient.id,
      operatorId: operator.id,
    });
    const issuePath = `${OPERATOR_PATH}/appointments/${appointment.id}/prescriptions`;

    for (const body of [
      {},
      prescriptionPayload({ medications: [] }),
      prescriptionPayload({ medications: [{ name: "Only name" }] }),
      prescriptionPayload({ followUpAt: "not-a-date" }),
      prescriptionPayload({ operatorId: operator.id }),
    ]) {
      expectError(
        await request(context.baseUrl, "POST", issuePath, {
          token: operator.token,
          body,
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
    expectError(
      await request(context.baseUrl, "POST", `${OPERATOR_PATH}/appointments/not-an-id/prescriptions`, {
        token: operator.token,
        body: prescriptionPayload(),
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
    expect(context.prescriptionRepository.records).toHaveLength(0);
  });
});
