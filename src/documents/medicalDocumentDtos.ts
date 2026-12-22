import type { MedicalDocumentType } from "../models/shared/enums.js";
import type { MedicalDocumentRecord } from "./medicalDocumentRepository.js";

export interface MedicalDocumentDto {
  id: string;
  patientId: string;
  appointmentId?: string;
  uploadedBy: string;
  documentType: MedicalDocumentType;
  title: string;
  description?: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256?: string;
  fileName?: string;
  createdAt: string;
  updatedAt: string;
}

export function toMedicalDocumentDto(
  record: MedicalDocumentRecord,
): MedicalDocumentDto {
  return {
    id: record.id,
    patientId: record.patientId,
    ...(record.appointmentId !== undefined
      ? { appointmentId: record.appointmentId }
      : {}),
    uploadedBy: record.uploadedBy,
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
