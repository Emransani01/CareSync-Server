import type { VerificationDocumentType } from "../models/shared/enums.js";
import type { VerificationDocumentRecord } from "./verificationDocumentRepository.js";

/**
 * Safe verification-document projection. Deliberately excludes the storage
 * provider/key, deletion marker, and any URL: documents are private and are
 * retrievable only through audited admin endpoints.
 */
export interface VerificationDocumentDto {
  id: string;
  operatorId: string;
  documentType: VerificationDocumentType;
  title: string;
  description?: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256?: string;
  fileName?: string;
  createdAt: string;
  updatedAt: string;
}

export function toVerificationDocumentDto(
  record: VerificationDocumentRecord,
): VerificationDocumentDto {
  return {
    id: record.id,
    operatorId: record.operatorId,
    documentType: record.documentType,
    title: record.title,
    ...(record.description !== undefined
      ? { description: record.description }
      : {}),
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    ...(record.checksumSha256 !== undefined
      ? { checksumSha256: record.checksumSha256 }
      : {}),
    ...(record.fileName !== undefined ? { fileName: record.fileName } : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
