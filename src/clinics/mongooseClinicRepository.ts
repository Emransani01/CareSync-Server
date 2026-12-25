import { Types, type QueryFilter } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import {
  Clinic,
  type ClinicDocument,
  type ClinicFields,
} from "../models/Clinic.model.js";
import { Department } from "../models/Department.model.js";
import type {
  ClinicRecord,
  ClinicRepository,
  ListClinicsQuery,
} from "./clinicRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsPattern(value: string): RegExp {
  return new RegExp(escapeRegex(value), "i");
}

function toClinicRecord(document: ClinicDocument): ClinicRecord {
  const [longitude, latitude] = document.location.coordinates;
  return {
    id: document._id.toString(),
    name: document.name,
    slug: document.slug,
    ...(document.description !== undefined
      ? { description: document.description }
      : {}),
    address: document.address,
    city: document.city,
    ...(document.upazila !== undefined ? { upazila: document.upazila } : {}),
    ...(document.division !== undefined
      ? { division: document.division }
      : {}),
    ...(document.district !== undefined
      ? { district: document.district }
      : {}),
    location: {
      longitude: longitude ?? 0,
      latitude: latitude ?? 0,
    },
    ...(document.imageUrl !== undefined
      ? { imageUrl: document.imageUrl }
      : {}),
    departmentIds: document.departmentIds.map((id) => id.toString()),
    amenities: [...document.amenities],
    verificationStatus: document.verificationStatus,
    ...(document.verificationSubmittedAt !== undefined
      ? { verificationSubmittedAt: document.verificationSubmittedAt }
      : {}),
    ...(document.verifiedAt !== undefined
      ? { verifiedAt: document.verifiedAt }
      : {}),
    ...(document.verifiedBy !== undefined
      ? { verifiedBy: document.verifiedBy.toString() }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongooseClinicRepository(): ClinicRepository {
  return {
    async list(query: ListClinicsQuery) {
      const filter: QueryFilter<ClinicFields> = {};
      if (query.q) {
        const pattern = containsPattern(query.q);
        filter.$or = [
          { name: pattern },
          { slug: pattern },
          { address: pattern },
          { city: pattern },
        ];
      }
      if (query.division !== undefined) {
        filter.division = query.division;
      }
      if (query.district !== undefined) {
        filter.district = query.district;
      }
      if (query.city !== undefined) {
        filter.city = containsPattern(query.city);
      }
      if (query.verificationStatus !== undefined) {
        filter.verificationStatus = query.verificationStatus;
      }

      const [documents, totalItems] = await Promise.all([
        Clinic.find(filter)
          .sort({ name: 1, _id: 1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        Clinic.countDocuments(filter).exec(),
      ]);
      return {
        items: documents.map(toClinicRecord),
        totalItems,
      };
    },

    async findById(clinicId) {
      if (!isObjectIdHex(clinicId)) {
        return null;
      }
      const document = await Clinic.findById(toObjectId(clinicId)).exec();
      return document ? toClinicRecord(document) : null;
    },

    async findBySlug(slug) {
      const document = await Clinic.findOne({ slug }).exec();
      return document ? toClinicRecord(document) : null;
    },

    async existingDepartmentIds(ids) {
      const valid = ids.filter(isObjectIdHex);
      if (valid.length === 0) {
        return [];
      }
      const documents = await Department.find({
        _id: { $in: valid.map(toObjectId) },
      })
        .select({ _id: 1 })
        .exec();
      return documents.map((document) => document._id.toString());
    },

    async create(command) {
      return withTransaction(async (session) => {
        const [document] = await Clinic.create(
          [
            {
              name: command.name,
              slug: command.slug,
              ...(command.description !== undefined
                ? { description: command.description }
                : {}),
              address: command.address,
              city: command.city,
              ...(command.upazila !== undefined ? { upazila: command.upazila } : {}),
              ...(command.division !== undefined
                ? { division: command.division }
                : {}),
              ...(command.district !== undefined
                ? { district: command.district }
                : {}),
              location: {
                type: "Point",
                coordinates: [
                  command.location.longitude,
                  command.location.latitude,
                ],
              },
              ...(command.imageUrl !== undefined
                ? { imageUrl: command.imageUrl }
                : {}),
              departmentIds: [...command.departmentIds],
              amenities: [...command.amenities],
            },
          ],
          { session },
        );
        if (!document) {
          throw new Error("Clinic creation returned no document.");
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
        return toClinicRecord(document);
      });
    },

    async update(command) {
      if (!isObjectIdHex(command.clinicId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await Clinic.findByIdAndUpdate(
          toObjectId(command.clinicId),
          {
            $set: command.patch.set,
            ...(command.patch.unset.length > 0
              ? {
                  $unset: Object.fromEntries(
                    command.patch.unset.map((field) => [field, 1]),
                  ),
                }
              : {}),
          },
          {
            returnDocument: "after",
            runValidators: true,
            session,
          },
        ).exec();
        if (!document) {
          return null;
        }
        await AuditLog.create([toAuditLogDocument(command.audit)], {
          session,
        });
        return toClinicRecord(document);
      });
    },

    async setVerification(command) {
      if (!isObjectIdHex(command.clinicId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await Clinic.findOneAndUpdate(
          {
            _id: toObjectId(command.clinicId),
            verificationStatus: command.expectedStatus,
          },
          {
            $set: {
              verificationStatus: command.nextStatus,
              ...(command.nextStatus === "verified"
                ? {
                    verifiedAt: command.verifiedAt,
                    verifiedBy: command.verifiedBy,
                  }
                : {}),
            },
            ...(command.nextStatus === "pending"
              ? { $unset: { verifiedAt: 1, verifiedBy: 1 } }
              : {}),
          },
          {
            returnDocument: "after",
            runValidators: true,
            session,
          },
        ).exec();
        if (!document) {
          return null;
        }
        await AuditLog.create([toAuditLogDocument(command.audit)], {
          session,
        });
        return toClinicRecord(document);
      });
    },
  };
}
