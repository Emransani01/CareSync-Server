import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  MEDICAL_DOCUMENT_TYPES,
  type MedicalDocumentType,
} from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const MEDICAL_DOCUMENT_MODEL_NAME = "MedicalDocument" as const;
export const MEDICAL_DOCUMENT_TITLE_MAX_LENGTH = 200;
export const MEDICAL_DOCUMENT_DESCRIPTION_MAX_LENGTH = 1000;
export const MEDICAL_DOCUMENT_STORAGE_PROVIDER_MAX_LENGTH = 64;
export const MEDICAL_DOCUMENT_STORAGE_KEY_MAX_LENGTH = 512;
export const MEDICAL_DOCUMENT_MIME_TYPE_MAX_LENGTH = 100;
export const MEDICAL_DOCUMENT_FILE_NAME_MAX_LENGTH = 255;
export const MEDICAL_DOCUMENT_CHECKSUM_PATTERN = /^[a-f0-9]{64}$/;

export interface MedicalDocumentFields {
  patientId: Types.ObjectId;
  appointmentId?: Types.ObjectId;
  uploadedBy: Types.ObjectId;
  documentType: MedicalDocumentType;
  title: string;
  description?: string;
  storageProvider: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256?: string;
  fileName?: string;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const medicalDocumentSchema = new Schema<MedicalDocumentFields>(
  {
    patientId: objectIdRef("User"),
    appointmentId: objectIdRef("Appointment", false),
    uploadedBy: objectIdRef("User"),
    documentType: {
      type: String,
      enum: [...MEDICAL_DOCUMENT_TYPES],
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: MEDICAL_DOCUMENT_TITLE_MAX_LENGTH,
    },
    description: {
      type: String,
      trim: true,
      maxlength: MEDICAL_DOCUMENT_DESCRIPTION_MAX_LENGTH,
    },
    // Provider-neutral private storage reference. No public URL field exists.
    storageProvider: {
      type: String,
      required: true,
      trim: true,
      maxlength: MEDICAL_DOCUMENT_STORAGE_PROVIDER_MAX_LENGTH,
    },
    storageKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: MEDICAL_DOCUMENT_STORAGE_KEY_MAX_LENGTH,
      select: false,
    },
    mimeType: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: MEDICAL_DOCUMENT_MIME_TYPE_MAX_LENGTH,
    },
    sizeBytes: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: (value: number) =>
          Number.isSafeInteger(value) && value >= 0,
        message: "sizeBytes must be a non-negative safe integer",
      },
    },
    checksumSha256: {
      type: String,
      trim: true,
      lowercase: true,
      match: [
        MEDICAL_DOCUMENT_CHECKSUM_PATTERN,
        "checksumSha256 must be 64 lowercase hexadecimal characters",
      ],
    },
    fileName: {
      type: String,
      trim: true,
      maxlength: MEDICAL_DOCUMENT_FILE_NAME_MAX_LENGTH,
    },
    deletedAt: {
      type: Date,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(medicalDocumentSchema, {
  sensitiveFields: ["storageKey"],
});

medicalDocumentSchema.index(
  { patientId: 1, createdAt: -1 },
  { name: "idx_medical_documents_patient_created" },
);

medicalDocumentSchema.index(
  { appointmentId: 1 },
  { name: "idx_medical_documents_appointment" },
);

medicalDocumentSchema.index(
  { uploadedBy: 1, createdAt: -1 },
  { name: "idx_medical_documents_uploader_created" },
);

medicalDocumentSchema.index(
  { storageProvider: 1, storageKey: 1 },
  { unique: true, name: "uniq_medical_documents_storage_ref" },
);

// No TTL index: retention policy is not approved.

export const MedicalDocument = registerModel<MedicalDocumentFields>(
  MEDICAL_DOCUMENT_MODEL_NAME,
  COLLECTION_NAMES.medicalDocuments,
  medicalDocumentSchema,
);

export type MedicalDocumentDocument =
  HydratedDocument<MedicalDocumentFields>;
