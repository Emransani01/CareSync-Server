import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type {
  ClinicalRecordRecord,
  ClinicalRecordRepository,
  CreateClinicalRecordCommand,
  ListClinicalRecordsQuery,
  PaginatedClinicalRecords,
} from "../../src/clinical/clinicalRecordRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneRecord(record: ClinicalRecordRecord): ClinicalRecordRecord {
  return {
    ...record,
    symptoms: [...record.symptoms],
    ...(record.onsetAt ? { onsetAt: new Date(record.onsetAt) } : {}),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

interface StoredAudit extends AuditLogInput {
  createdAt: Date;
}

/** In-memory clinical-record repository for unit and HTTP tests. */
export class InMemoryClinicalRecordRepository
  implements ClinicalRecordRepository
{
  public readonly records: ClinicalRecordRecord[] = [];
  public readonly audits: StoredAudit[] = [];
  public failNextCreate = false;

  async createRecord(
    command: CreateClinicalRecordCommand,
  ): Promise<ClinicalRecordRecord> {
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error("Synthetic clinical record persistence failure.");
    }
    const record: ClinicalRecordRecord = {
      id: newId(),
      patientId: command.patientId,
      ...(command.appointmentId !== undefined
        ? { appointmentId: command.appointmentId }
        : {}),
      recordedBy: command.recordedBy,
      recordedByRole: command.recordedByRole,
      recordType: command.recordType,
      title: command.title,
      ...(command.description !== undefined
        ? { description: command.description }
        : {}),
      symptoms: [...command.symptoms],
      ...(command.severity !== undefined
        ? { severity: command.severity }
        : {}),
      ...(command.onsetAt !== undefined
        ? { onsetAt: new Date(command.onsetAt) }
        : {}),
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

  async findRecordById(
    recordId: string,
  ): Promise<ClinicalRecordRecord | null> {
    const record = this.records.find((entry) => entry.id === recordId);
    return record ? cloneRecord(record) : null;
  }

  async listRecordsByPatient(
    query: ListClinicalRecordsQuery,
  ): Promise<PaginatedClinicalRecords> {
    const matching = this.records
      .filter(
        (entry) =>
          entry.patientId === query.patientId &&
          (query.recordType === undefined ||
            entry.recordType === query.recordType),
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

  async appendAudit(audit: AuditLogInput): Promise<void> {
    this.audits.push({ ...audit, createdAt: new Date() });
  }
}
