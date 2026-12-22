import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { AppointmentRepository } from "../appointments/appointmentRepository.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import {
  buildPaginationMetadata,
  computeSkip,
} from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import { objectIdSchema } from "../validation/auth.schemas.js";
import {
  consultationNoteIdParamSchema,
  consultationNoteListQuerySchema,
  consultationNoteWriteSchema,
  operatorConsultationNoteListQuerySchema,
} from "../validation/consultationNote.schemas.js";
import {
  toConsultationNoteDto,
  type ConsultationNoteDto,
} from "./consultationNoteDtos.js";
import {
  consultationNoteAccessDenied,
  consultationNoteAlreadyExists,
  consultationNoteNotAllowed,
} from "./consultationNoteErrors.js";
import type { ConsultationNoteRepository } from "./consultationNoteRepository.js";

export interface ConsultationNoteServiceDependencies {
  repository: ConsultationNoteRepository;
  appointments: Pick<AppointmentRepository, "findAppointmentById">;
  now?: () => Date;
}

export interface ConsultationNoteListResult {
  items: ConsultationNoteDto[];
  pagination: PaginationMetadata;
}

export interface ConsultationNoteDownload {
  text: string;
  fileName: string;
}

export class ConsultationNoteService {
  private readonly repository: ConsultationNoteRepository;
  private readonly appointments: ConsultationNoteServiceDependencies["appointments"];
  private readonly now: () => Date;

  constructor(dependencies: ConsultationNoteServiceDependencies) {
    this.repository = dependencies.repository;
    this.appointments = dependencies.appointments;
    this.now = dependencies.now ?? (() => new Date());
  }

  /**
   * Creates the single consultation note for the operator's own appointment.
   * Patient and operator ownership are copied from the appointment.
   */
  async createForOperator(
    operatorId: string,
    rawAppointmentId: unknown,
    rawInput: unknown,
  ): Promise<ConsultationNoteDto> {
    const appointmentId = parseWithZod(
      objectIdSchema,
      rawAppointmentId,
    ).toLowerCase();
    const input = parseWithZod(consultationNoteWriteSchema, rawInput);
    const appointment =
      await this.appointments.findAppointmentById(appointmentId);
    if (!appointment || appointment.operatorId !== operatorId) {
      throw consultationNoteAccessDenied();
    }
    if (
      appointment.status !== "in_progress" &&
      appointment.status !== "completed"
    ) {
      throw consultationNoteNotAllowed();
    }
    if (await this.repository.findNoteByAppointmentId(appointmentId)) {
      throw consultationNoteAlreadyExists();
    }

    const record = await this.repository.createNote({
      appointmentId,
      patientId: appointment.patientId,
      operatorId,
      content: input.content,
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: operatorId,
        actorRole: "operator",
        action: "consultation_note.created",
        entityType: "ConsultationNote",
        redactedSummary: buildAuditSummary("Consultation note created", {
          appointmentId,
          contentLength: input.content.length,
        }),
      },
    });
    if (!record) {
      throw consultationNoteAlreadyExists();
    }
    return toConsultationNoteDto(record);
  }

  async updateForOperator(
    operatorId: string,
    rawNoteId: unknown,
    rawInput: unknown,
  ): Promise<ConsultationNoteDto> {
    const noteId = parseWithZod(
      consultationNoteIdParamSchema,
      rawNoteId,
    ).toLowerCase();
    const input = parseWithZod(consultationNoteWriteSchema, rawInput);
    const updated = await this.repository.updateNote({
      noteId,
      operatorId,
      content: input.content,
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: operatorId,
        actorRole: "operator",
        action: "consultation_note.updated",
        entityType: "ConsultationNote",
        entityId: noteId,
        redactedSummary: buildAuditSummary("Consultation note updated", {
          contentLength: input.content.length,
        }),
      },
    });
    if (!updated) {
      throw consultationNoteAccessDenied();
    }
    return toConsultationNoteDto(updated);
  }

  async listForOperator(
    operatorId: string,
    rawQuery: unknown,
  ): Promise<ConsultationNoteListResult> {
    const query = parseWithZod(
      operatorConsultationNoteListQuerySchema,
      rawQuery ?? {},
    );
    const result = await this.repository.listNotesByOperator({
      operatorId,
      ...(query.appointmentId !== undefined
        ? { appointmentId: query.appointmentId.toLowerCase() }
        : {}),
      skip: computeSkip(query.page, query.limit),
      limit: query.limit,
    });
    return {
      items: result.items.map(toConsultationNoteDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async getForOperator(
    operatorId: string,
    rawNoteId: unknown,
  ): Promise<ConsultationNoteDto> {
    const noteId = parseWithZod(
      consultationNoteIdParamSchema,
      rawNoteId,
    ).toLowerCase();
    const record = await this.repository.findNoteById(noteId);
    if (!record || record.operatorId !== operatorId) {
      throw consultationNoteAccessDenied();
    }
    return toConsultationNoteDto(record);
  }

  async listForPatient(
    patientId: string,
    rawQuery: unknown,
  ): Promise<ConsultationNoteListResult> {
    const query = parseWithZod(
      consultationNoteListQuerySchema,
      rawQuery ?? {},
    );
    const result = await this.repository.listNotesByPatient({
      patientId,
      skip: computeSkip(query.page, query.limit),
      limit: query.limit,
    });
    return {
      items: result.items.map(toConsultationNoteDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async getForPatient(
    patientId: string,
    rawNoteId: unknown,
  ): Promise<ConsultationNoteDto> {
    const noteId = parseWithZod(
      consultationNoteIdParamSchema,
      rawNoteId,
    ).toLowerCase();
    const record = await this.repository.findNoteById(noteId);
    if (!record || record.patientId !== patientId) {
      throw consultationNoteAccessDenied();
    }
    return toConsultationNoteDto(record);
  }

  private async buildDownload(
    note: ConsultationNoteDto,
    actor: { actorId: string; actorRole: "patient" | "operator" },
  ): Promise<ConsultationNoteDownload> {
    const appointment = await this.appointments.findAppointmentById(
      note.appointmentId,
    );
    await this.repository.appendAudit({
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: "consultation_note.downloaded",
      entityType: "ConsultationNote",
      entityId: note.id,
      redactedSummary: buildAuditSummary("Consultation note downloaded", {
        appointmentId: note.appointmentId,
      }),
    });
    const lines = [
      "CareSync Consultation Note",
      `Note ID: ${note.id}`,
      `Appointment ID: ${note.appointmentId}`,
      ...(appointment
        ? [`Appointment date: ${appointment.startsAt.toISOString()}`]
        : []),
      `Patient ID: ${note.patientId}`,
      `Operator ID: ${note.operatorId}`,
      `Created: ${note.createdAt}`,
      `Updated: ${note.updatedAt}`,
      "",
      note.content,
      "",
    ];
    return {
      text: lines.join("\n"),
      fileName: `consultation-note-${note.id}.txt`,
    };
  }

  async downloadForOperator(
    operatorId: string,
    rawNoteId: unknown,
  ): Promise<ConsultationNoteDownload> {
    const note = await this.getForOperator(operatorId, rawNoteId);
    return this.buildDownload(note, {
      actorId: operatorId,
      actorRole: "operator",
    });
  }

  async downloadForPatient(
    patientId: string,
    rawNoteId: unknown,
  ): Promise<ConsultationNoteDownload> {
    const note = await this.getForPatient(patientId, rawNoteId);
    return this.buildDownload(note, {
      actorId: patientId,
      actorRole: "patient",
    });
  }
}
