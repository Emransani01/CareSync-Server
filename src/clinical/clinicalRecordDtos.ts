import type {
  ClinicalRecordType,
  SymptomSeverity,
} from "../models/shared/enums.js";
import type { ClinicalRecordRecord } from "./clinicalRecordRepository.js";

/** Safe clinical-record projection with no storage or audit internals. */
export interface ClinicalRecordDto {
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
  onsetAt?: string;
  createdAt: string;
  updatedAt: string;
}

export function toClinicalRecordDto(
  record: ClinicalRecordRecord,
): ClinicalRecordDto {
  return {
    id: record.id,
    patientId: record.patientId,
    ...(record.appointmentId !== undefined
      ? { appointmentId: record.appointmentId }
      : {}),
    recordedBy: record.recordedBy,
    recordedByRole: record.recordedByRole,
    recordType: record.recordType,
    title: record.title,
    ...(record.description !== undefined
      ? { description: record.description }
      : {}),
    symptoms: [...record.symptoms],
    ...(record.severity !== undefined ? { severity: record.severity } : {}),
    ...(record.onsetAt !== undefined
      ? { onsetAt: record.onsetAt.toISOString() }
      : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
