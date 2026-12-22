import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type {
  CreateMedicalDocumentCommand,
  ListMedicalDocumentsQuery,
  MedicalDocumentRecord,
  MedicalDocumentRepository,
  PaginatedMedicalDocuments,
  SoftDeleteMedicalDocumentCommand,
} from "../../src/documents/medicalDocumentRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneRecord(record: MedicalDocumentRecord): MedicalDocumentRecord {
  return {
    ...record,
    ...(record.deletedAt ? { deletedAt: new Date(record.deletedAt) } : {}),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

interface StoredAudit extends AuditLogInput {
  createdAt: Date;
}

/**
 * In-memory private document metadata repository for unit and HTTP tests.
 * Mirrors the Mongoose repository's transactional audit pairing semantics.
 */
export class InMemoryMedicalDocumentRepository
  implements MedicalDocumentRepository
{
  public readonly records: MedicalDocumentRecord[] = [];
  public readonly audits: StoredAudit[] = [];
  public failNextCreate = false;
  public failNextAuditAppend = false;

  async createDocument(
    command: CreateMedicalDocumentCommand,
  ): Promise<MedicalDocumentRecord> {
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error("Synthetic medical document persistence failure.");
    }
    const record: MedicalDocumentRecord = {
      id: newId(),
      patientId: command.patientId,
      ...(command.appointmentId !== undefined
        ? { appointmentId: command.appointmentId }
        : {}),
      uploadedBy: command.uploadedBy,
      documentType: command.documentType,
      title: command.title,
      ...(command.description !== undefined
        ? { description: command.description }
        : {}),
      storageProvider: command.storageProvider,
      storageKey: command.storageKey,
      mimeType: command.mimeType,
      sizeBytes: command.sizeBytes,
      checksumSha256: command.checksumSha256,
      fileName: command.fileName,
      createdAt: new Date(command.now),
      updatedAt: new Date(command.now),
    };
    this.records.push(record);
    this.audits.push({
      ...command.audit,
      entityId: record.id,
      createdAt: new Date(command.now),
    });
    return cloneRecord(record);
  }

  async findDocumentById(
    documentId: string,
  ): Promise<MedicalDocumentRecord | null> {
    const record = this.records.find((entry) => entry.id === documentId);
    return record ? cloneRecord(record) : null;
  }

  async listDocumentsByPatient(
    query: ListMedicalDocumentsQuery,
  ): Promise<PaginatedMedicalDocuments> {
    const matching = this.records
      .filter(
        (entry) =>
          entry.patientId === query.patientId && entry.deletedAt === undefined,
      )
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      );
    return {
      items: matching
        .slice(query.skip, query.skip + query.limit)
        .map(cloneRecord),
      totalItems: matching.length,
    };
  }

  async softDeleteDocument(
    command: SoftDeleteMedicalDocumentCommand,
  ): Promise<MedicalDocumentRecord | null> {
    const record = this.records.find(
      (entry) =>
        entry.id === command.documentId &&
        entry.patientId === command.patientId &&
        entry.deletedAt === undefined,
    );
    if (!record) {
      return null;
    }
    record.deletedAt = new Date(command.now);
    record.updatedAt = new Date(command.now);
    this.audits.push({
      ...command.audit,
      entityId: record.id,
      createdAt: new Date(command.now),
    });
    return cloneRecord(record);
  }

  async appendAudit(audit: AuditLogInput): Promise<void> {
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic medical document audit failure.");
    }
    this.audits.push({ ...audit, createdAt: new Date() });
  }
}
