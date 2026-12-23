import { Types } from "mongoose";

import type {
  AuditLogInput,
  OperatorRepository,
} from "../../src/operators/operatorRepository.js";
import type {
  CreateVerificationDocumentCommand,
  ListVerificationDocumentsQuery,
  PaginatedVerificationDocuments,
  SoftDeleteVerificationDocumentCommand,
  VerificationDocumentRecord,
  VerificationDocumentRepository,
} from "../../src/verification/verificationDocumentRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneRecord(
  record: VerificationDocumentRecord,
): VerificationDocumentRecord {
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
 * In-memory verification-document metadata repository for unit and HTTP
 * tests. Mirrors the Mongoose repository's audit pairing and soft-delete
 * semantics without connecting to MongoDB.
 */
export class InMemoryVerificationDocumentRepository
  implements VerificationDocumentRepository
{
  public readonly records: VerificationDocumentRecord[] = [];
  public readonly audits: StoredAudit[] = [];
  public readonly referencedDocumentIds = new Set<string>();
  public failNextCreate = false;
  public failNextAuditAppend = false;

  /** Optional shared profile repository for BM&DC/verification reference checks. */
  private readonly operatorRepository?: Pick<
    OperatorRepository,
    "findProfileByUserId"
  >;

  constructor(
    operatorRepository?: Pick<OperatorRepository, "findProfileByUserId">,
  ) {
    this.operatorRepository = operatorRepository;
  }

  async createDocument(
    command: CreateVerificationDocumentCommand,
  ): Promise<VerificationDocumentRecord> {
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error("Synthetic verification document persistence failure.");
    }
    const record: VerificationDocumentRecord = {
      id: newId(),
      operatorId: command.operatorId,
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
  ): Promise<VerificationDocumentRecord | null> {
    const record = this.records.find((entry) => entry.id === documentId);
    return record ? cloneRecord(record) : null;
  }

  async findDocumentsByIds(
    documentIds: readonly string[],
  ): Promise<VerificationDocumentRecord[]> {
    const wanted = new Set(documentIds);
    return this.records
      .filter((entry) => wanted.has(entry.id))
      .map(cloneRecord);
  }

  async listDocumentsByOperator(
    query: ListVerificationDocumentsQuery,
  ): Promise<PaginatedVerificationDocuments> {
    const matching = this.records
      .filter(
        (entry) =>
          entry.operatorId === query.operatorId &&
          entry.deletedAt === undefined,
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
    command: SoftDeleteVerificationDocumentCommand,
  ): Promise<VerificationDocumentRecord | null> {
    const record = this.records.find(
      (entry) =>
        entry.id === command.documentId &&
        entry.operatorId === command.operatorId &&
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

  async countProfileReferences(documentId: string): Promise<number> {
    if (this.referencedDocumentIds.has(documentId)) {
      return 1;
    }
    if (!this.operatorRepository) {
      return 0;
    }
    // Only profiles that reference this document are loaded; no separate
    // reference registry is needed, mirroring the Mongoose $or query.
    const operatorIds = Array.from(
      new Set(this.records.map((record) => record.operatorId)),
    );
    for (const operatorId of operatorIds) {
      const profile = await this.operatorRepository.findProfileByUserId(
        operatorId,
      );
      if (!profile) {
        continue;
      }
      const referenced = [
        ...(profile.verificationDocumentIds ?? []),
        ...(profile.bmdcEvidenceDocumentIds ?? []),
        ...(profile.verificationEvidenceHistory ?? []).flatMap(
          (entry) => entry.documentIds,
        ),
        ...(profile.bmdcReviewHistory ?? []).flatMap(
          (entry) => entry.documentIds,
        ),
      ];
      if (referenced.some((id) => id === documentId)) {
        return 1;
      }
    }
    return 0;
  }

  async appendAudit(audit: AuditLogInput): Promise<void> {
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic verification document audit failure.");
    }
    this.audits.push({ ...audit, createdAt: new Date() });
  }
}
