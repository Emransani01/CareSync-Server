import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { MockPrivateStorageProvider } from "../src/documents/mockPrivateStorageProvider.js";
import { VerificationDocumentService } from "../src/verification/verificationDocumentService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemoryVerificationDocumentRepository } from "./helpers/inMemoryVerificationDocumentRepository.js";

const NOW = new Date("2026-09-01T08:00:00.000Z");
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];
const PDF_BYTES = Buffer.from(
  "%PDF-1.4\nSynthetic verification license\n%%EOF",
  "ascii",
);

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

interface TestContext {
  baseUrl: string;
  authRepository: InMemoryAuthRepository;
  operatorRepository: InMemoryOperatorRepository;
  documentRepository: InMemoryVerificationDocumentRepository;
  storage: MockPrivateStorageProvider;
  authService: AuthService;
}

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const operatorRepository = new InMemoryOperatorRepository(
    authRepository,
    now,
  );
  const documentRepository = new InMemoryVerificationDocumentRepository();
  const storage = new MockPrivateStorageProvider();
  const authService = new AuthService({
    repository: authRepository,
    config,
    now,
  });
  const verificationDocumentService = new VerificationDocumentService({
    repository: documentRepository,
    storage,
    operators: operatorRepository,
    now,
  });

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    operatorRepository,
    verificationDocumentRepository: documentRepository,
    verificationDocumentService,
    privateStorageProvider: storage,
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
    operatorRepository,
    documentRepository,
    storage,
    authService,
  };
}

interface SeededUser {
  id: string;
  token: string;
}

async function seedUser(
  context: TestContext,
  role: "admin" | "operator" | "patient",
): Promise<SeededUser> {
  const suffix = new Types.ObjectId().toHexString();
  const user = await context.authRepository.createUser({
    name: `Synthetic ${role}`,
    email: `${role}-${suffix}@example.test`,
    role,
    status: "active",
    emailVerified: true,
  });
  const session = await context.authService.issueSessionForUser(user);
  return { id: user.id, token: session.accessToken };
}

interface SeededOperator extends SeededUser {
  profileId: string;
}

async function seedOperator(context: TestContext): Promise<SeededOperator> {
  const user = await seedUser(context, "operator");
  const profile = context.operatorRepository.addProfile({
    userId: user.id,
    departmentId: new Types.ObjectId().toHexString(),
  });
  return { ...user, profileId: profile.id };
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

function uploadPayload(overrides: Record<string, unknown> = {}) {
  return {
    documentType: "medical_license",
    title: "Medical license",
    fileName: "license.pdf",
    mimeType: "application/pdf",
    contentBase64: PDF_BYTES.toString("base64"),
    ...overrides,
  };
}

const OPERATOR_PATH = "/api/v1/operators/me/verification-documents";
const ADMIN_DOCUMENTS_PATH = "/api/v1/admin/verification-documents";

interface DocumentBody {
  document: {
    id: string;
    operatorId: string;
    sizeBytes?: number;
    storageKey?: string;
    storageProvider?: string;
  };
}

describe("verification document HTTP access control", () => {
  it("enforces authentication and role boundaries", async () => {
    const context = await startTestApp();
    const patient = await seedUser(context, "patient");
    const operator = await seedOperator(context);
    const admin = await seedUser(context, "admin");

    expectError(
      await request(context.baseUrl, "GET", OPERATOR_PATH),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "GET", OPERATOR_PATH, {
        token: patient.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", OPERATOR_PATH, {
        token: admin.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${ADMIN_DOCUMENTS_PATH}/${new Types.ObjectId().toHexString()}`,
        { token: operator.token },
      ),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/admin/operators/${operator.id}/verification-documents`,
        { token: operator.token },
      ),
      403,
      "AUTH_FORBIDDEN",
    );
  });
});

describe("verification document transport limits", () => {
  it("accepts a valid document larger than 1 MB up to the 2 MB limit", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const largePdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(1_200_000, 0x20),
      Buffer.from("\n%%EOF\n"),
    ]);

    const uploaded = await request(context.baseUrl, "POST", OPERATOR_PATH, {
      token: operator.token,
      body: uploadPayload({ contentBase64: largePdf.toString("base64") }),
    });
    expect(uploaded.status).toBe(201);
    expect(dataOf<DocumentBody>(uploaded).document.sizeBytes).toBe(
      largePdf.length,
    );
  });

  it("rejects a document larger than 2 MB at validation", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const oversized = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(2 * 1024 * 1024, 0x20),
    ]);

    expectError(
      await request(context.baseUrl, "POST", OPERATOR_PATH, {
        token: operator.token,
        body: uploadPayload({ contentBase64: oversized.toString("base64") }),
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("keeps the global 1 MB JSON limit for other routes", async () => {
    const context = await startTestApp();
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/auth/register/patient", {
        body: {
          name: "x".repeat(1_100_000),
          email: "body-limit@example.test",
          password: "Synthetic-Password1!",
        },
      }),
      413,
      "PAYLOAD_TOO_LARGE",
    );
  });

  it("rate limits uploads without blocking document listing", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);

    for (let index = 0; index < 20; index += 1) {
      const rejected = await request(context.baseUrl, "POST", OPERATOR_PATH, {
        token: operator.token,
        body: {},
      });
      expect(rejected.status).toBe(400);
    }
    expectError(
      await request(context.baseUrl, "POST", OPERATOR_PATH, {
        token: operator.token,
        body: {},
      }),
      429,
      "UPLOAD_RATE_LIMITED",
    );

    const listed = await request(context.baseUrl, "GET", OPERATOR_PATH, {
      token: operator.token,
    });
    expect(listed.status).toBe(200);
  });
});

describe("verification document HTTP workflow", () => {
  it("uploads, lists, inspects, and downloads through audited endpoints", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const admin = await seedUser(context, "admin");

    const uploaded = await request(
      context.baseUrl,
      "POST",
      OPERATOR_PATH,
      { token: operator.token, body: uploadPayload() },
    );
    expect(uploaded.status).toBe(201);
    const document = dataOf<DocumentBody>(uploaded).document;
    expect(document.operatorId).toBe(operator.id);
    expect(document).not.toHaveProperty("storageKey");
    expect(uploaded.text).not.toContain("mock-private/");
    expect(uploaded.text).not.toContain(PDF_BYTES.toString("base64"));

    const listed = await request(context.baseUrl, "GET", OPERATOR_PATH, {
      token: operator.token,
    });
    expect(listed.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string }> }>(listed).items.map(
        (item) => item.id,
      ),
    ).toEqual([document.id]);

    const adminListed = await request(
      context.baseUrl,
      "GET",
      `/api/v1/admin/operators/${operator.id}/verification-documents`,
      { token: admin.token },
    );
    expect(adminListed.status).toBe(200);
    expect(adminListed.text).not.toContain("mock-private/");

    const inspected = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_DOCUMENTS_PATH}/${document.id}`,
      { token: admin.token },
    );
    expect(inspected.status).toBe(200);
    expect(inspected.text).not.toContain("mock-private/");

    const download = await request(
      context.baseUrl,
      "GET",
      `${ADMIN_DOCUMENTS_PATH}/${document.id}/download`,
      { token: admin.token },
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("application/pdf");
    expect(download.headers.get("cache-control")).toBe("no-store");
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(download.text, "binary").equals(PDF_BYTES)).toBe(true);

    expect(
      context.documentRepository.audits.map((audit) => audit.action),
    ).toEqual([
      "verification_document.uploaded",
      "verification_document.listed",
      "verification_document.inspected",
      "verification_document.downloaded",
    ]);

    // Another operator can neither see nor remove the document.
    const other = await seedOperator(context);
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${OPERATOR_PATH}/${document.id}`,
        { token: other.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(
        context.baseUrl,
        "DELETE",
        `${OPERATOR_PATH}/${document.id}`,
        { token: other.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("rejects invalid uploads and exposes no storage references", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);

    for (const [body, status, code] of [
      [uploadPayload({ mimeType: "text/plain" }), 400, "VALIDATION_ERROR"],
      [
        uploadPayload({ mimeType: "image/png" }),
        400,
        "VALIDATION_ERROR",
      ],
      [
        uploadPayload({ contentBase64: "not base64!" }),
        400,
        "VALIDATION_ERROR",
      ],
      [
        uploadPayload({ operatorId: new Types.ObjectId().toHexString() }),
        400,
        "VALIDATION_ERROR",
      ],
    ] as const) {
      const result = await request(context.baseUrl, "POST", OPERATOR_PATH, {
        token: operator.token,
        body,
      });
      expectError(result, status, code);
      expect(result.text).not.toContain("mock-private/");
    }
    expect(context.documentRepository.records).toHaveLength(0);
    expect(context.storage.objectCount()).toBe(0);
  });

  it("soft-deletes own documents and blocks deletion once referenced by a decision", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const admin = await seedUser(context, "admin");

    const uploaded = await request(context.baseUrl, "POST", OPERATOR_PATH, {
      token: operator.token,
      body: uploadPayload(),
    });
    const document = dataOf<DocumentBody>(uploaded).document;

    context.documentRepository.referencedDocumentIds.add(document.id);
    expectError(
      await request(
        context.baseUrl,
        "DELETE",
        `${OPERATOR_PATH}/${document.id}`,
        { token: operator.token },
      ),
      409,
      "VERIFICATION_DOCUMENT_IN_USE",
    );

    context.documentRepository.referencedDocumentIds.delete(document.id);
    const deleted = await request(
      context.baseUrl,
      "DELETE",
      `${OPERATOR_PATH}/${document.id}`,
      { token: operator.token },
    );
    expect(deleted.status).toBe(200);

    expectError(
      await request(
        context.baseUrl,
        "GET",
        `${ADMIN_DOCUMENTS_PATH}/${document.id}`,
        { token: admin.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("links owned documents to a verification decision and rejects foreign or inactive ones", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const other = await seedOperator(context);
    const admin = await seedUser(context, "admin");

    const uploadFor = async (seeded: SeededOperator) => {
      const result = await request(context.baseUrl, "POST", OPERATOR_PATH, {
        token: seeded.token,
        body: uploadPayload(),
      });
      expect(result.status).toBe(201);
      return dataOf<DocumentBody>(result).document;
    };
    const ownDocument = await uploadFor(operator);
    const foreignDocument = await uploadFor(other);

    const decisionPath = `/api/v1/admin/operators/${operator.id}/verification`;
    for (const verificationDocumentIds of [
      [foreignDocument.id],
      [new Types.ObjectId().toHexString()],
      [ownDocument.id, ownDocument.id],
    ]) {
      expectError(
        await request(context.baseUrl, "PATCH", decisionPath, {
          token: admin.token,
          body: { decision: "verified", verificationDocumentIds },
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
    expect(
      context.operatorRepository.profileFor(operator.id)?.verificationStatus,
    ).toBe("pending");

    const approved = await request(context.baseUrl, "PATCH", decisionPath, {
      token: admin.token,
      body: {
        decision: "verified",
        verificationDocumentIds: [ownDocument.id],
      },
    });
    expect(approved.status).toBe(200);
    expect(
      context.operatorRepository.profileFor(operator.id)?.verificationStatus,
    ).toBe("verified");
    expect(approved.text).not.toContain(ownDocument.id);
  });
});
