import { Types } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import {
  MedicalDocument,
  type MedicalDocumentDocument,
} from "../models/MedicalDocument.model.js";
import type {
  CreateMedicalDocumentCommand,
  ListMedicalDocumentsQuery,
  MedicalDocumentRecord,
  MedicalDocumentRepository,
  PaginatedMedicalDocuments,
  SoftDeleteMedicalDocumentCommand,
} from "./medicalDocumentRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toMedicalDocumentRecord(
  document: MedicalDocumentDocument,
): MedicalDocumentRecord {
  return {
    id: document._id.toString(),
    patientId: document.patientId.toString(),
    ...(document.appointmentId !== undefined
      ? { appointmentId: document.appointmentId.toString() }
      : {}),
    uploadedBy: document.uploadedBy.toString(),
    documentType: document.documentType,
    title: document.title,
    ...(document.description !== undefined
      ? { description: document.description }
      : {}),
    storageProvider: document.storageProvider,
    storageKey: document.storageKey,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    ...(document.checksumSha256 !== undefined
      ? { checksumSha256: document.checksumSha256 }
      : {}),
    ...(document.fileName !== undefined ? { fileName: document.fileName } : {}),
    ...(document.deletedAt !== undefined
      ? { deletedAt: document.deletedAt }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongooseMedicalDocumentRepository(): MedicalDocumentRepository {
  return {
    async createDocument(
      command: CreateMedicalDocumentCommand,
    ): Promise<MedicalDocumentRecord> {
      return withTransaction(async (session) => {
        const [document] = await MedicalDocument.create(
          [
            {
              patientId: toObjectId(command.patientId),
              ...(command.appointmentId !== undefined
                ? { appointmentId: toObjectId(command.appointmentId) }
                : {}),
              uploadedBy: toObjectId(command.uploadedBy),
              documentType: command.documentType,
              title: command.title,
              ...(command.description !== undefined
                ? { description: command.description }
                : {}),
              storageProvider: command.storageProvider,
              storageKey: command.storageKey,
              mimeType: command.mimeType,
              sizeBytes: command.sizeBytes,
              checksumSha256: command.checksumSha256,
              fileName: command.fileName,
            },
          ],
          { session },
        );
        if (!document) {
          throw new Error("Medical document creation returned no document.");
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
        return toMedicalDocumentRecord(document);
      });
    },

    async findDocumentById(documentId) {
      if (!isObjectIdHex(documentId)) {
        return null;
      }
      const document = await MedicalDocument.findById(documentId)
        .select("+storageKey")
        .exec();
      return document ? toMedicalDocumentRecord(document) : null;
    },

    async listDocumentsByPatient(
      query: ListMedicalDocumentsQuery,
    ): Promise<PaginatedMedicalDocuments> {
      const filter = {
        patientId: toObjectId(query.patientId),
        deletedAt: { $exists: false },
      };
      const [items, totalItems] = await Promise.all([
        MedicalDocument.find(filter)
          .select("+storageKey")
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        MedicalDocument.countDocuments(filter).exec(),
      ]);
      return {
        items: items.map((item) => toMedicalDocumentRecord(item)),
        totalItems,
      };
    },

    async softDeleteDocument(
      command: SoftDeleteMedicalDocumentCommand,
    ): Promise<MedicalDocumentRecord | null> {
      if (!isObjectIdHex(command.documentId) || !isObjectIdHex(command.patientId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await MedicalDocument.findOneAndUpdate(
          {
            _id: toObjectId(command.documentId),
            patientId: toObjectId(command.patientId),
            deletedAt: { $exists: false },
          },
          { $set: { deletedAt: command.now } },
          { returnDocument: "after", session },
        )
          .select("+storageKey")
          .exec();
        if (!document) {
          return null;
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
        return toMedicalDocumentRecord(document);
      });
    },

    async appendAudit(audit) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },
  };
}
