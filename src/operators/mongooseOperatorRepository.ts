import { Types } from "mongoose";

import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { Clinic } from "../models/Clinic.model.js";
import { Department } from "../models/Department.model.js";
import {
  OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT,
  OperatorProfile,
} from "../models/OperatorProfile.model.js";
import { RefreshSession } from "../models/RefreshSession.model.js";
import { COLLECTION_NAMES } from "../models/shared/collectionNames.js";
import { User } from "../models/User.model.js";
import type {
  AccountStatusChangeCommand,
  AuditLogInput,
  AuditLogRecord,
  ListOperatorsQuery,
  OperatorAccountRecord,
  OperatorClinicRecord,
  OperatorDepartmentRecord,
  OperatorListRecord,
  OperatorProfileRecord,
  OperatorProfileUpdate,
  OperatorRepository,
  PaginatedOperatorRecords,
  VerificationDecisionCommand,
} from "./operatorRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toOperatorProfileRecord(
  document: InstanceType<typeof OperatorProfile>,
): OperatorProfileRecord {
  return {
    id: document._id.toString(),
    userId: document.userId.toString(),
    licenseNumber: document.licenseNumber,
    ...(document.bio !== undefined ? { bio: document.bio } : {}),
    qualifications: [...(document.qualifications ?? [])],
    ...(document.experienceYears !== undefined
      ? { experienceYears: document.experienceYears }
      : {}),
    departmentId: document.departmentId.toString(),
    clinicIds: (document.clinicIds ?? []).map((id) => id.toString()),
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

function toOperatorAccountRecord(
  document: InstanceType<typeof User>,
): OperatorAccountRecord {
  return {
    id: document._id.toString(),
    name: document.name,
    email: document.email,
    role: document.role,
    status: document.status,
    ...(document.avatarUrl !== undefined
      ? { avatarUrl: document.avatarUrl }
      : {}),
    ...(document.phone !== undefined ? { phone: document.phone } : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function toAuditLogRecord(
  document: InstanceType<typeof AuditLog>,
): AuditLogRecord {
  return {
    id: document._id.toString(),
    actorType: document.actorType,
    ...(document.actorId !== undefined
      ? { actorId: document.actorId.toString() }
      : {}),
    ...(document.actorRole !== undefined
      ? { actorRole: document.actorRole }
      : {}),
    action: document.action,
    entityType: document.entityType,
    entityId: document.entityId.toString(),
    redactedSummary: document.redactedSummary,
    createdAt: document.createdAt,
  };
}

function toAuditDocument(audit: AuditLogInput) {
  return {
    actorType: audit.actorType,
    ...(audit.actorId !== undefined
      ? { actorId: toObjectId(audit.actorId) }
      : {}),
    ...(audit.actorRole !== undefined ? { actorRole: audit.actorRole } : {}),
    action: audit.action,
    entityType: audit.entityType,
    entityId: toObjectId(audit.entityId),
    redactedSummary: audit.redactedSummary,
  };
}

interface OperatorListAggregationRow {
  items: Array<{
    userId: Types.ObjectId;
    verificationStatus: OperatorListRecord["verificationStatus"];
    createdAt: Date;
    updatedAt: Date;
    clinicCount: number;
    account: {
      name: string;
      email: string;
      status: AccountStatusChangeCommand["expectedStatus"];
    };
  }>;
  total: Array<{ count: number }>;
}

export function createMongooseOperatorRepository(): OperatorRepository {
  return {
    async findAccountById(userId) {
      if (!isObjectIdHex(userId)) {
        return null;
      }
      const document = await User.findById(userId)
        .select({
          name: 1,
          email: 1,
          role: 1,
          status: 1,
          avatarUrl: 1,
          phone: 1,
          createdAt: 1,
          updatedAt: 1,
        })
        .exec();
      return document ? toOperatorAccountRecord(document) : null;
    },

    async findProfileByUserId(userId) {
      if (!isObjectIdHex(userId)) {
        return null;
      }
      const document = await OperatorProfile.findOne({
        userId: toObjectId(userId),
      }).exec();
      return document ? toOperatorProfileRecord(document) : null;
    },

    async findDepartmentById(departmentId) {
      if (!isObjectIdHex(departmentId)) {
        return null;
      }
      const document = await Department.findById(departmentId)
        .select({ name: 1, slug: 1, icon: 1 })
        .lean()
        .exec();
      if (!document) {
        return null;
      }
      const record: OperatorDepartmentRecord = {
        id: document._id.toString(),
        name: document.name,
        slug: document.slug,
        ...(document.icon !== undefined ? { icon: document.icon } : {}),
      };
      return record;
    },

    async findClinicsByIds(clinicIds) {
      const objectIds = clinicIds
        .filter(isObjectIdHex)
        .map(toObjectId);
      if (objectIds.length === 0) {
        return [];
      }
      const documents = await Clinic.find({ _id: { $in: objectIds } })
        .select({
          name: 1,
          slug: 1,
          city: 1,
          address: 1,
          verificationStatus: 1,
        })
        .lean()
        .exec();
      return documents.map(
        (document): OperatorClinicRecord => ({
          id: document._id.toString(),
          name: document.name,
          slug: document.slug,
          city: document.city,
          address: document.address,
          verificationStatus: document.verificationStatus,
        }),
      );
    },

    async updateProfileByUserId(userId, update: OperatorProfileUpdate) {
      if (!isObjectIdHex(userId)) {
        return null;
      }

      const set: Record<string, unknown> = {};
      const unset: Record<string, 1> = {};

      if (update.set.bio !== undefined) {
        set.bio = update.set.bio;
      }
      if (update.set.qualifications !== undefined) {
        set.qualifications = update.set.qualifications;
      }
      if (update.set.experienceYears !== undefined) {
        set.experienceYears = update.set.experienceYears;
      }
      if (update.set.departmentId !== undefined) {
        set.departmentId = toObjectId(update.set.departmentId);
      }
      for (const field of update.unset) {
        unset[field] = 1;
      }

      return withTransaction(async (session) => {
        const hasProfileChange =
          Object.keys(set).length > 0 || Object.keys(unset).length > 0;
        const document = hasProfileChange
          ? await OperatorProfile.findOneAndUpdate(
              { userId: toObjectId(userId) },
              {
                ...(Object.keys(set).length > 0 ? { $set: set } : {}),
                ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
              },
              { returnDocument: "after", runValidators: true, session },
            ).exec()
          : await OperatorProfile.findOne({
              userId: toObjectId(userId),
            })
              .session(session)
              .exec();

        if (!document) {
          return null;
        }

        if (update.account) {
          const accountSet: Record<string, unknown> = {};
          const accountUnset: Record<string, 1> = {};
          if (update.account.set.name !== undefined) {
            accountSet.name = update.account.set.name;
          }
          if (update.account.set.phone !== undefined) {
            accountSet.phone = update.account.set.phone;
          }
          if (update.account.set.avatarUrl !== undefined) {
            accountSet.avatarUrl = update.account.set.avatarUrl;
          }
          for (const field of update.account.unset) {
            accountUnset[field] = 1;
          }
          if (
            Object.keys(accountSet).length > 0 ||
            Object.keys(accountUnset).length > 0
          ) {
            const updatedAccount = await User.findOneAndUpdate(
              { _id: toObjectId(userId), role: "operator" },
              {
                ...(Object.keys(accountSet).length > 0
                  ? { $set: accountSet }
                  : {}),
                ...(Object.keys(accountUnset).length > 0
                  ? { $unset: accountUnset }
                  : {}),
              },
              { returnDocument: "after", runValidators: true, session },
            ).exec();
            if (!updatedAccount) {
              throw new Error("Operator account was not found for profile update.");
            }
          }
        }

        return toOperatorProfileRecord(document);
      });
    },

    async addClinicAssociation(userId, clinicId) {
      if (!isObjectIdHex(userId) || !isObjectIdHex(clinicId)) {
        return "missing-profile";
      }
      const clinicObjectId = toObjectId(clinicId);
      const result = await OperatorProfile.updateOne(
        {
          userId: toObjectId(userId),
          clinicIds: { $ne: clinicObjectId },
          $expr: {
            $lt: [
              { $size: { $ifNull: ["$clinicIds", []] } },
              OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT,
            ],
          },
        },
        { $addToSet: { clinicIds: clinicObjectId } },
      ).exec();
      if (result.modifiedCount === 1) {
        return "added";
      }
      const profile = await OperatorProfile.findOne({
        userId: toObjectId(userId),
      })
        .select({ clinicIds: 1 })
        .lean()
        .exec();
      if (!profile) {
        return "missing-profile";
      }
      const clinicIds = profile.clinicIds ?? [];
      if (clinicIds.some((id) => id.equals(clinicObjectId))) {
        return "duplicate";
      }
      // The atomic guard only rejects when the association already exists or
      // the maximum has been reached (including a concurrent add filling it).
      return "limit-reached";
    },

    async removeClinicAssociation(userId, clinicId) {
      if (!isObjectIdHex(userId) || !isObjectIdHex(clinicId)) {
        return "missing-profile";
      }
      const clinicObjectId = toObjectId(clinicId);
      const result = await OperatorProfile.updateOne(
        {
          userId: toObjectId(userId),
          clinicIds: clinicObjectId,
        },
        { $pull: { clinicIds: clinicObjectId } },
      ).exec();
      if (result.modifiedCount === 1) {
        return "removed";
      }
      const exists = await OperatorProfile.exists({
        userId: toObjectId(userId),
      });
      return exists ? "missing-association" : "missing-profile";
    },

    async listOperators(query: ListOperatorsQuery) {
      const profileMatch: Record<string, unknown> = {};
      if (query.verificationStatus !== undefined) {
        profileMatch.verificationStatus = query.verificationStatus;
      }
      const accountMatch: Record<string, unknown> = { "account.role": "operator" };
      if (query.accountStatus !== undefined) {
        accountMatch["account.status"] = query.accountStatus;
      }

      const [facet] = await OperatorProfile.aggregate<OperatorListAggregationRow>([
        { $match: profileMatch },
        {
          $lookup: {
            from: COLLECTION_NAMES.users,
            localField: "userId",
            foreignField: "_id",
            as: "account",
          },
        },
        { $unwind: "$account" },
        { $match: accountMatch },
        { $sort: { createdAt: -1, _id: -1 } },
        {
          $facet: {
            items: [
              { $skip: query.skip },
              { $limit: query.limit },
              {
                $lookup: {
                  from: COLLECTION_NAMES.clinics,
                  localField: "clinicIds",
                  foreignField: "_id",
                  as: "existingClinics",
                },
              },
              {
                $project: {
                  _id: 0,
                  userId: 1,
                  verificationStatus: 1,
                  // OperatorProfile timestamps, not User account timestamps.
                  createdAt: 1,
                  updatedAt: 1,
                  clinicCount: {
                    $size: { $ifNull: ["$existingClinics", []] },
                  },
                  "account.name": 1,
                  "account.email": 1,
                  "account.status": 1,
                },
              },
            ],
            total: [{ $count: "count" }],
          },
        },
      ]).exec();

      const items: OperatorListRecord[] = (facet?.items ?? []).map((row) => ({
        userId: row.userId.toString(),
        name: row.account.name,
        email: row.account.email,
        verificationStatus: row.verificationStatus,
        accountStatus: row.account.status,
        clinicCount: row.clinicCount,
        // OperatorProfile timestamps, not User account timestamps.
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));

      const result: PaginatedOperatorRecords = {
        items,
        totalItems: facet?.total[0]?.count ?? 0,
      };
      return result;
    },

    async recordVerificationDecision(command: VerificationDecisionCommand) {
      if (!isObjectIdHex(command.userId)) {
        return null;
      }

      return withTransaction(async (session) => {
        const set: Record<string, unknown> = {
          verificationStatus: command.nextStatus,
        };
        if (command.nextStatus === "verified") {
          if (
            command.verifiedAt === undefined ||
            command.verifiedBy === undefined
          ) {
            throw new Error(
              "A verified decision requires verifiedAt and verifiedBy.",
            );
          }
          set.verifiedAt = command.verifiedAt;
          set.verifiedBy = toObjectId(command.verifiedBy);
        }
        const unset: Record<string, 1> = {};
        if (command.nextStatus === "rejected") {
          unset.verifiedAt = 1;
          unset.verifiedBy = 1;
        }
        if (command.verificationDocumentIds !== undefined) {
          set.verificationDocumentIds = command.verificationDocumentIds.map(
            toObjectId,
          );
        }

        const document = await OperatorProfile.findOneAndUpdate(
          {
            userId: toObjectId(command.userId),
            verificationStatus: command.expectedStatus,
          },
          {
            $set: set,
            ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
          },
          { returnDocument: "after", runValidators: true, session },
        ).exec();

        if (!document) {
          return null;
        }

        await AuditLog.create([toAuditDocument(command.audit)], { session });
        return toOperatorProfileRecord(document);
      });
    },

    async recordAccountStatusChange(command: AccountStatusChangeCommand) {
      if (!isObjectIdHex(command.userId)) {
        return null;
      }

      return withTransaction(async (session) => {
        const document = await User.findOneAndUpdate(
          {
            _id: toObjectId(command.userId),
            role: "operator",
            status: command.expectedStatus,
          },
          { $set: { status: command.nextStatus } },
          { returnDocument: "after", runValidators: true, session },
        ).exec();

        if (!document) {
          return null;
        }

        if (command.revokeSessionsAt !== undefined) {
          await RefreshSession.updateMany(
            {
              userId: toObjectId(command.userId),
              revokedAt: { $exists: false },
            },
            { $set: { revokedAt: command.revokeSessionsAt } },
          )
            .session(session)
            .exec();
        }

        await AuditLog.create([toAuditDocument(command.audit)], { session });
        return toOperatorAccountRecord(document);
      });
    },

    async listAuditEntries(entityIds) {
      const objectIds = entityIds.filter(isObjectIdHex).map(toObjectId);
      if (objectIds.length === 0) {
        return [];
      }
      const documents = await AuditLog.find({
        entityId: { $in: objectIds },
      })
        .sort({ createdAt: -1, _id: -1 })
        .limit(50)
        .exec();
      return documents.map(toAuditLogRecord);
    },
  };
}
