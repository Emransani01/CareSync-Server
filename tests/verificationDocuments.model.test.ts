import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { VERIFICATION_DOCUMENT_TYPES } from "../src/models/shared/enums.js";
import {
  VerificationDocument,
  VERIFICATION_DOCUMENT_MODEL_NAME,
  type VerificationDocumentFields,
} from "../src/models/VerificationDocument.model.js";

const OPERATOR_ID = new Types.ObjectId();
const CHECKSUM = "a".repeat(64);

type RawInput = Partial<Record<keyof VerificationDocumentFields, unknown>>;

function validInput(
  overrides: Partial<VerificationDocumentFields> = {},
): Partial<VerificationDocumentFields> {
  return {
    operatorId: OPERATOR_ID,
    uploadedBy: OPERATOR_ID,
    documentType: "medical_license",
    title: "Synthetic medical license",
    storageProvider: "synthetic-private-storage",
    storageKey: "synthetic/private/license-1",
    mimeType: "application/pdf",
    sizeBytes: 1024,
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new VerificationDocument(
    input as Partial<VerificationDocumentFields>,
  )
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("VerificationDocument model registration and conventions", () => {
  it("registers with the explicit verification_documents collection", () => {
    expect(VerificationDocument.modelName).toBe("VerificationDocument");
    expect(VERIFICATION_DOCUMENT_MODEL_NAME).toBe("VerificationDocument");
    expect(VerificationDocument.collection.collectionName).toBe(
      "verification_documents",
    );
    expect(COLLECTION_NAMES.verificationDocuments).toBe(
      "verification_documents",
    );
    expect(mongoose.models.VerificationDocument).toBe(VerificationDocument);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(VerificationDocument.schema.options.timestamps).toBe(true);
    expect(VerificationDocument.schema.options.versionKey).toBe(false);
    expect(VerificationDocument.schema.options.strict).toBe(true);
    expect(VerificationDocument.schema.options.autoIndex).toBe(false);
    expect(VerificationDocument.schema.path("createdAt")?.instance).toBe(
      "Date",
    );
    expect(VerificationDocument.schema.path("updatedAt")?.instance).toBe(
      "Date",
    );
  });

  it("defines only allowlisted private-storage metadata paths", () => {
    expect(Object.keys(VerificationDocument.schema.paths).sort()).toEqual(
      [
        "operatorId",
        "uploadedBy",
        "documentType",
        "title",
        "description",
        "storageProvider",
        "storageKey",
        "mimeType",
        "sizeBytes",
        "checksumSha256",
        "fileName",
        "lastReviewedAt",
        "lastReviewedBy",
        "deletedAt",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
    const paths = Object.keys(VerificationDocument.schema.paths);
    expect(paths.some((path) => /url/i.test(path))).toBe(false);
  });

  it("defines operator, uploader, and private storage indexes with no TTL", () => {
    const indexes = VerificationDocument.schema.indexes();
    expect(
      indexes.find(
        ([fields]) => "operatorId" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_verification_documents_operator_created" });
    expect(
      indexes.find(
        ([fields]) => "uploadedBy" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_verification_documents_uploader_created" });
    const storageIndex = indexes.find(
      ([fields]) => "storageProvider" in fields && "storageKey" in fields,
    );
    expect(storageIndex?.[0]).toEqual({ storageProvider: 1, storageKey: 1 });
    expect(storageIndex?.[1]).toMatchObject({
      unique: true,
      name: "uniq_verification_documents_storage_ref",
    });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("VerificationDocument fields, private storage protection, and validation", () => {
  it("accepts a valid document", async () => {
    const document = new VerificationDocument(
      validInput({ checksumSha256: CHECKSUM, fileName: "license.pdf" }),
    );
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document.deletedAt).toBeUndefined();
  });

  it("requires every mandatory field", async () => {
    for (const field of [
      "operatorId",
      "uploadedBy",
      "documentType",
      "title",
      "storageProvider",
      "storageKey",
      "mimeType",
      "sizeBytes",
    ] as const) {
      const input = validInput();
      delete input[field];
      const error = await validationErrorFor(input);
      expect(error.errors[field]).toBeDefined();
    }
  });

  it("rejects unsupported document types and invalid metadata", async () => {
    expect(
      (await validationErrorFor(validInput({ documentType: "passport" as never })))
        .errors.documentType,
    ).toBeDefined();
    for (const documentType of VERIFICATION_DOCUMENT_TYPES) {
      const document = new VerificationDocument(validInput({ documentType }));
      await expect(document.validate()).resolves.toBeUndefined();
    }

    expect(
      (await validationErrorFor(validInput({ checksumSha256: "abc" as never })))
        .errors.checksumSha256,
    ).toBeDefined();
    expect(
      (await validationErrorFor(validInput({ sizeBytes: -1 }))).errors
        .sizeBytes,
    ).toBeDefined();
    expect(
      (await validationErrorFor(validInput({ sizeBytes: 1.5 }))).errors
        .sizeBytes,
    ).toBeDefined();
    expect(
      (await validationErrorFor(validInput({ title: "" }))).errors.title,
    ).toBeDefined();
    expect(
      (await validationErrorFor(validInput({ title: "x".repeat(201) }))).errors
        .title,
    ).toBeDefined();
    expect(
      (await validationErrorFor(validInput({ mimeType: "x".repeat(101) })))
        .errors.mimeType,
    ).toBeDefined();
  });

  it("keeps storageKey unselected and out of serialized output", async () => {
    expect(VerificationDocument.schema.path("storageKey")?.options.select).toBe(
      false,
    );
    const document = new VerificationDocument(validInput());
    document.storageKey = "synthetic/private/assigned-key";
    const json = document.toJSON();
    const object = document.toObject();
    expect(json).not.toHaveProperty("storageKey");
    expect(object).not.toHaveProperty("storageKey");
    expect(JSON.stringify(json)).not.toContain("synthetic/private/assigned-key");
  });

  it("stores a soft-deletion timestamp", async () => {
    const deletedAt = new Date("2026-09-01T08:00:00.000Z");
    const document = new VerificationDocument(validInput({ deletedAt }));
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document.deletedAt).toEqual(deletedAt);
  });
});
