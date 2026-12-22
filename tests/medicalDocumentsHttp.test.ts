import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { MedicalDocumentService } from "../src/documents/medicalDocumentService.js";
import { MockPrivateStorageProvider } from "../src/documents/mockPrivateStorageProvider.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryMedicalDocumentRepository } from "./helpers/inMemoryMedicalDocumentRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-09-01T08:00:00.000Z");
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];
const PDF_BYTES = Buffer.from("%PDF-1.4\nSynthetic private medical document\n%%EOF", "ascii");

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
  authRepository: InMemoryAuthRepository;
  documentRepository: InMemoryMedicalDocumentRepository;
  storage: MockPrivateStorageProvider;
  appointmentRepository: InMemoryAppointmentRepository;
  seedUser: (role: "admin" | "operator" | "patient") => Promise<{ id: string; token: string; refreshToken: string }>;
}

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const documentRepository = new InMemoryMedicalDocumentRepository();
  const storage = new MockPrivateStorageProvider();
  const scheduling = new InMemorySchedulingRepository(now);
  const appointmentRepository = new InMemoryAppointmentRepository(scheduling, now);
  const authService = new AuthService({ repository: authRepository, config, now });
  const documentService = new MedicalDocumentService({
    repository: documentRepository,
    storage,
    appointments: appointmentRepository,
    now,
  });
  const app = createApp({
    config,
    repository: authRepository,
    authService,
    medicalDocumentRepository: documentRepository,
    medicalDocumentService: documentService,
    privateStorageProvider: storage,
    appointmentRepository,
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
    documentRepository,
    storage,
    appointmentRepository,
    seedUser: async (role) => {
      const suffix = new Types.ObjectId().toHexString();
      const user = await authRepository.createUser({
        name: `Synthetic ${role} ${suffix}`,
        email: `${role}-${suffix}@example.test`,
        role,
        status: "active",
        emailVerified: true,
      });
      const session = await authService.issueSessionForUser(user);
      return {
        id: user.id,
        token: session.accessToken,
        refreshToken: session.refreshToken,
      };
    },
  };
}

function seedAppointment(
  context: TestContext,
  input: { patientId: string; operatorId: string },
): AppointmentRecord {
  const record: AppointmentRecord = {
    id: new Types.ObjectId().toHexString(),
    patientId: input.patientId,
    operatorId: input.operatorId,
    clinicId: new Types.ObjectId().toHexString(),
    departmentId: new Types.ObjectId().toHexString(),
    slotId: new Types.ObjectId().toHexString(),
    mode: "online",
    status: "confirmed",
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
  headers: Headers;
}

async function request(
  baseUrl: string,
  method: string,
  path: string,
  options: { token?: string; body?: unknown; rawBody?: string } = {},
): Promise<HttpResult> {
  const payload = options.rawBody ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined);
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(payload !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(payload !== undefined ? { body: payload } : {}),
  });
  const text = await response.text();
  let body: unknown;
  if (text.length > 0 && response.headers.get("content-type")?.includes("application/json")) {
    body = JSON.parse(text);
  }
  return { status: response.status, body, text, headers: response.headers };
}

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({ success: false, error: { code } });
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

function uploadBody(overrides: Record<string, unknown> = {}) {
  return {
    documentType: "lab_report",
    title: "Synthetic report",
    fileName: "রিপোর্ট.pdf",
    mimeType: "application/pdf",
    contentBase64: PDF_BYTES.toString("base64"),
    ...overrides,
  };
}

describe("private medical documents HTTP endpoints", () => {
  it("lets an owning patient upload, list, read, download, and soft-delete without exposing storage references", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const operator = await context.seedUser("operator");
    const appointment = seedAppointment(context, {
      patientId: patient.id,
      operatorId: operator.id,
    });

    const uploadedResult = await request(context.baseUrl, "POST", "/api/v1/documents", {
      token: patient.token,
      body: uploadBody({ appointmentId: appointment.id }),
    });
    expect(uploadedResult.status).toBe(201);
    const uploaded = dataOf<{ document: { id: string; mimeType: string; sizeBytes: number } }>(
      uploadedResult,
    ).document;
    expect(uploaded.mimeType).toBe("application/pdf");
    expect(uploadedResult.text).not.toContain("storageKey");
    expect(uploadedResult.text).not.toContain("mock-private/");
    expect(uploadedResult.text).not.toContain("http://");
    expect(uploadedResult.text).not.toContain("https://");
    expect(context.storage.objectCount()).toBe(1);

    const listed = await request(context.baseUrl, "GET", "/api/v1/documents?page=1&limit=5", {
      token: patient.token,
    });
    expect(listed.status).toBe(200);
    expect(dataOf<{ items: Array<{ id: string }>; pagination: { totalItems: number } }>(listed)).toMatchObject({
      items: [{ id: uploaded.id }],
      pagination: { totalItems: 1 },
    });
    expect(listed.text).not.toContain("storageKey");

    const metadata = await request(context.baseUrl, "GET", `/api/v1/documents/${uploaded.id}`, {
      token: patient.token,
    });
    expect(metadata.status).toBe(200);
    expect(metadata.text).not.toContain("storageKey");
    expect(metadata.text).not.toContain("mock-private/");

    const patientDownload = await request(
      context.baseUrl,
      "GET",
      `/api/v1/documents/${uploaded.id}/download`,
      { token: patient.token },
    );
    expect(patientDownload.status).toBe(200);
    expect(patientDownload.text).toBe(PDF_BYTES.toString("utf8"));
    expect(patientDownload.headers.get("cache-control")).toBe("no-store");
    expect(patientDownload.headers.get("x-content-type-options")).toBe("nosniff");
    expect(patientDownload.headers.get("content-disposition")).toContain("attachment;");
    expect(patientDownload.headers.get("content-disposition")).toContain("filename*=UTF-8''");

    const operatorDownload = await request(
      context.baseUrl,
      "GET",
      `/api/v1/documents/${uploaded.id}/download`,
      { token: operator.token },
    );
    expect(operatorDownload.status).toBe(200);
    expect(operatorDownload.text).toBe(PDF_BYTES.toString("utf8"));

    const deleted = await request(
      context.baseUrl,
      "DELETE",
      `/api/v1/documents/${uploaded.id}`,
      { token: patient.token },
    );
    expect(deleted.status).toBe(200);
    expect(deleted.text).not.toContain("storageKey");

    expectError(
      await request(context.baseUrl, "GET", `/api/v1/documents/${uploaded.id}`, {
        token: patient.token,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "GET", `/api/v1/documents/${uploaded.id}/download`, {
        token: operator.token,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expect(context.documentRepository.audits.map((entry) => entry.action)).toEqual([
      "medical_document.uploaded",
      "medical_document.downloaded",
      "medical_document.downloaded",
      "medical_document.deleted",
    ]);
  });

  it("enforces authentication, role, and ownership boundaries", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const otherPatient = await context.seedUser("patient");
    const operator = await context.seedUser("operator");
    const otherOperator = await context.seedUser("operator");
    const admin = await context.seedUser("admin");
    const appointment = seedAppointment(context, {
      patientId: patient.id,
      operatorId: operator.id,
    });

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/documents"),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/documents", { token: operator.token }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/documents", { token: admin.token }),
      403,
      "AUTH_FORBIDDEN",
    );

    const uploaded = dataOf<{ document: { id: string } }>(
      await request(context.baseUrl, "POST", "/api/v1/documents", {
        token: patient.token,
        body: uploadBody({ appointmentId: appointment.id }),
      }),
    ).document;

    expectError(
      await request(context.baseUrl, "GET", `/api/v1/documents/${uploaded.id}`, {
        token: otherPatient.token,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "GET", `/api/v1/documents/${uploaded.id}/download`, {
        token: otherOperator.token,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "GET", `/api/v1/documents/${uploaded.id}`, {
        token: admin.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "DELETE", `/api/v1/documents/${uploaded.id}`, {
        token: otherPatient.token,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/documents", {
        token: otherPatient.token,
        body: uploadBody({ appointmentId: appointment.id }),
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/documents", {
        token: patient.token,
        body: uploadBody({ mimeType: "application/pdf", contentBase64: Buffer.from("not pdf").toString("base64") }),
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("accepts bounded files above the default JSON limit and rejects oversized payloads", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const largePdf = Buffer.concat([
      Buffer.from("%PDF-"),
      Buffer.alloc(1024 * 1024, 0x41),
    ]);
    const uploaded = await request(context.baseUrl, "POST", "/api/v1/documents", {
      token: patient.token,
      body: uploadBody({ contentBase64: largePdf.toString("base64") }),
    });
    expect(uploaded.status).toBe(201);
    expect(dataOf<{ document: { sizeBytes: number } }>(uploaded).document.sizeBytes).toBe(largePdf.length);

    const tooLargeFile = Buffer.concat([
      Buffer.from("%PDF-"),
      Buffer.alloc(2 * 1024 * 1024, 0x41),
    ]);
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/documents", {
        token: patient.token,
        body: uploadBody({ contentBase64: tooLargeFile.toString("base64") }),
      }),
      400,
      "VALIDATION_ERROR",
    );

    const enormous = "A".repeat(4 * 1024 * 1024 + 100);
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/documents", {
        token: patient.token,
        rawBody: JSON.stringify(uploadBody({ contentBase64: enormous })),
      }),
      413,
      "PAYLOAD_TOO_LARGE",
    );
  });
});
