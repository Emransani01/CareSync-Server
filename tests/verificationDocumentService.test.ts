import { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import { MockPrivateStorageProvider } from "../src/documents/mockPrivateStorageProvider.js";
import type { OperatorProfileRecord } from "../src/operators/operatorRepository.js";
import { VerificationDocumentService } from "../src/verification/verificationDocumentService.js";
import { VERIFICATION_DOCUMENT_MAX_BASE64_LENGTH } from "../src/validation/verificationDocument.schemas.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryVerificationDocumentRepository } from "./helpers/inMemoryVerificationDocumentRepository.js";

const NOW = new Date("2026-09-01T08:00:00.000Z");
const PDF_BYTES = Buffer.from(
  "%PDF-1.4\nSynthetic medical license\n%%EOF",
  "ascii",
);

class FailingStorage extends MockPrivateStorageProvider {
  public override async putObject(): Promise<never> {
    throw new Error("Synthetic storage failure with SENTINEL-KEY");
  }
}

function buildContext(options: { storage?: MockPrivateStorageProvider } = {}) {
  const repository = new InMemoryVerificationDocumentRepository();
  const storage = options.storage ?? new MockPrivateStorageProvider();
  const operatorId = new Types.ObjectId().toHexString();
  const otherOperatorId = new Types.ObjectId().toHexString();
  const profile: OperatorProfileRecord = {
    id: new Types.ObjectId().toHexString(),
    userId: operatorId,
    licenseNumber: "SYNTHETIC-LIC",
    qualifications: [],
    departmentId: new Types.ObjectId().toHexString(),
    clinicIds: [],
    verificationStatus: "pending",
    createdAt: NOW,
    updatedAt: NOW,
  };
  const service = new VerificationDocumentService({
    repository,
    storage,
    operators: {
      async findProfileByUserId(userId) {
        return userId === operatorId ? profile : null;
      },
    },
    now: () => NOW,
  });
  return { repository, storage, service, operatorId, otherOperatorId, profile };
}

function uploadPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    documentType: "medical_license",
    title: "Medical license",
    description: "Synthetic license for tests",
    fileName: "license.pdf",
    mimeType: "application/pdf",
    contentBase64: PDF_BYTES.toString("base64"),
    ...overrides,
  };
}

async function captureAppError(operation: Promise<unknown>): Promise<AppError> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected operation to fail.");
}

describe("VerificationDocumentService operator uploads", () => {
  it("stores bytes privately and persists only safe metadata in the DTO", async () => {
    const context = buildContext();
    const document = await context.service.uploadOwnDocument(
      context.operatorId,
      uploadPayload(),
    );

    expect(document).toMatchObject({
      operatorId: context.operatorId,
      documentType: "medical_license",
      title: "Medical license",
      mimeType: "application/pdf",
      sizeBytes: PDF_BYTES.length,
      fileName: "license.pdf",
    });
    expect(document).not.toHaveProperty("storageKey");
    expect(document).not.toHaveProperty("storageProvider");
    expect(JSON.stringify(document)).not.toContain(
      context.repository.records[0]?.storageKey,
    );

    const stored = context.repository.records[0];
    expect(stored?.storageKey).toMatch(/^mock-private\//);
    expect(await context.storage.getObject(stored?.storageKey ?? "")).not.toBeNull();
    expect(context.repository.audits.at(-1)).toMatchObject({
      actorRole: "operator",
      actorId: context.operatorId,
      action: "verification_document.uploaded",
      entityType: "VerificationDocument",
    });
    expect(JSON.stringify(context.repository.audits)).not.toContain(
      stored?.storageKey,
    );
  });

  it("rejects invalid content without storing anything", async () => {
    const context = buildContext();
    for (const payload of [
      {},
      uploadPayload({ mimeType: "text/plain" }),
      uploadPayload({ contentBase64: "not base64!" }),
      uploadPayload({ contentBase64: "AB==" }),
      uploadPayload({ mimeType: "image/png" }),
      uploadPayload({ documentType: "passport" }),
      uploadPayload({ operatorId: context.otherOperatorId }),
      uploadPayload({
        contentBase64: "A".repeat(VERIFICATION_DOCUMENT_MAX_BASE64_LENGTH + 4),
      }),
    ]) {
      const error = await captureAppError(
        context.service.uploadOwnDocument(context.operatorId, payload),
      );
      expect([400, 404]).toContain(error.statusCode);
      expect(["VALIDATION_ERROR", "OPERATOR_PROFILE_NOT_FOUND"]).toContain(
        error.code,
      );
    }
    expect(context.repository.records).toHaveLength(0);
    expect(context.storage.objectCount()).toBe(0);
  });

  it("rejects uploads for an operator without a profile", async () => {
    const context = buildContext();
    const error = await captureAppError(
      context.service.uploadOwnDocument(
        context.otherOperatorId,
        uploadPayload(),
      ),
    );
    expect(error).toMatchObject({
      statusCode: 404,
      code: "OPERATOR_PROFILE_NOT_FOUND",
    });
    expect(context.storage.objectCount()).toBe(0);
  });

  it("maps storage failures to a generic error and cleans up on persistence failure", async () => {
    const failing = buildContext({ storage: new FailingStorage() });
    const storageError = await captureAppError(
      failing.service.uploadOwnDocument(failing.operatorId, uploadPayload()),
    );
    expect(storageError).toMatchObject({
      statusCode: 502,
      code: "VERIFICATION_DOCUMENT_STORAGE_UNAVAILABLE",
    });
    expect(storageError.message).not.toContain("SENTINEL-KEY");

    const context = buildContext();
    context.repository.failNextCreate = true;
    await expect(
      context.service.uploadOwnDocument(context.operatorId, uploadPayload()),
    ).rejects.toThrow("Synthetic verification document persistence failure.");
    expect(context.storage.objectCount()).toBe(0);
  });
});

describe("VerificationDocumentService ownership and removal", () => {
  it("lists only the operator's active documents with pagination", async () => {
    const context = buildContext();
    const first = await context.service.uploadOwnDocument(
      context.operatorId,
      uploadPayload({ title: "First" }),
    );
    const second = await context.service.uploadOwnDocument(
      context.operatorId,
      uploadPayload({ title: "Second" }),
    );
    await context.service.uploadOwnDocument(
      context.otherOperatorId,
      // No profile for this operator: rejected, but the doc below is foreign.
      uploadPayload(),
    ).catch(() => undefined);
    context.repository.records.push({
      ...context.repository.records[0]!,
      id: new Types.ObjectId().toHexString(),
      operatorId: context.otherOperatorId,
      storageKey: "mock-private/foreign",
    });

    const page = await context.service.listOwnDocuments(context.operatorId, {
      page: "1",
      limit: "1",
    });
    expect(page.pagination).toEqual({
      page: 1,
      limit: 1,
      totalItems: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect([first.id, second.id]).toContain(page.items[0]?.id);

    await context.service.deleteOwnDocument(context.operatorId, second.id);
    const after = await context.service.listOwnDocuments(context.operatorId, {});
    expect(after.items.map((item) => item.id)).toEqual([first.id]);
  });

  it("hides foreign and deleted documents", async () => {
    const context = buildContext();
    const document = await context.service.uploadOwnDocument(
      context.operatorId,
      uploadPayload(),
    );

    const foreign = await captureAppError(
      context.service.getOwnDocument(context.otherOperatorId, document.id),
    );
    expect(foreign).toMatchObject({ statusCode: 404 });

    await context.service.deleteOwnDocument(context.operatorId, document.id);
    const deleted = await captureAppError(
      context.service.getOwnDocument(context.operatorId, document.id),
    );
    expect(deleted).toMatchObject({ statusCode: 404 });
  });

  it("soft-deletes own documents and refuses documents referenced by a decision", async () => {
    const context = buildContext();
    const document = await context.service.uploadOwnDocument(
      context.operatorId,
      uploadPayload(),
    );

    context.repository.referencedDocumentIds.add(document.id);
    const inUse = await captureAppError(
      context.service.deleteOwnDocument(context.operatorId, document.id),
    );
    expect(inUse).toMatchObject({
      statusCode: 409,
      code: "VERIFICATION_DOCUMENT_IN_USE",
    });

    context.repository.referencedDocumentIds.delete(document.id);
    const deleted = await context.service.deleteOwnDocument(
      context.operatorId,
      document.id,
    );
    expect(deleted.id).toBe(document.id);
    expect(context.repository.audits.at(-1)?.action).toBe(
      "verification_document.deleted",
    );
    expect(
      context.repository.records.find((entry) => entry.id === document.id)
        ?.deletedAt,
    ).toBeInstanceOf(Date);

    const missing = await captureAppError(
      context.service.deleteOwnDocument(context.operatorId, document.id),
    );
    expect(missing).toMatchObject({ statusCode: 404 });
  });
});

describe("VerificationDocumentService admin inspection", () => {
  const actor = { actorId: new Types.ObjectId().toHexString(), actorRole: "admin" as const };

  it("lists an operator's documents for admins without private fields", async () => {
    const context = buildContext();
    await context.service.uploadOwnDocument(context.operatorId, uploadPayload());

    const result = await context.service.listOperatorDocuments(
      actor,
      context.operatorId,
      {},
    );
    expect(result.items).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("storageKey");
    expect(JSON.stringify(result)).not.toContain("mock-private/");

    expect(context.repository.audits.at(-1)).toMatchObject({
      action: "verification_document.listed",
      actorId: actor.actorId,
      actorRole: "admin",
      entityType: "OperatorProfile",
      entityId: context.operatorId,
    });
    expect(JSON.stringify(context.repository.audits.at(-1))).not.toContain(
      "mock-private/",
    );

    const other = await context.service.listOperatorDocuments(
      actor,
      context.otherOperatorId,
      {},
    );
    expect(other.items).toEqual([]);
  });

  it("audits metadata inspection and hides missing or deleted documents", async () => {
    const context = buildContext();
    const document = await context.service.uploadOwnDocument(
      context.operatorId,
      uploadPayload(),
    );

    const inspected = await context.service.inspectDocument(actor, document.id);
    expect(inspected.id).toBe(document.id);
    expect(context.repository.audits.at(-1)).toMatchObject({
      actorRole: "admin",
      actorId: actor.actorId,
      action: "verification_document.inspected",
      entityId: document.id,
    });

    await context.service.deleteOwnDocument(context.operatorId, document.id);
    const deleted = await captureAppError(
      context.service.inspectDocument(actor, document.id),
    );
    expect(deleted).toMatchObject({ statusCode: 404 });
  });

  it("returns private bytes to admins with an audited download", async () => {
    const context = buildContext();
    const document = await context.service.uploadOwnDocument(
      context.operatorId,
      uploadPayload(),
    );

    const file = await context.service.downloadDocument(actor, document.id);
    expect(file.bytes.equals(PDF_BYTES)).toBe(true);
    expect(file.mimeType).toBe("application/pdf");
    expect(file.fileName).toBe("license.pdf");
    expect(file.sizeBytes).toBe(PDF_BYTES.length);
    expect(context.repository.audits.at(-1)?.action).toBe(
      "verification_document.downloaded",
    );

    await context.storage.deleteObject(
      context.repository.records[0]?.storageKey ?? "",
    );
    const unavailable = await captureAppError(
      context.service.downloadDocument(actor, document.id),
    );
    expect(unavailable).toMatchObject({
      statusCode: 502,
      code: "VERIFICATION_DOCUMENT_STORAGE_UNAVAILABLE",
    });
  });
});
