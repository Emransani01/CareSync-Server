import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type {
  CreatePrescriptionCommand,
  ListOperatorPrescriptionsQuery,
  ListPatientPrescriptionsQuery,
  PaginatedPrescriptions,
  PrescriptionRecord,
  PrescriptionRepository,
} from "../../src/clinical/prescriptionRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneRecord(record: PrescriptionRecord): PrescriptionRecord {
  return {
    ...record,
    medications: record.medications.map((medication) => ({
      ...medication,
    })),
    ...(record.followUpAt ? { followUpAt: new Date(record.followUpAt) } : {}),
    issuedAt: new Date(record.issuedAt),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

interface StoredAudit extends AuditLogInput {
  createdAt: Date;
}

/** In-memory prescription repository for unit and HTTP tests. */
export class InMemoryPrescriptionRepository
  implements PrescriptionRepository
{
  public readonly records: PrescriptionRecord[] = [];
  public readonly audits: StoredAudit[] = [];
  public failNextCreate = false;

  async createPrescription(
    command: CreatePrescriptionCommand,
  ): Promise<PrescriptionRecord> {
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error("Synthetic prescription persistence failure.");
    }
    const record: PrescriptionRecord = {
      id: newId(),
      appointmentId: command.appointmentId,
      patientId: command.patientId,
      operatorId: command.operatorId,
      clinicId: command.clinicId,
      departmentId: command.departmentId,
      ...(command.diagnosis !== undefined
        ? { diagnosis: command.diagnosis }
        : {}),
      medications: command.medications.map((medication) => ({
        ...medication,
      })),
      ...(command.advice !== undefined ? { advice: command.advice } : {}),
      ...(command.followUpAt !== undefined
        ? { followUpAt: new Date(command.followUpAt) }
        : {}),
      issuedAt: new Date(command.issuedAt),
      createdAt: new Date(command.issuedAt),
      updatedAt: new Date(command.issuedAt),
    };
    this.records.push(record);
    this.audits.push({
      ...command.audit,
      entityId: record.id,
      createdAt: new Date(command.issuedAt),
    });
    return cloneRecord(record);
  }

  async findPrescriptionById(
    prescriptionId: string,
  ): Promise<PrescriptionRecord | null> {
    const record = this.records.find((entry) => entry.id === prescriptionId);
    return record ? cloneRecord(record) : null;
  }

  private paginate(
    matching: PrescriptionRecord[],
    skip: number,
    limit: number,
  ): PaginatedPrescriptions {
    return {
      items: matching.slice(skip, skip + limit).map(cloneRecord),
      totalItems: matching.length,
    };
  }

  async listPrescriptionsByPatient(
    query: ListPatientPrescriptionsQuery,
  ): Promise<PaginatedPrescriptions> {
    const matching = this.records
      .filter((entry) => entry.patientId === query.patientId)
      .sort(
        (left, right) =>
          right.issuedAt.getTime() - left.issuedAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      );
    return this.paginate(matching, query.skip, query.limit);
  }

  async listPrescriptionsByOperator(
    query: ListOperatorPrescriptionsQuery,
  ): Promise<PaginatedPrescriptions> {
    const matching = this.records
      .filter(
        (entry) =>
          entry.operatorId === query.operatorId &&
          (query.appointmentId === undefined ||
            entry.appointmentId === query.appointmentId),
      )
      .sort(
        (left, right) =>
          right.issuedAt.getTime() - left.issuedAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      );
    return this.paginate(matching, query.skip, query.limit);
  }

  async appendAudit(audit: AuditLogInput): Promise<void> {
    this.audits.push({ ...audit, createdAt: new Date() });
  }
}
