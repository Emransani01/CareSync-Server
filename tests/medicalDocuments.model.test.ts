import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  MedicalDocument,
  MEDICAL_DOCUMENT_CHECKSUM_PATTERN,
  MEDICAL_DOCUMENT_MODEL_NAME,
  MEDICAL_DOCUMENT_STORAGE_KEY_MAX_LENGTH,
  MEDICAL_DOCUMENT_TITLE_MAX_LENGTH,
  type MedicalDocumentFields,
} from "../src/models/MedicalDocument.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { MEDICAL_DOCUMENT_TYPES } from "../src/models/shared/enums.js";

const PATIENT_ID = new Types.ObjectId();
const APPOINTMENT_ID = new Types.ObjectId();
const UPLOADER_ID = new Types.ObjectId();
const CHECKSUM = "a".repeat(64);

type RawInput = Partial<Record<keyof MedicalDocumentFields, unknown>>;

function validInput(
  overrides: Partial<MedicalDocumentFields> = {},
): Partial<MedicalDocumentFields> {
  return {
    patientId: PATIENT_ID,
    uploadedBy: UPLOADER_ID,
    documentType: "lab_report",
    title: "Synthetic lab report",
    storageProvider: "synthetic-private-storage",
    storageKey: "synthetic/private/key-1",
    mimeType: "application/pdf",
    sizeBytes: 1024,
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new MedicalDocument(input as Partial<MedicalDocumentFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("MedicalDocument model registration and conventions", () => {
  it("registers with the explicit medical_documents collection", () => {
    expect(MedicalDocument.modelName).toBe("MedicalDocument");
    expect(MEDICAL_DOCUMENT_MODEL_NAME).toBe("MedicalDocument");
    expect(MedicalDocument.collection.collectionName).toBe("medical_documents");
    expect(COLLECTION_NAMES.medicalDocuments).toBe("medical_documents");
    expect(mongoose.models.MedicalDocument).toBe(MedicalDocument);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(MedicalDocument.schema.options.timestamps).toBe(true);
    expect(MedicalDocument.schema.options.versionKey).toBe(false);
    expect(MedicalDocument.schema.options.strict).toBe(true);
    expect(MedicalDocument.schema.options.autoIndex).toBe(false);
    expect(MedicalDocument.schema.path("createdAt")?.instance).toBe("Date");
    expect(MedicalDocument.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted private-storage metadata paths", () => {
    expect(Object.keys(MedicalDocument.schema.paths).sort()).toEqual(
      [
        "patientId",
        "appointmentId",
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
        "deletedAt",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines no public file URL fields", () => {
    const paths = Object.keys(MedicalDocument.schema.paths);
    expect(paths.some((path) => /url/i.test(path))).toBe(false);
    for (const path of [
      "url",
      "publicUrl",
      "fileUrl",
      "secureUrl",
      "downloadUrl",
      "imageUrl",
    ]) {
      expect(MedicalDocument.schema.path(path)).toBeUndefined();
    }
  });

  it("defines patient, appointment, uploader, and private storage indexes with no TTL", () => {
    const indexes = MedicalDocument.schema.indexes();
    expect(
      indexes.find(
        ([fields]) => "patientId" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_medical_documents_patient_created" });
    expect(
      indexes.find(([fields]) => "appointmentId" in fields)?.[1],
    ).toMatchObject({ name: "idx_medical_documents_appointment" });
    expect(
      indexes.find(
        ([fields]) => "uploadedBy" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_medical_documents_uploader_created" });

    const storageIndex = indexes.find(
      ([fields]) => "storageProvider" in fields && "storageKey" in fields,
    );
    expect(storageIndex?.[0]).toEqual({ storageProvider: 1, storageKey: 1 });
    expect(storageIndex?.[1]).toMatchObject({
      unique: true,
      name: "uniq_medical_documents_storage_ref",
    });

    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("MedicalDocument fields, private storage protection, and validation", () => {
  it("accepts a valid document with optional appointment omitted", async () => {
    const document = new MedicalDocument(validInput());
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document.appointmentId).toBeUndefined();
    expect(document.deletedAt).toBeUndefined();
    expect(document.checksumSha256).toBeUndefined();
  });

  it("requires patient, uploader, type, title, storage metadata, MIME type, and size", async () => {
    const error = await validationErrorFor({});
    for (const field of [
      "patientId",
      "uploadedBy",
      "documentType",
      "title",
      "storageProvider",
      "storageKey",
      "mimeType",
      "sizeBytes",
    ]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
    expect(error.errors.appointmentId).toBeUndefined();
  });

  it("references User for patient/uploader and Appointment when applicable", () => {
    expect(MedicalDocument.schema.path("patientId")?.options.ref).toBe("User");
    expect(MedicalDocument.schema.path("uploadedBy")?.options.ref).toBe("User");
    expect(MedicalDocument.schema.path("appointmentId")?.options.ref).toBe(
      "Appointment",
    );

    const linked = new MedicalDocument(
      validInput({ appointmentId: APPOINTMENT_ID }),
    );
    expect(linked.appointmentId).toEqual(APPOINTMENT_ID);
  });

  it("rejects invalid ObjectId references", async () => {
    const error = await validationErrorFor({
      ...validInput(),
      patientId: "bad",
      appointmentId: "bad",
      uploadedBy: "bad",
    });
    expect(error.errors.patientId?.kind).toBe("ObjectId");
    expect(error.errors.appointmentId?.kind).toBe("ObjectId");
    expect(error.errors.uploadedBy?.kind).toBe("ObjectId");
  });

  it("accepts all approved document types and rejects others", async () => {
    for (const documentType of MEDICAL_DOCUMENT_TYPES) {
      await expect(
        new MedicalDocument(validInput({ documentType })).validate(),
      ).resolves.toBeUndefined();
    }
    const error = await validationErrorFor(
      validInput({ documentType: "insurance_card" as never }),
    );
    expect(error.errors.documentType?.kind).toBe("enum");
  });

  it("validates sizeBytes as a non-negative safe integer", async () => {
    for (const sizeBytes of [
      -1,
      10.5,
      Number.NaN,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      const error = await validationErrorFor(validInput({ sizeBytes }));
      expect(error.errors.sizeBytes).toBeDefined();
    }
    await expect(
      new MedicalDocument(validInput({ sizeBytes: 0 })).validate(),
    ).resolves.toBeUndefined();
  });

  it("normalizes MIME type and validates optional SHA-256 checksum", async () => {
    const document = new MedicalDocument(
      validInput({
        mimeType: "  APPLICATION/PDF  ",
        checksumSha256: CHECKSUM,
      }),
    );
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document.mimeType).toBe("application/pdf");
    expect(MEDICAL_DOCUMENT_CHECKSUM_PATTERN.test(CHECKSUM)).toBe(true);

    const badChecksum = await validationErrorFor(
      validInput({ checksumSha256: "z".repeat(64) }),
    );
    expect(badChecksum.errors.checksumSha256?.kind).toBe("regexp");
    const shortChecksum = await validationErrorFor(
      validInput({ checksumSha256: "a".repeat(63) }),
    );
    expect(shortChecksum.errors.checksumSha256?.kind).toBe("regexp");
  });

  it("trims text fields and enforces title and storage key length limits", async () => {
    const document = new MedicalDocument(
      validInput({
        title: "  Synthetic title  ",
        description: "  Synthetic description  ",
        fileName: "  synthetic.pdf  ",
      }),
    );
    expect(document.title).toBe("Synthetic title");
    expect(document.description).toBe("Synthetic description");
    expect(document.fileName).toBe("synthetic.pdf");

    const tooLong = await validationErrorFor(
      validInput({
        title: "x".repeat(MEDICAL_DOCUMENT_TITLE_MAX_LENGTH + 1),
        storageKey: "x".repeat(MEDICAL_DOCUMENT_STORAGE_KEY_MAX_LENGTH + 1),
      }),
    );
    expect(tooLong.errors.title?.kind).toBe("maxlength");
    expect(tooLong.errors.storageKey?.kind).toBe("maxlength");
  });

  it("marks storageKey select:false and strips it from JSON/object serialization", async () => {
    const storageKeyPath = MedicalDocument.schema.path("storageKey");
    expect(storageKeyPath?.options.select).toBe(false);

    const document = new MedicalDocument(
      validInput({ storageKey: "synthetic/private/secret-key" }),
    );
    await expect(document.validate()).resolves.toBeUndefined();

    expect(document.storageKey).toBe("synthetic/private/secret-key");
    const json = document.toJSON() as Record<string, unknown>;
    const object = document.toObject() as Record<string, unknown>;
    expect(json.storageKey).toBeUndefined();
    expect(object.storageKey).toBeUndefined();
    expect(JSON.stringify(document)).not.toContain("secret-key");
  });

  it("supports soft-deletion and description metadata without inventing storage policy", async () => {
    const deletedAt = new Date("2030-01-02T00:00:00.000Z");
    const document = new MedicalDocument(
      validInput({ deletedAt, description: "Synthetic description" }),
    );
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document.deletedAt?.toISOString()).toBe(deletedAt.toISOString());
  });
});
