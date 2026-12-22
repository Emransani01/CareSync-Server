import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type {
  ConsultationNoteRecord,
  ConsultationNoteRepository,
  CreateConsultationNoteCommand,
  ListOperatorConsultationNotesQuery,
  ListPatientConsultationNotesQuery,
  PaginatedConsultationNotes,
  UpdateConsultationNoteCommand,
} from "../../src/clinical/consultationNoteRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneRecord(note: ConsultationNoteRecord): ConsultationNoteRecord {
  return {
    ...note,
    createdAt: new Date(note.createdAt),
    updatedAt: new Date(note.updatedAt),
  };
}

interface StoredAudit extends AuditLogInput {
  createdAt: Date;
}

/** In-memory consultation-note repository for unit and HTTP tests. */
export class InMemoryConsultationNoteRepository
  implements ConsultationNoteRepository
{
  public readonly records: ConsultationNoteRecord[] = [];
  public readonly audits: StoredAudit[] = [];

  async createNote(
    command: CreateConsultationNoteCommand,
  ): Promise<ConsultationNoteRecord | null> {
    if (
      this.records.some(
        (entry) => entry.appointmentId === command.appointmentId,
      )
    ) {
      return null;
    }
    const record: ConsultationNoteRecord = {
      id: newId(),
      appointmentId: command.appointmentId,
      patientId: command.patientId,
      operatorId: command.operatorId,
      content: command.content,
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

  async updateNote(
    command: UpdateConsultationNoteCommand,
  ): Promise<ConsultationNoteRecord | null> {
    const record = this.records.find(
      (entry) =>
        entry.id === command.noteId && entry.operatorId === command.operatorId,
    );
    if (!record) {
      return null;
    }
    record.content = command.content;
    record.updatedAt = new Date(command.now);
    this.audits.push({
      ...command.audit,
      createdAt: new Date(command.now),
    });
    return cloneRecord(record);
  }

  async findNoteById(
    noteId: string,
  ): Promise<ConsultationNoteRecord | null> {
    const record = this.records.find((entry) => entry.id === noteId);
    return record ? cloneRecord(record) : null;
  }

  async findNoteByAppointmentId(
    appointmentId: string,
  ): Promise<ConsultationNoteRecord | null> {
    const record = this.records.find(
      (entry) => entry.appointmentId === appointmentId,
    );
    return record ? cloneRecord(record) : null;
  }

  private paginate(
    matching: ConsultationNoteRecord[],
    skip: number,
    limit: number,
  ): PaginatedConsultationNotes {
    return {
      items: matching.slice(skip, skip + limit).map(cloneRecord),
      totalItems: matching.length,
    };
  }

  async listNotesByPatient(
    query: ListPatientConsultationNotesQuery,
  ): Promise<PaginatedConsultationNotes> {
    const matching = this.records
      .filter((entry) => entry.patientId === query.patientId)
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      );
    return this.paginate(matching, query.skip, query.limit);
  }

  async listNotesByOperator(
    query: ListOperatorConsultationNotesQuery,
  ): Promise<PaginatedConsultationNotes> {
    const matching = this.records
      .filter(
        (entry) =>
          entry.operatorId === query.operatorId &&
          (query.appointmentId === undefined ||
            entry.appointmentId === query.appointmentId),
      )
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      );
    return this.paginate(matching, query.skip, query.limit);
  }

  async appendAudit(audit: AuditLogInput): Promise<void> {
    this.audits.push({ ...audit, createdAt: new Date() });
  }
}
