import type {
  ClinicalRecordType,
  SymptomSeverity,
} from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export type PendingClinicalAudit = Omit<AuditLogInput, "entityId">;

export interface ClinicalRecordRecord {
  id: string;
  patientId: string;
  appointmentId?: string;
  recordedBy: string;
  recordedByRole: "patient" | "operator";
  recordType: ClinicalRecordType;
  title: string;
  description?: string;
  symptoms: string[];
  severity?: SymptomSeverity;
  onsetAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateClinicalRecordCommand {
  patientId: string;
  appointmentId?: string;
  recordedBy: string;
  recordedByRole: "patient" | "operator";
  recordType: ClinicalRecordType;
  title: string;
  description?: string;
  symptoms: string[];
  severity?: SymptomSeverity;
  onsetAt?: Date;
  now: Date;
  audit: PendingClinicalAudit;
}

export interface ListClinicalRecordsQuery {
  patientId: string;
  recordType?: ClinicalRecordType;
  skip: number;
  limit: number;
}

export interface PaginatedClinicalRecords {
  items: ClinicalRecordRecord[];
  totalItems: number;
}

/**
 * Persistence boundary for patient clinical records (medical history and
 * symptom logs). Access control is enforced by the service; records are always
 * scoped to a patient and optionally to one of that patient's appointments.
 */
export interface ClinicalRecordRepository {
  createRecord(
    command: CreateClinicalRecordCommand,
  ): Promise<ClinicalRecordRecord>;
  findRecordById(recordId: string): Promise<ClinicalRecordRecord | null>;
  listRecordsByPatient(
    query: ListClinicalRecordsQuery,
  ): Promise<PaginatedClinicalRecords>;
  appendAudit(audit: AuditLogInput): Promise<void>;
}
