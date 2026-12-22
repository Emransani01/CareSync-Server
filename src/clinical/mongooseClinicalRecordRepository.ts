import { Types } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { ClinicalRecord } from "../models/ClinicalRecord.model.js";
import type {
  ClinicalRecordRecord,
  ClinicalRecordRepository,
  CreateClinicalRecordCommand,
  ListClinicalRecordsQuery,
  PaginatedClinicalRecords,
} from "./clinicalRecordRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toClinicalRecordRecord(
  document: InstanceType<typeof ClinicalRecord>,
): ClinicalRecordRecord {
  return {
    id: document._id.toString(),
    patientId: document.patientId.toString(),
    ...(document.appointmentId !== undefined
      ? { appointmentId: document.appointmentId.toString() }
      : {}),
    recordedBy: document.recordedBy.toString(),
    recordedByRole: document.recordedByRole,
    recordType: document.recordType,
    title: document.title,
    ...(document.description !== undefined
      ? { description: document.description }
      : {}),
    symptoms: [...(document.symptoms ?? [])],
    ...(document.severity !== undefined
      ? { severity: document.severity }
      : {}),
    ...(document.onsetAt !== undefined ? { onsetAt: document.onsetAt } : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongooseClinicalRecordRepository(): ClinicalRecordRepository {
  return {
    async createRecord(
      command: CreateClinicalRecordCommand,
    ): Promise<ClinicalRecordRecord> {
      return withTransaction(async (session) => {
        const [document] = await ClinicalRecord.create(
          [
            {
              patientId: toObjectId(command.patientId),
              ...(command.appointmentId !== undefined
                ? { appointmentId: toObjectId(command.appointmentId) }
                : {}),
              recordedBy: toObjectId(command.recordedBy),
              recordedByRole: command.recordedByRole,
              recordType: command.recordType,
              title: command.title,
              ...(command.description !== undefined
                ? { description: command.description }
                : {}),
              symptoms: [...command.symptoms],
              ...(command.severity !== undefined
                ? { severity: command.severity }
                : {}),
              ...(command.onsetAt !== undefined
                ? { onsetAt: command.onsetAt }
                : {}),
            },
          ],
          { session },
        );
        if (!document) {
          throw new Error("Clinical record creation returned no document.");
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
        return toClinicalRecordRecord(document);
      });
    },

    async findRecordById(recordId) {
      if (!isObjectIdHex(recordId)) {
        return null;
      }
      const document = await ClinicalRecord.findById(recordId).exec();
      return document ? toClinicalRecordRecord(document) : null;
    },

    async listRecordsByPatient(
      query: ListClinicalRecordsQuery,
    ): Promise<PaginatedClinicalRecords> {
      if (!isObjectIdHex(query.patientId)) {
        return { items: [], totalItems: 0 };
      }
      const filter = {
        patientId: toObjectId(query.patientId),
        ...(query.recordType !== undefined
          ? { recordType: query.recordType }
          : {}),
      };
      const [items, totalItems] = await Promise.all([
        ClinicalRecord.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        ClinicalRecord.countDocuments(filter).exec(),
      ]);
      return {
        items: items.map(toClinicalRecordRecord),
        totalItems,
      };
    },

    async appendAudit(audit) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },
  };
}
