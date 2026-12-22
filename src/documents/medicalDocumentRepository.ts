import type { MedicalDocumentType } from "../models/shared/enums.js";

export interface MedicalDocumentRecord {
  id: string;
  patientId: string;
  appointmentId?: string;
  uploadedBy: string;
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

export interface CreateMedicalDocumentCommand {
  patientId: string;
  appointmentId?: string;
  uploadedBy: string;
  documentType: MedicalDocumentType;
  title: string;
  description?: string;
  storageProvider: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  fileName: string;
  now: Date;
  audit: {
    actorType: "user";
    actorId: string;
    actorRole: "patient";
    action: string;
    entityType: string;
    redactedSummary: string;
  };
}

export interface SoftDeleteMedicalDocumentCommand {
  documentId: string;
  patientId: string;
  now: Date;
  audit: {
    actorType: "user";
    actorId: string;
    actorRole: "patient";
    action: string;
    entityType: string;
    redactedSummary: string;
  };
}

export interface ListMedicalDocumentsQuery {
  patientId: string;
  skip: number;
  limit: number;
}

export interface PaginatedMedicalDocuments {
  items: MedicalDocumentRecord[];
  totalItems: number;
}

export interface MedicalDocumentRepository {
  createDocument(
    command: CreateMedicalDocumentCommand,
  ): Promise<MedicalDocumentRecord>;
  findDocumentById(documentId: string): Promise<MedicalDocumentRecord | null>;
  listDocumentsByPatient(
    query: ListMedicalDocumentsQuery,
  ): Promise<PaginatedMedicalDocuments>;
  softDeleteDocument(
    command: SoftDeleteMedicalDocumentCommand,
  ): Promise<MedicalDocumentRecord | null>;
  appendAudit(audit: {
    actorType: "user";
    actorId: string;
    actorRole: "patient" | "operator";
    action: string;
    entityType: string;
    entityId: string;
    redactedSummary: string;
  }): Promise<void>;
}
