import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemoryVerificationDocumentRepository } from "./helpers/inMemoryVerificationDocumentRepository.js";

const NOW = new Date("2026-08-21T10:00:00.000Z");
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
});

interface TestContext {
  baseUrl: string;
  authRepository: InMemoryAuthRepository;
  operatorRepository: InMemoryOperatorRepository;
  verificationDocumentRepository: InMemoryVerificationDocumentRepository;
  discoveryRepository: InMemoryDiscoveryRepository;
  authService: AuthService;
}

async function startTestApp(): Promise<TestContext> {
  const authRepository = new InMemoryAuthRepository(() => NOW);
  const operatorRepository = new InMemoryOperatorRepository(
    authRepository,
    () => NOW,
  );
  const verificationDocumentRepository =
    new InMemoryVerificationDocumentRepository(operatorRepository);
  const discoveryRepository = new InMemoryDiscoveryRepository();
  const authService = new AuthService({
    repository: authRepository,
    config,
    now: () => NOW,
  });

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    discoveryRepository,
    operatorRepository,
    verificationDocumentRepository,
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
    verificationDocumentRepository,
    discoveryRepository,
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
  departmentId: string;
  profileId: string;
}

async function seedOperator(
  context: TestContext,
  input: { verificationStatus?: "pending" | "verified" | "rejected" } = {},
): Promise<SeededOperator> {
  const departmentId = context.operatorRepository.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
    icon: "heart",
  });
  const user = await seedUser(context, "operator");
  const suffix = new Types.ObjectId().toHexString();
  const profile = context.operatorRepository.addProfile({
    userId: user.id,
    departmentId,
    clinicIds: [],
    verificationStatus: input.verificationStatus ?? "pending",
    licenseNumber: `SENTINEL-LICENSE-${suffix}`,
    ...(input.verificationStatus === "verified"
      ? { verifiedAt: NOW, verifiedBy: (await seedUser(context, "admin")).id }
      : {}),
  });
  if (input.verificationStatus === "verified") {
    context.discoveryRepository.addUser({
      id: user.id,
      name: user.name,
      role: "operator",
      status: "active",
    });
    context.discoveryRepository.addOperatorProfile({
      userId: user.id,
      departmentId,
      verificationStatus: "verified",
    });
  }
  return { ...user, departmentId, profileId: profile.id };
}

function seedVerificationDocument(
  context: TestContext,
  operatorId: string,
  documentType:
    | "medical_license"
    | "bmdc_registration_certificate"
    | "bmdc_verification_letter"
    | "bmdc_official_portal_record"
    | "other" = "bmdc_registration_certificate",
): string {
  const id = new Types.ObjectId().toHexString();
  context.verificationDocumentRepository.records.push({
    id,
    operatorId,
    uploadedBy: operatorId,
    documentType,
    title: `Synthetic ${documentType}`,
    storageProvider: "mock-private-storage",
    storageKey: `mock-private/${id}`,
    mimeType: "application/pdf",
    sizeBytes: 42,
    createdAt: NOW,
    updatedAt: NOW,
  });
  return id;
}

interface HttpResult {
  status: number;
  body: unknown;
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
  return {
    status: response.status,
    body: text.length > 0 ? JSON.parse(text) : undefined,
  };
}

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({
    success: false,
    error: { code },
  });
}

function dataOf<T>(result: HttpResult): T {
  expect(result.body).toMatchObject({ success: true });
  return (result.body as { success: true; data: T }).data;
}

interface BmdcDecisionBody {
  decision: "internally_reviewed" | "officially_confirmed" | "rejected";
  evidenceSource:
    | "operator_upload"
    | "bmdc_official_document"
    | "bmdc_official_portal";
  evidenceType:
    | "registration_certificate"
    | "verification_letter"
    | "official_portal_record"
    | "other";
  verificationDocumentIds: string[];
  reason?: string;
  authoritativeEvidenceReviewed?: boolean;
}

const SELF_BMDC_PATH = "/api/v1/operators/me/bmdc/registration";

function adminDecisionPath(operatorId: string): string {
  return `/api/v1/admin/operators/${operatorId}/bmdc/confirmation`;
}

/**
 * In tests the discovery store is a separate in-memory fixture. In production
 * it reads the same OperatorProfile collection as the admin workflow, so mirror
 * the BM&DC status into the discovery fixture after admin decisions.
 */
function syncDiscoveryBmdcStatus(
  context: TestContext,
  operatorId: string,
  status:
    | "not_submitted"
    | "pending"
    | "internally_reviewed"
    | "officially_confirmed"
    | "rejected",
): void {
  const profile = context.discoveryRepository.profiles.find(
    (entry) => entry.userId === operatorId,
  );
  if (profile) {
    profile.bmdcConfirmationStatus = status;
  }
}

describe("BM&DC registration verification workflow", () => {
  it("enforces strict authentication and role boundaries on BM&DC routes", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);
    const admin = await seedUser(context, "admin");
    const patient = await seedUser(context, "patient");

    expectError(
      await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
        body: { registrationNumber: "BMDC-12345" },
      }),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
        token: admin.token,
        body: { registrationNumber: "BMDC-12345" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
        token: patient.token,
        body: { registrationNumber: "BMDC-12345" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    for (const token of [operator.token, patient.token]) {
      expectError(
        await request(context.baseUrl, "PATCH", adminDecisionPath(operator.id), {
          token,
          body: {
            decision: "internally_reviewed",
            evidenceSource: "operator_upload",
            evidenceType: "other",
            verificationDocumentIds: [],
          },
        }),
        403,
        "AUTH_FORBIDDEN",
      );
    }
  });

  it("normalizes numbers, preserves the original for audit, and rejects duplicate active claims", async () => {
    const context = await startTestApp();
    const first = await seedOperator(context);
    const second = await seedOperator(context);
    const admin = await seedUser(context, "admin");

    const submitted = await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
      token: first.token,
      body: { registrationNumber: "  bmdc / 123-45 " },
    });
    expect(submitted.status).toBe(200);
    const own = dataOf<{
      profile: {
        bmdcRegistration: {
          normalizedNumber: string;
          submittedOriginalNumber: string;
          confirmationStatus: string;
        };
      };
    }>(submitted);
    expect(own.profile.bmdcRegistration).toMatchObject({
      normalizedNumber: "BMDC-123-45",
      submittedOriginalNumber: "bmdc / 123-45",
      confirmationStatus: "pending",
    });

    // Equivalent spacing/case variants are treated as the same active claim.
    expectError(
      await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
        token: second.token,
        body: { registrationNumber: "BMDC-123-45" },
      }),
      409,
      "BMDC_REGISTRATION_ALREADY_IN_USE",
    );

    // The original doctor may correct their own submission.
    expect(
      (
        await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
          token: first.token,
          body: { registrationNumber: "BMDC-123-45" },
        })
      ).status,
    ).toBe(200);

    // Audit history is redacted: never contains the registration number or storage keys.
    const history = dataOf<{
      history: Array<{ action: string; summary: string }>;
    }>(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/admin/operators/${first.id}/audit-history`,
        { token: admin.token },
      ),
    );
    const submissionAudit = history.history.find(
      (item) => item.action === "operator.bmdc.registration_submitted",
    );
    expect(submissionAudit).toBeDefined();
    expect(submissionAudit?.summary).not.toMatch(/BMDC-123-45|bmdc \/ 123-45/i);
  });

  it("rejects malformed or extra doctor submission fields", async () => {
    const context = await startTestApp();
    const operator = await seedOperator(context);

    for (const body of [
      { registrationNumber: "AB" },
      { registrationNumber: "BMDC-12345; DROP" },
      { registrationNumber: "BMDC-12345", confirmationStatus: "officially_confirmed" },
      { registrationNumber: "BMDC-12345", nationalId: "999999999" },
    ]) {
      expectError(
        await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
          token: operator.token,
          body,
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
  });

  it("blocks official confirmation without authoritative evidence, attestation, or verified status", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const pendingOperator = await seedOperator(context, {
      verificationStatus: "pending",
    });
    const verifiedOperator = await seedOperator(context, {
      verificationStatus: "verified",
    });
    const plainDocument = seedVerificationDocument(
      context,
      verifiedOperator.id,
      "other",
    );
    const authoritativeDocument = seedVerificationDocument(
      context,
      verifiedOperator.id,
      "bmdc_registration_certificate",
    );
    const foreignDocument = seedVerificationDocument(
      context,
      pendingOperator.id,
      "bmdc_registration_certificate",
    );

    expectError(
      await request(context.baseUrl, "PATCH", adminDecisionPath(verifiedOperator.id), {
        token: admin.token,
        body: {
          decision: "officially_confirmed",
          evidenceSource: "bmdc_official_document",
          evidenceType: "registration_certificate",
          verificationDocumentIds: [authoritativeDocument],
          authoritativeEvidenceReviewed: true,
        } satisfies BmdcDecisionBody,
      }),
      400,
      "VALIDATION_ERROR",
    );

    await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
      token: pendingOperator.token,
      body: { registrationNumber: "BMDC-PENDING-1" },
    });
    await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
      token: verifiedOperator.token,
      body: { registrationNumber: "BMDC-VERIFIED-1" },
    });

    // Non-authoritative upload cannot support official confirmation.
    expectError(
      await request(context.baseUrl, "PATCH", adminDecisionPath(verifiedOperator.id), {
        token: admin.token,
        body: {
          decision: "officially_confirmed",
          evidenceSource: "operator_upload",
          evidenceType: "other",
          verificationDocumentIds: [plainDocument],
          authoritativeEvidenceReviewed: true,
        } satisfies BmdcDecisionBody,
      }),
      400,
      "VALIDATION_ERROR",
    );

    // Authoritative document alone is insufficient without attestation.
    expectError(
      await request(context.baseUrl, "PATCH", adminDecisionPath(verifiedOperator.id), {
        token: admin.token,
        body: {
          decision: "officially_confirmed",
          evidenceSource: "bmdc_official_document",
          evidenceType: "registration_certificate",
          verificationDocumentIds: [authoritativeDocument],
        } satisfies BmdcDecisionBody,
      }),
      400,
      "VALIDATION_ERROR",
    );

    // Documents belonging to another operator are rejected.
    expectError(
      await request(context.baseUrl, "PATCH", adminDecisionPath(verifiedOperator.id), {
        token: admin.token,
        body: {
          decision: "internally_reviewed",
          evidenceSource: "operator_upload",
          evidenceType: "other",
          verificationDocumentIds: [foreignDocument],
        } satisfies BmdcDecisionBody,
      }),
      400,
      "VALIDATION_ERROR",
    );

    // Pending CareSync verification blocks BM&DC confirmation decisions.
    const pendingDocument = seedVerificationDocument(
      context,
      pendingOperator.id,
      "bmdc_registration_certificate",
    );
    expect(
      (
        await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
          token: pendingOperator.token,
          body: { registrationNumber: "BMDC-PENDING-DOC" },
        })
      ).status,
    ).toBe(200);
    expectError(
      await request(context.baseUrl, "PATCH", adminDecisionPath(pendingOperator.id), {
        token: admin.token,
        body: {
          decision: "officially_confirmed",
          evidenceSource: "bmdc_official_document",
          evidenceType: "registration_certificate",
          verificationDocumentIds: [pendingDocument],
          authoritativeEvidenceReviewed: true,
        } satisfies BmdcDecisionBody,
      }),
      409,
      "OPERATOR_VERIFICATION_INVALID_TRANSITION",
    );
  });

  it("gates public confirmation and badges on reviewed authoritative evidence and supports revocation", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "verified",
    });
    const uploadedDocument = seedVerificationDocument(
      context,
      operator.id,
      "other",
    );
    const authoritativeDocument = seedVerificationDocument(
      context,
      operator.id,
      "bmdc_verification_letter",
    );

    expect(
      (
        await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
          token: operator.token,
          body: { registrationNumber: "A / 98765" },
        })
      ).status,
    ).toBe(200);

    const internal = await request(
      context.baseUrl,
      "PATCH",
      adminDecisionPath(operator.id),
      {
        token: admin.token,
        body: {
          decision: "internally_reviewed",
          evidenceSource: "operator_upload",
          evidenceType: "other",
          verificationDocumentIds: [uploadedDocument],
        } satisfies BmdcDecisionBody,
      },
    );
    expect(internal.status).toBe(200);
    expect(
      dataOf<{ operator: { bmdcRegistration: { confirmationStatus: string } } }>(
        internal,
      ).operator.bmdcRegistration.confirmationStatus,
    ).toBe("internally_reviewed");
    syncDiscoveryBmdcStatus(context, operator.id, "internally_reviewed");

    // Repeating a transition from internally_reviewed is blocked.
    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        adminDecisionPath(operator.id),
        {
          token: admin.token,
          body: {
            decision: "internally_reviewed",
            evidenceSource: "operator_upload",
            evidenceType: "other",
            verificationDocumentIds: [uploadedDocument],
          } satisfies BmdcDecisionBody,
        },
      ),
      409,
      "BMDC_CONFIRMATION_INVALID_TRANSITION",
    );

    let publicDetail = dataOf<{
      operator: {
        bmdcEvidenceConfirmed?: boolean;
        bmdcRegistrationNumber?: string;
        bmdcEvidenceSource?: string;
        bmdcConfirmedBy?: string;
      };
    }>(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/operators/${operator.id}`,
      ),
    );
    expect(publicDetail.operator.bmdcEvidenceConfirmed).toBeUndefined();
    expect(publicDetail.operator.bmdcRegistrationNumber).toBeUndefined();
    expect(publicDetail.operator.bmdcEvidenceSource).toBeUndefined();
    expect(publicDetail.operator.bmdcConfirmedBy).toBeUndefined();

    expect(
      dataOf<{ confirmation: { confirmationStatus: string } }>(
        await request(
          context.baseUrl,
          "GET",
          `/api/v1/operators/${operator.id}/bmdc-confirmation`,
        ),
      ).confirmation.confirmationStatus,
    ).toBe("not_officially_confirmed");

    const official = await request(
      context.baseUrl,
      "PATCH",
      adminDecisionPath(operator.id),
      {
        token: admin.token,
        body: {
          decision: "officially_confirmed",
          evidenceSource: "bmdc_official_document",
          evidenceType: "verification_letter",
          verificationDocumentIds: [authoritativeDocument],
          authoritativeEvidenceReviewed: true,
        } satisfies BmdcDecisionBody,
      },
    );
    expect(official.status).toBe(200);
    const adminProfile = dataOf<{
      operator: {
        bmdcRegistration: {
          confirmationStatus: string;
          evidenceSource: string;
          evidenceType: string;
          reviewedDocumentCount: number;
          confirmedBy: string;
          reviewHistory: Array<{ decision: string; documentCount: number }>;
        };
      };
    }>(official);
    expect(adminProfile.operator.bmdcRegistration).toMatchObject({
      confirmationStatus: "officially_confirmed",
      evidenceSource: "bmdc_official_document",
      evidenceType: "verification_letter",
      reviewedDocumentCount: 1,
      confirmedBy: admin.id,
    });
    expect(adminProfile.operator.bmdcRegistration.reviewHistory).toHaveLength(2);
    syncDiscoveryBmdcStatus(context, operator.id, "officially_confirmed");

    publicDetail = dataOf(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/operators/${operator.id}`,
      ),
    );
    expect(publicDetail.operator.bmdcEvidenceConfirmed).toBe(true);
    expect(publicDetail.operator.bmdcRegistrationNumber).toBeUndefined();
    expect(publicDetail.operator.bmdcConfirmedBy).toBeUndefined();

    expect(
      dataOf<{ confirmation: { confirmationStatus: string } }>(
        await request(
          context.baseUrl,
          "GET",
          `/api/v1/operators/${operator.id}/bmdc-confirmation`,
        ),
      ).confirmation.confirmationStatus,
    ).toBe("officially_confirmed");

    // Revocation removes the public confirmation flag without deleting history.
    expect(
      (
        await request(
          context.baseUrl,
          "PATCH",
          adminDecisionPath(operator.id),
          {
            token: admin.token,
            body: {
              decision: "rejected",
              evidenceSource: "bmdc_official_document",
              evidenceType: "verification_letter",
              verificationDocumentIds: [authoritativeDocument],
              reason: "Evidence revoked after re-check",
            } satisfies BmdcDecisionBody,
          },
        )
      ).status,
    ).toBe(200);
    syncDiscoveryBmdcStatus(context, operator.id, "rejected");
    publicDetail = dataOf(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/operators/${operator.id}`,
      ),
    );
    expect(publicDetail.operator.bmdcEvidenceConfirmed).toBeUndefined();
    expect(
      dataOf<{ confirmation: { confirmationStatus: string } }>(
        await request(
          context.baseUrl,
          "GET",
          `/api/v1/operators/${operator.id}/bmdc-confirmation`,
        ),
      ).confirmation.confirmationStatus,
    ).toBe("not_officially_confirmed");
  });

  it("clears prior confirmation when the doctor corrects a registration number while retaining review history", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "verified",
    });
    const authoritativeDocument = seedVerificationDocument(
      context,
      operator.id,
      "bmdc_registration_certificate",
    );

    expect(
      (
        await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
          token: operator.token,
          body: { registrationNumber: "A-11111" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(
          context.baseUrl,
          "PATCH",
          adminDecisionPath(operator.id),
          {
            token: admin.token,
            body: {
              decision: "officially_confirmed",
              evidenceSource: "bmdc_official_document",
              evidenceType: "registration_certificate",
              verificationDocumentIds: [authoritativeDocument],
              authoritativeEvidenceReviewed: true,
            } satisfies BmdcDecisionBody,
          },
        )
      ).status,
    ).toBe(200);

    const corrected = dataOf<{
      profile: {
        bmdcRegistration: {
          confirmationStatus: string;
          evidenceSource?: string;
          confirmedAt?: string;
          reviewHistory: Array<{ decision: string }>;
        };
      };
    }>(
      await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
        token: operator.token,
        body: { registrationNumber: "A-22222" },
      }),
    );
    expect(corrected.profile.bmdcRegistration).toMatchObject({
      confirmationStatus: "pending",
      reviewHistory: [{ decision: "officially_confirmed" }],
    });
    expect(corrected.profile.bmdcRegistration.evidenceSource).toBeUndefined();
    expect(corrected.profile.bmdcRegistration.confirmedAt).toBeUndefined();
  });

  it("filters admin operators by BM&DC confirmation status and protects referenced documents", async () => {
    const context = await startTestApp();
    const admin = await seedUser(context, "admin");
    const operator = await seedOperator(context, {
      verificationStatus: "verified",
    });
    const authoritativeDocument = seedVerificationDocument(
      context,
      operator.id,
      "bmdc_official_portal_record",
    );

    await request(context.baseUrl, "PUT", SELF_BMDC_PATH, {
      token: operator.token,
      body: { registrationNumber: "A-55555" },
    });
    const listed = dataOf<{
      items: Array<{ userId: string; bmdcConfirmationStatus: string }>;
    }>(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/admin/operators?bmdcConfirmationStatus=pending`,
        { token: admin.token },
      ),
    );
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      userId: operator.id,
      bmdcConfirmationStatus: "pending",
    });

    expect(
      (
        await request(
          context.baseUrl,
          "PATCH",
          adminDecisionPath(operator.id),
          {
            token: admin.token,
            body: {
              decision: "officially_confirmed",
              evidenceSource: "bmdc_official_portal",
              evidenceType: "official_portal_record",
              verificationDocumentIds: [authoritativeDocument],
              authoritativeEvidenceReviewed: true,
            } satisfies BmdcDecisionBody,
          },
        )
      ).status,
    ).toBe(200);

    expect(
      await context.verificationDocumentRepository.countProfileReferences(
        authoritativeDocument,
      ),
    ).toBe(1);

    // Documents referenced by BM&DC evidence cannot be soft-deleted.
    expectError(
      await request(
        context.baseUrl,
        "DELETE",
        `/api/v1/operators/me/verification-documents/${authoritativeDocument}`,
        { token: operator.token },
      ),
      409,
      "VERIFICATION_DOCUMENT_IN_USE",
    );
  });
});
