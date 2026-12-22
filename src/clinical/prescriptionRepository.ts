import type { AuditLogInput } from "../operators/operatorRepository.js";

export type PendingPrescriptionAudit = Omit<AuditLogInput, "entityId">;

export interface PrescriptionMedicationRecord {
  name: string;
  dosage: string;
  frequency: string;
  duration?: string;
  instructions?: string;
}

export interface PrescriptionRecord {
  id: string;
  appointmentId: string;
  patientId: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  diagnosis?: string;
  medications: PrescriptionMedicationRecord[];
  advice?: string;
  followUpAt?: Date;
  issuedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreatePrescriptionCommand {
  appointmentId: string;
  patientId: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  diagnosis?: string;
  medications: PrescriptionMedicationRecord[];
  advice?: string;
  followUpAt?: Date;
  issuedAt: Date;
  audit: PendingPrescriptionAudit;
}

export interface ListPatientPrescriptionsQuery {
  patientId: string;
  skip: number;
  limit: number;
}

export interface ListOperatorPrescriptionsQuery {
  operatorId: string;
  appointmentId?: string;
  skip: number;
  limit: number;
}

export interface PaginatedPrescriptions {
  items: PrescriptionRecord[];
  totalItems: number;
}

/**
 * Persistence boundary for digital prescriptions. A prescription always
 * belongs to exactly one appointment, and its patient/operator/clinic context
 * is copied from that appointment by the service.
 */
export interface PrescriptionRepository {
  createPrescription(
    command: CreatePrescriptionCommand,
  ): Promise<PrescriptionRecord>;
  findPrescriptionById(
    prescriptionId: string,
  ): Promise<PrescriptionRecord | null>;
  listPrescriptionsByPatient(
    query: ListPatientPrescriptionsQuery,
  ): Promise<PaginatedPrescriptions>;
  listPrescriptionsByOperator(
    query: ListOperatorPrescriptionsQuery,
  ): Promise<PaginatedPrescriptions>;
  appendAudit(audit: AuditLogInput): Promise<void>;
}
