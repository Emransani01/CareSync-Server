import { Types } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { Prescription } from "../models/Prescription.model.js";
import type {
  CreatePrescriptionCommand,
  ListOperatorPrescriptionsQuery,
  ListPatientPrescriptionsQuery,
  PaginatedPrescriptions,
  PrescriptionRecord,
  PrescriptionRepository,
} from "./prescriptionRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toPrescriptionRecord(
  document: InstanceType<typeof Prescription>,
): PrescriptionRecord {
  return {
    id: document._id.toString(),
    appointmentId: document.appointmentId.toString(),
    patientId: document.patientId.toString(),
    operatorId: document.operatorId.toString(),
    clinicId: document.clinicId.toString(),
    departmentId: document.departmentId.toString(),
    ...(document.diagnosis !== undefined
      ? { diagnosis: document.diagnosis }
      : {}),
    medications: (document.medications ?? []).map((medication) => ({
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
    ...(document.advice !== undefined ? { advice: document.advice } : {}),
    ...(document.followUpAt !== undefined
      ? { followUpAt: document.followUpAt }
      : {}),
    issuedAt: document.issuedAt,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongoosePrescriptionRepository(): PrescriptionRepository {
  return {
    async createPrescription(
      command: CreatePrescriptionCommand,
    ): Promise<PrescriptionRecord> {
      return withTransaction(async (session) => {
        const [document] = await Prescription.create(
          [
            {
              appointmentId: toObjectId(command.appointmentId),
              patientId: toObjectId(command.patientId),
              operatorId: toObjectId(command.operatorId),
              clinicId: toObjectId(command.clinicId),
              departmentId: toObjectId(command.departmentId),
              ...(command.diagnosis !== undefined
                ? { diagnosis: command.diagnosis }
                : {}),
              medications: command.medications.map((medication) => ({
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
              ...(command.advice !== undefined
                ? { advice: command.advice }
                : {}),
              ...(command.followUpAt !== undefined
                ? { followUpAt: command.followUpAt }
                : {}),
              issuedAt: command.issuedAt,
            },
          ],
          { session },
        );
        if (!document) {
          throw new Error("Prescription creation returned no document.");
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
        return toPrescriptionRecord(document);
      });
    },

    async findPrescriptionById(prescriptionId) {
      if (!isObjectIdHex(prescriptionId)) {
        return null;
      }
      const document = await Prescription.findById(prescriptionId).exec();
      return document ? toPrescriptionRecord(document) : null;
    },

    async listPrescriptionsByPatient(
      query: ListPatientPrescriptionsQuery,
    ): Promise<PaginatedPrescriptions> {
      if (!isObjectIdHex(query.patientId)) {
        return { items: [], totalItems: 0 };
      }
      const filter = { patientId: toObjectId(query.patientId) };
      const [items, totalItems] = await Promise.all([
        Prescription.find(filter)
          .sort({ issuedAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        Prescription.countDocuments(filter).exec(),
      ]);
      return { items: items.map(toPrescriptionRecord), totalItems };
    },

    async listPrescriptionsByOperator(
      query: ListOperatorPrescriptionsQuery,
    ): Promise<PaginatedPrescriptions> {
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
        Prescription.find(filter)
          .sort({ issuedAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        Prescription.countDocuments(filter).exec(),
      ]);
      return { items: items.map(toPrescriptionRecord), totalItems };
    },

    async appendAudit(audit) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },
  };
}
