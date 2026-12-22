import { Types } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { ConsultationNote } from "../models/ConsultationNote.model.js";
import type {
  ConsultationNoteRecord,
  ConsultationNoteRepository,
  CreateConsultationNoteCommand,
  ListOperatorConsultationNotesQuery,
  ListPatientConsultationNotesQuery,
  PaginatedConsultationNotes,
  UpdateConsultationNoteCommand,
} from "./consultationNoteRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function toConsultationNoteRecord(
  document: InstanceType<typeof ConsultationNote>,
): ConsultationNoteRecord {
  return {
    id: document._id.toString(),
    appointmentId: document.appointmentId.toString(),
    patientId: document.patientId.toString(),
    operatorId: document.operatorId.toString(),
    content: document.content,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongooseConsultationNoteRepository(): ConsultationNoteRepository {
  return {
    async createNote(
      command: CreateConsultationNoteCommand,
    ): Promise<ConsultationNoteRecord | null> {
      try {
        return await withTransaction(async (session) => {
          const [document] = await ConsultationNote.create(
            [
              {
                appointmentId: toObjectId(command.appointmentId),
                patientId: toObjectId(command.patientId),
                operatorId: toObjectId(command.operatorId),
                content: command.content,
              },
            ],
            { session },
          );
          if (!document) {
            throw new Error("Consultation note creation returned no document.");
          }
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audit,
                entityId: document._id.toString(),
              }),
            ],
            { session },
          );
          return toConsultationNoteRecord(document);
        });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          return null;
        }
        throw error;
      }
    },

    async updateNote(
      command: UpdateConsultationNoteCommand,
    ): Promise<ConsultationNoteRecord | null> {
      if (!isObjectIdHex(command.noteId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await ConsultationNote.findOneAndUpdate(
          {
            _id: toObjectId(command.noteId),
            operatorId: toObjectId(command.operatorId),
          },
          { $set: { content: command.content } },
          { returnDocument: "after", runValidators: true, session },
        ).exec();
        if (!document) {
          return null;
        }
        await AuditLog.create([toAuditLogDocument(command.audit)], { session });
        return toConsultationNoteRecord(document);
      });
    },

    async findNoteById(noteId) {
      if (!isObjectIdHex(noteId)) {
        return null;
      }
      const document = await ConsultationNote.findById(noteId).exec();
      return document ? toConsultationNoteRecord(document) : null;
    },

    async findNoteByAppointmentId(appointmentId) {
      if (!isObjectIdHex(appointmentId)) {
        return null;
      }
      const document = await ConsultationNote.findOne({
        appointmentId: toObjectId(appointmentId),
      }).exec();
      return document ? toConsultationNoteRecord(document) : null;
    },

    async listNotesByPatient(
      query: ListPatientConsultationNotesQuery,
    ): Promise<PaginatedConsultationNotes> {
      if (!isObjectIdHex(query.patientId)) {
        return { items: [], totalItems: 0 };
      }
      const filter = { patientId: toObjectId(query.patientId) };
      const [items, totalItems] = await Promise.all([
        ConsultationNote.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        ConsultationNote.countDocuments(filter).exec(),
      ]);
      return { items: items.map(toConsultationNoteRecord), totalItems };
    },

    async listNotesByOperator(
      query: ListOperatorConsultationNotesQuery,
    ): Promise<PaginatedConsultationNotes> {
      if (!isObjectIdHex(query.operatorId)) {
        return { items: [], totalItems: 0 };
      }
      const filter = {
        operatorId: toObjectId(query.operatorId),
        ...(query.appointmentId !== undefined
          ? { appointmentId: toObjectId(query.appointmentId) }
          : {}),
      };
      const [items, totalItems] = await Promise.all([
        ConsultationNote.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        ConsultationNote.countDocuments(filter).exec(),
      ]);
      return { items: items.map(toConsultationNoteRecord), totalItems };
    },

    async appendAudit(audit) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },
  };
}
