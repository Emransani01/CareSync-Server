import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  VERIFICATION_DOCUMENT_TYPES,
  type VerificationDocumentType,
} from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const VERIFICATION_DOCUMENT_MODEL_NAME = "VerificationDocument" as const;
export const VERIFICATION_DOCUMENT_TITLE_MAX_LENGTH = 200;
export const VERIFICATION_DOCUMENT_DESCRIPTION_MAX_LENGTH = 1000;
export const VERIFICATION_DOCUMENT_STORAGE_PROVIDER_MAX_LENGTH = 64;
export const VERIFICATION_DOCUMENT_STORAGE_KEY_MAX_LENGTH = 512;
export const VERIFICATION_DOCUMENT_MIME_TYPE_MAX_LENGTH = 100;
export const VERIFICATION_DOCUMENT_FILE_NAME_MAX_LENGTH = 255;
export const VERIFICATION_DOCUMENT_CHECKSUM_PATTERN = /^[a-f0-9]{64}$/;

export interface VerificationDocumentFields {
  operatorId: Types.ObjectId;
  uploadedBy: Types.ObjectId;
  documentType: VerificationDocumentType;
  title: string;
  description?: string;
  storageProvider: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256?: string;
  fileName?: string;
  /**
   * Last verification decision that reviewed this document. Written inside
   * the decision transaction so a concurrent soft delete conflicts.
   */
  lastReviewedAt?: Date;
  lastReviewedBy?: Types.ObjectId;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const verificationDocumentSchema = new Schema<VerificationDocumentFields>(
  {
    operatorId: objectIdRef("User"),
    uploadedBy: objectIdRef("User"),
    documentType: {
      type: String,
      enum: [...VERIFICATION_DOCUMENT_TYPES],
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: VERIFICATION_DOCUMENT_TITLE_MAX_LENGTH,
    },
    description: {
      type: String,
      trim: true,
      maxlength: VERIFICATION_DOCUMENT_DESCRIPTION_MAX_LENGTH,
    },
    // Provider-neutral private storage reference. No public URL field exists.
    storageProvider: {
      type: String,
      required: true,
      trim: true,
      maxlength: VERIFICATION_DOCUMENT_STORAGE_PROVIDER_MAX_LENGTH,
    },
    storageKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: VERIFICATION_DOCUMENT_STORAGE_KEY_MAX_LENGTH,
      select: false,
    },
    mimeType: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: VERIFICATION_DOCUMENT_MIME_TYPE_MAX_LENGTH,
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
        VERIFICATION_DOCUMENT_CHECKSUM_PATTERN,
        "checksumSha256 must be 64 lowercase hexadecimal characters",
      ],
    },
    fileName: {
      type: String,
      trim: true,
      maxlength: VERIFICATION_DOCUMENT_FILE_NAME_MAX_LENGTH,
    },
    lastReviewedAt: {
      type: Date,
    },
    lastReviewedBy: objectIdRef("User", false),
    deletedAt: {
      type: Date,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(verificationDocumentSchema, {
  sensitiveFields: ["storageKey"],
});

verificationDocumentSchema.index(
  { operatorId: 1, createdAt: -1 },
  { name: "idx_verification_documents_operator_created" },
);

verificationDocumentSchema.index(
  { uploadedBy: 1, createdAt: -1 },
  { name: "idx_verification_documents_uploader_created" },
);

verificationDocumentSchema.index(
  { storageProvider: 1, storageKey: 1 },
  { unique: true, name: "uniq_verification_documents_storage_ref" },
);

// No TTL index: credential retention policy requires explicit review.

export const VerificationDocument = registerModel<VerificationDocumentFields>(
  VERIFICATION_DOCUMENT_MODEL_NAME,
  COLLECTION_NAMES.verificationDocuments,
  verificationDocumentSchema,
);

export type VerificationDocumentDocument =
  HydratedDocument<VerificationDocumentFields>;
