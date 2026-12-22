import type { ConsultationNoteRecord } from "./consultationNoteRepository.js";

/** Safe consultation-note projection. */
export interface ConsultationNoteDto {
  id: string;
  appointmentId: string;
  patientId: string;
  operatorId: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export function toConsultationNoteDto(
  record: ConsultationNoteRecord,
): ConsultationNoteDto {
  return {
    id: record.id,
    appointmentId: record.appointmentId,
    patientId: record.patientId,
    operatorId: record.operatorId,
    content: record.content,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
