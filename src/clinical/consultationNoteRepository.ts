import type { AuditLogInput } from "../operators/operatorRepository.js";

export type PendingConsultationNoteAudit = Omit<AuditLogInput, "entityId">;

export interface ConsultationNoteRecord {
  id: string;
  appointmentId: string;
  patientId: string;
  operatorId: string;
  content: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateConsultationNoteCommand {
  appointmentId: string;
  patientId: string;
  operatorId: string;
  content: string;
  now: Date;
  audit: PendingConsultationNoteAudit;
}

export interface UpdateConsultationNoteCommand {
  noteId: string;
  operatorId: string;
  content: string;
  now: Date;
  audit: AuditLogInput;
}

export interface ListPatientConsultationNotesQuery {
  patientId: string;
  skip: number;
  limit: number;
}

export interface ListOperatorConsultationNotesQuery {
  operatorId: string;
  appointmentId?: string;
  skip: number;
  limit: number;
}

export interface PaginatedConsultationNotes {
  items: ConsultationNoteRecord[];
  totalItems: number;
}

/**
 * Persistence boundary for consultation notes. There is at most one note per
 * appointment; patient/operator ownership is copied from the appointment.
 */
export interface ConsultationNoteRepository {
  /** Returns null when a note already exists for the appointment. */
  createNote(
    command: CreateConsultationNoteCommand,
  ): Promise<ConsultationNoteRecord | null>;
  /** Returns null when the note is missing or not owned by the operator. */
  updateNote(
    command: UpdateConsultationNoteCommand,
  ): Promise<ConsultationNoteRecord | null>;
  findNoteById(noteId: string): Promise<ConsultationNoteRecord | null>;
  findNoteByAppointmentId(
    appointmentId: string,
  ): Promise<ConsultationNoteRecord | null>;
  listNotesByPatient(
    query: ListPatientConsultationNotesQuery,
  ): Promise<PaginatedConsultationNotes>;
  listNotesByOperator(
    query: ListOperatorConsultationNotesQuery,
  ): Promise<PaginatedConsultationNotes>;
  appendAudit(audit: AuditLogInput): Promise<void>;
}
