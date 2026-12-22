import type { VerificationDocumentType } from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export type PendingVerificationAudit = Omit<AuditLogInput, "entityId">;

/**
 * Internal verification-document record. `storageKey` is a private reference
 * that must never be exposed through an API DTO.
 */
export interface VerificationDocumentRecord {
  id: string;
  operatorId: string;
  uploadedBy: string;
  documentType: VerificationDocumentType;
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

export interface CreateVerificationDocumentCommand {
  operatorId: string;
  uploadedBy: string;
  documentType: VerificationDocumentType;
  title: string;
  description?: string;
  storageProvider: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  fileName: string;
  now: Date;
  audit: PendingVerificationAudit;
}

export interface ListVerificationDocumentsQuery {
  operatorId: string;
  skip: number;
  limit: number;
}

export interface PaginatedVerificationDocuments {
  items: VerificationDocumentRecord[];
  totalItems: number;
}

export interface SoftDeleteVerificationDocumentCommand {
  documentId: string;
  operatorId: string;
  now: Date;
  audit: PendingVerificationAudit;
}

/**
 * Persistence boundary for private operator verification documents. Document
 * bytes live in private object storage; this repository stores only metadata
 * and the opaque storage reference.
 */
export interface VerificationDocumentRepository {
  createDocument(
    command: CreateVerificationDocumentCommand,
  ): Promise<VerificationDocumentRecord>;
  findDocumentById(
    documentId: string,
  ): Promise<VerificationDocumentRecord | null>;
  findDocumentsByIds(
    documentIds: readonly string[],
  ): Promise<VerificationDocumentRecord[]>;
  listDocumentsByOperator(
    query: ListVerificationDocumentsQuery,
  ): Promise<PaginatedVerificationDocuments>;
  softDeleteDocument(
    command: SoftDeleteVerificationDocumentCommand,
  ): Promise<VerificationDocumentRecord | null>;
  /** Counts operator profiles that still reference the document. */
  countProfileReferences(documentId: string): Promise<number>;
  appendAudit(audit: AuditLogInput): Promise<void>;
}
