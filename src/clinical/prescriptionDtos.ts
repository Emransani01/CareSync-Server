import type { PrescriptionRecord } from "./prescriptionRepository.js";

export interface PrescriptionMedicationDto {
  name: string;
  dosage: string;
  frequency: string;
  duration?: string;
  instructions?: string;
}

/** Safe prescription projection; no audit or internal storage metadata. */
export interface PrescriptionDto {
  id: string;
  appointmentId: string;
  patientId: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  diagnosis?: string;
  medications: PrescriptionMedicationDto[];
  advice?: string;
  followUpAt?: string;
  issuedAt: string;
  createdAt: string;
  updatedAt: string;
}

export function toPrescriptionDto(
  record: PrescriptionRecord,
): PrescriptionDto {
  return {
    id: record.id,
    appointmentId: record.appointmentId,
    patientId: record.patientId,
    operatorId: record.operatorId,
    clinicId: record.clinicId,
    departmentId: record.departmentId,
    ...(record.diagnosis !== undefined
      ? { diagnosis: record.diagnosis }
      : {}),
    medications: record.medications.map((medication) => ({
      name: medication.name,
      dosage: medication.dosage,
      frequency: medication.frequency,
      ...(medication.duration !== undefined
        ? { duration: medication.duration }
        : {}),
      ...(medication.instructions !== undefined
        ? { instructions: medication.instructions }
        : {}),
    })),
    ...(record.advice !== undefined ? { advice: record.advice } : {}),
    ...(record.followUpAt !== undefined
      ? { followUpAt: record.followUpAt.toISOString() }
      : {}),
    issuedAt: record.issuedAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
