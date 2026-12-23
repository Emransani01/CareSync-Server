import { Types, type QueryFilter } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { AuditLog } from "../models/AuditLog.model.js";
import {
  Department,
  type DepartmentDocument,
  type DepartmentFields,
} from "../models/Department.model.js";
import { withTransaction } from "../config/database.js";
import type {
  DepartmentRecord,
  DepartmentRepository,
  ListDepartmentsQuery,
} from "./departmentRepository.js";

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

function toDepartmentRecord(document: DepartmentDocument): DepartmentRecord {
  return {
    id: document._id.toString(),
    name: document.name,
    slug: document.slug,
    ...(document.description !== undefined
      ? { description: document.description }
      : {}),
    ...(document.icon !== undefined ? { icon: document.icon } : {}),
    isActive: document.isActive,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongooseDepartmentRepository(): DepartmentRepository {
  return {
    async list(query: ListDepartmentsQuery) {
      const filter: QueryFilter<DepartmentFields> = {};
      if (query.q) {
        const pattern = containsPattern(query.q);
        filter.$or = [
          { name: pattern },
          { slug: pattern },
          { description: pattern },
        ];
      }
      if (query.isActive !== undefined) {
        filter.isActive = query.isActive;
      }

      const [documents, totalItems] = await Promise.all([
        Department.find(filter)
          .sort({ name: 1, _id: 1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        Department.countDocuments(filter).exec(),
      ]);
      return {
        items: documents.map(toDepartmentRecord),
        totalItems,
      };
    },

    async findById(departmentId) {
      if (!isObjectIdHex(departmentId)) {
        return null;
      }
      const document = await Department.findById(
        toObjectId(departmentId),
      ).exec();
      return document ? toDepartmentRecord(document) : null;
    },

    async findByName(name) {
      const document = await Department.findOne({ name })
        .collation({ locale: "en", strength: 2 })
        .exec();
      return document ? toDepartmentRecord(document) : null;
    },

    async findBySlug(slug) {
      const document = await Department.findOne({ slug }).exec();
      return document ? toDepartmentRecord(document) : null;
    },

    async create(command) {
      return withTransaction(async (session) => {
        const [document] = await Department.create(
          [
            {
              name: command.name,
              slug: command.slug,
              ...(command.description !== undefined
                ? { description: command.description }
                : {}),
              ...(command.icon !== undefined ? { icon: command.icon } : {}),
              isActive: true,
            },
          ],
          { session },
        );
        if (!document) {
          throw new Error("Department creation returned no document.");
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
        return toDepartmentRecord(document);
      });
    },

    async update(command) {
      if (!isObjectIdHex(command.departmentId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await Department.findByIdAndUpdate(
          toObjectId(command.departmentId),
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
        return toDepartmentRecord(document);
      });
    },

    async setActive(command) {
      if (!isObjectIdHex(command.departmentId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await Department.findOneAndUpdate(
          {
            _id: toObjectId(command.departmentId),
            isActive: command.expectedIsActive,
          },
          { $set: { isActive: command.nextIsActive } },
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
        return toDepartmentRecord(document);
      });
    },
  };
}
