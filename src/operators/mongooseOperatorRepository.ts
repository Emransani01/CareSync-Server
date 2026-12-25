import { Types } from "mongoose";

import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { Clinic } from "../models/Clinic.model.js";
import { Department } from "../models/Department.model.js";
import {
  OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT,
  OPERATOR_PROFILE_PROVENANCE_MAX_COUNT,
  OperatorProfile,
} from "../models/OperatorProfile.model.js";
import { RefreshSession } from "../models/RefreshSession.model.js";
import { COLLECTION_NAMES } from "../models/shared/collectionNames.js";
import type {
  BmdcConfirmationStatus,
  DoctorDirectoryReviewStatus,
} from "../models/shared/enums.js";
import { User } from "../models/User.model.js";
import { VerificationDocument } from "../models/VerificationDocument.model.js";
import {
  BMDC_AUTHORITATIVE_DOCUMENT_TYPES,
  isAuthoritativeBmdcEvidenceSource,
  isAuthoritativeBmdcEvidenceType,
} from "./bmdcRegistration.js";
import { verificationEvidenceConflict } from "./operatorErrors.js";
import type {
  AccountStatusChangeCommand,
  AuditLogInput,
  AuditLogRecord,
  BmdcDecisionCommand,
  BmdcRegistrationSubmitCommand,
  BmdcRegistrationSubmitResult,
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
  VerificationResubmissionCommand,
} from "./operatorRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function bmdcStatusMatch(status: BmdcConfirmationStatus): Record<string, unknown> {
  return status === "not_submitted"
    ? {
        $or: [
          { bmdcConfirmationStatus: { $exists: false } },
          { bmdcConfirmationStatus: "not_submitted" },
        ],
      }
    : { bmdcConfirmationStatus: status };
}

function directoryReviewStatusMatch(
  status: DoctorDirectoryReviewStatus,
): Record<string, unknown> {
  if (status !== "not_required") {
    return { directoryReviewStatus: status };
  }
  // Legacy profiles may predate the Phase 5 directory fields. The read mapper
  // presents an absent status as "not_required", so the guarded write must
  // match both the explicit fallback and a genuinely missing/null legacy field.
  return {
    $or: [
      { directoryReviewStatus: "not_required" },
      { directoryReviewStatus: { $exists: false } },
      { directoryReviewStatus: null },
    ],
  };
}

function toOperatorProfileRecord(
  document: InstanceType<typeof OperatorProfile>,
): OperatorProfileRecord {
  return {
    id: document._id.toString(),
    userId: document.userId.toString(),
    licenseNumber: document.licenseNumber,
    ...(document.bio !== undefined ? { bio: document.bio } : {}),
    ...(document.professionalTitle !== undefined
      ? { professionalTitle: document.professionalTitle }
      : {}),
    qualifications: [...(document.qualifications ?? [])],
    ...(document.experienceYears !== undefined
      ? { experienceYears: document.experienceYears }
      : {}),
    departmentId: document.departmentId.toString(),
    specialtyDepartmentIds: (document.specialtyDepartmentIds ?? []).map((id) =>
      id.toString(),
    ),
    directoryRecordType: document.directoryRecordType ?? "demo",
    directoryReviewStatus:
      document.directoryReviewStatus ?? "not_required",
    ...(document.directoryReviewedAt !== undefined
      ? { directoryReviewedAt: document.directoryReviewedAt }
      : {}),
    ...(document.directoryApprovalExpiresAt !== undefined
      ? { directoryApprovalExpiresAt: document.directoryApprovalExpiresAt }
      : {}),
    ...(document.directoryReviewedBy !== undefined
      ? { directoryReviewedBy: document.directoryReviewedBy.toString() }
      : {}),
    ...(document.directoryReviewReason !== undefined
      ? { directoryReviewReason: document.directoryReviewReason }
      : {}),
    directoryReviewHistory: (document.directoryReviewHistory ?? []).map(
      (entry) => ({
        decision: entry.decision,
        decidedAt: entry.decidedAt,
        decidedBy: entry.decidedBy.toString(),
        reason: entry.reason,
      }),
    ),
    profileProvenance: (document.profileProvenance ?? []).map((source) => ({
      id: source._id?.toString() ?? "",
      field: source.field,
      claimKey: source.claimKey,
      sourceType: source.sourceType,
      sourceUrl: source.sourceUrl,
      checkedAt: source.checkedAt,
      pageLocator: source.pageLocator,
      reviewStatus: source.reviewStatus,
      ...(source.reviewedAt !== undefined ? { reviewedAt: source.reviewedAt } : {}),
      ...(source.reviewedBy !== undefined
        ? { reviewedBy: source.reviewedBy.toString() }
        : {}),
      ...(source.reviewReason !== undefined
        ? { reviewReason: source.reviewReason }
        : {}),
      reviewHistory: (source.reviewHistory ?? []).map((entry) => ({
        decision: entry.decision,
        decidedAt: entry.decidedAt,
        decidedBy: entry.decidedBy.toString(),
        ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
      })),
    })),
    clinicIds: (document.clinicIds ?? []).map((id) => id.toString()),
    verificationStatus: document.verificationStatus,
    ...(document.verificationSubmittedAt !== undefined
      ? { verificationSubmittedAt: document.verificationSubmittedAt }
      : {}),
    ...(document.verificationRejectionReason !== undefined
      ? { verificationRejectionReason: document.verificationRejectionReason }
      : {}),
    verificationEvidenceHistory: (
      document.verificationEvidenceHistory ?? []
    ).map((entry) => ({
      decision: entry.decision,
      documentIds: (entry.documentIds ?? []).map((id) => id.toString()),
      decidedAt: entry.decidedAt,
      ...(entry.decidedBy !== undefined
        ? { decidedBy: entry.decidedBy.toString() }
        : {}),
    })),
    ...(document.verifiedAt !== undefined
      ? { verifiedAt: document.verifiedAt }
      : {}),
    ...(document.verifiedBy !== undefined
      ? { verifiedBy: document.verifiedBy.toString() }
      : {}),
    ...(document.bmdcRegistrationNumber !== undefined
      ? { bmdcRegistrationNumber: document.bmdcRegistrationNumber }
      : {}),
    ...(document.bmdcRegistrationNumberOriginal !== undefined
      ? { bmdcRegistrationNumberOriginal: document.bmdcRegistrationNumberOriginal }
      : {}),
    bmdcConfirmationStatus:
      document.bmdcConfirmationStatus ?? "not_submitted",
    ...(document.bmdcEvidenceSource !== undefined
      ? { bmdcEvidenceSource: document.bmdcEvidenceSource }
      : {}),
    ...(document.bmdcEvidenceType !== undefined
      ? { bmdcEvidenceType: document.bmdcEvidenceType }
      : {}),
    bmdcEvidenceDocumentIds: (
      document.bmdcEvidenceDocumentIds ?? []
    ).map((id) => id.toString()),
    ...(document.bmdcConfirmedAt !== undefined
      ? { bmdcConfirmedAt: document.bmdcConfirmedAt }
      : {}),
    ...(document.bmdcConfirmedBy !== undefined
      ? { bmdcConfirmedBy: document.bmdcConfirmedBy.toString() }
      : {}),
    ...(document.bmdcRejectionReason !== undefined
      ? { bmdcRejectionReason: document.bmdcRejectionReason }
      : {}),
    bmdcReviewHistory: (document.bmdcReviewHistory ?? []).map((entry) => ({
      decision: entry.decision,
      evidenceSource: entry.evidenceSource,
      evidenceType: entry.evidenceType,
      documentIds: (entry.documentIds ?? []).map((id) => id.toString()),
      decidedAt: entry.decidedAt,
      decidedBy: entry.decidedBy.toString(),
      ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
    })),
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
    bmdcConfirmationStatus?: BmdcConfirmationStatus;
    directoryRecordType?: "demo" | "real";
    directoryReviewStatus?: "not_required" | "pending" | "approved" | "rejected";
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
      })
        .select(
          "+profileProvenance +directoryReviewHistory +directoryReviewedBy +directoryReviewReason",
        )
        .exec();
      return document ? toOperatorProfileRecord(document) : null;
    },

    async findProfileByBmdcRegistrationNumber(normalizedNumber) {
      const document = await OperatorProfile.findOne({
        bmdcRegistrationNumber: normalizedNumber,
      }).exec();
      return document ? toOperatorProfileRecord(document) : null;
    },

    async findDepartmentById(departmentId) {
      if (!isObjectIdHex(departmentId)) {
        return null;
      }
      const document = await Department.findById(departmentId)
        .select({ name: 1, slug: 1, icon: 1, isActive: 1 })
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
        isActive: document.isActive,
      };
      return record;
    },

    async findDepartmentsByIds(departmentIds) {
      const objectIds = departmentIds
        .filter(isObjectIdHex)
        .map(toObjectId);
      if (objectIds.length === 0) {
        return [];
      }
      const documents = await Department.find({ _id: { $in: objectIds } })
        .select({ name: 1, slug: 1, icon: 1, isActive: 1 })
        .lean()
        .exec();
      return documents.map((document): OperatorDepartmentRecord => ({
        id: document._id.toString(),
        name: document.name,
        slug: document.slug,
        ...(document.icon !== undefined ? { icon: document.icon } : {}),
        isActive: document.isActive,
      }));
    },

    async findPotentialDuplicateProfiles(userId, name, clinicIds) {
      if (!isObjectIdHex(userId)) {
        return [];
      }
      const matchingAccounts = await User.find({
        _id: { $ne: toObjectId(userId) },
        role: "operator",
        name: new RegExp(`^${escapeRegExp(name.trim())}$`, "i"),
      })
        .select({ name: 1 })
        .lean()
        .exec();
      if (matchingAccounts.length === 0) {
        return [];
      }
      const profileFilter: Record<string, unknown> = {
        userId: { $in: matchingAccounts.map((account) => account._id) },
      };
      const clinicObjectIds = clinicIds.filter(isObjectIdHex).map(toObjectId);
      if (clinicObjectIds.length > 0) {
        profileFilter.clinicIds = { $in: clinicObjectIds };
      } else if (clinicIds.length > 0) {
        return [];
      }
      const profiles = await OperatorProfile.find(profileFilter)
        .select({ userId: 1 })
        .lean()
        .exec();
      const matchingIds = new Set(profiles.map((profile) => profile.userId.toString()));
      return matchingAccounts
        .filter((account) => matchingIds.has(account._id.toString()))
        .map((account) => ({
          userId: account._id.toString(),
          name: account.name,
        }));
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
          upazila: 1,
          division: 1,
          district: 1,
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
          ...(document.upazila !== undefined ? { upazila: document.upazila } : {}),
          ...(document.division !== undefined ? { division: document.division } : {}),
          ...(document.district !== undefined ? { district: document.district } : {}),
          address: document.address,
          verificationStatus: document.verificationStatus,
        }),
      );
    },

    async invalidateDirectoryReviewForNameChange(userId) {
      if (!isObjectIdHex(userId)) {
        return;
      }
      await OperatorProfile.updateOne(
        { userId: toObjectId(userId), directoryRecordType: "real" },
        {
          $set: { directoryReviewStatus: "pending" },
          $unset: {
            directoryReviewedAt: 1,
            directoryReviewedBy: 1,
            directoryApprovalExpiresAt: 1,
            directoryReviewReason: 1,
          },
        },
      ).exec();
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
      if (update.set.professionalTitle !== undefined) {
        set.professionalTitle = update.set.professionalTitle;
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
      if (update.set.specialtyDepartmentIds !== undefined) {
        set.specialtyDepartmentIds = update.set.specialtyDepartmentIds.map(
          toObjectId,
        );
      }
      for (const field of update.unset) {
        unset[field] = 1;
      }

      return withTransaction(async (session) => {
        const invalidatesDirectoryReview =
          Object.keys(set).length > 0 ||
          Object.keys(unset).length > 0 ||
          update.account?.set.name !== undefined;
        const existing = invalidatesDirectoryReview
          ? await OperatorProfile.findOne({ userId: toObjectId(userId) })
              .select({ directoryRecordType: 1 })
              .session(session)
              .lean()
              .exec()
          : null;
        const clearApprovedDirectoryReview =
          existing?.directoryRecordType === "real" && invalidatesDirectoryReview;
        if (clearApprovedDirectoryReview) {
          set.directoryReviewStatus = "pending";
          unset.directoryReviewedAt = 1;
          unset.directoryReviewedBy = 1;
          unset.directoryApprovalExpiresAt = 1;
          unset.directoryReviewReason = 1;
        }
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
            )
              .select(
                "+profileProvenance +directoryReviewHistory +directoryReviewedBy +directoryReviewReason",
              )
              .exec()
          : await OperatorProfile.findOne({
              userId: toObjectId(userId),
            })
              .select(
                "+profileProvenance +directoryReviewHistory +directoryReviewedBy +directoryReviewReason",
              )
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

    async addProfileProvenance(command) {
      if (!isObjectIdHex(command.userId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const existing = await OperatorProfile.findOne({
          userId: toObjectId(command.userId),
        })
          .select({ directoryRecordType: 1 })
          .session(session)
          .lean()
          .exec();
        if (!existing) {
          return null;
        }
        const set: Record<string, unknown> = {};
        const unset: Record<string, 1> = {};
        if (existing.directoryRecordType === "real") {
          set.directoryReviewStatus = "pending";
          unset.directoryReviewedAt = 1;
          unset.directoryReviewedBy = 1;
          unset.directoryApprovalExpiresAt = 1;
          unset.directoryReviewReason = 1;
        }
        const document = await OperatorProfile.findOneAndUpdate(
          {
            userId: toObjectId(command.userId),
            $expr: {
              $lt: [
                { $size: { $ifNull: ["$profileProvenance", []] } },
                OPERATOR_PROFILE_PROVENANCE_MAX_COUNT,
              ],
            },
          },
          {
            $push: { profileProvenance: command.source },
            ...(Object.keys(set).length > 0 ? { $set: set } : {}),
            ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
          },
          { returnDocument: "after", runValidators: true, session },
        )
          .select(
            "+profileProvenance +directoryReviewHistory +directoryReviewedBy +directoryReviewReason",
          )
          .exec();
        if (document) {
          return toOperatorProfileRecord(document);
        }
        const current = await OperatorProfile.findOne({
          userId: toObjectId(command.userId),
        })
          .select("+profileProvenance")
          .session(session)
          .lean()
          .exec();
        return current
          ? current.profileProvenance.length >= OPERATOR_PROFILE_PROVENANCE_MAX_COUNT
            ? "limit-reached"
            : null
          : null;
      });
    },

    async recordProfileProvenanceDecision(command) {
      if (
        !isObjectIdHex(command.userId) ||
        !isObjectIdHex(command.sourceId) ||
        !isObjectIdHex(command.decidedBy)
      ) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await OperatorProfile.findOneAndUpdate(
          {
            userId: toObjectId(command.userId),
            profileProvenance: {
              $elemMatch: {
                _id: toObjectId(command.sourceId),
                reviewStatus: command.expectedStatus,
              },
            },
          },
          {
            $set: {
              "profileProvenance.$.reviewStatus": command.decision,
              "profileProvenance.$.reviewedAt": command.decidedAt,
              "profileProvenance.$.reviewedBy": toObjectId(command.decidedBy),
              ...(command.reason !== undefined
                ? { "profileProvenance.$.reviewReason": command.reason }
                : {}),
              ...(command.invalidateDirectoryReview
                ? { directoryReviewStatus: "pending" }
                : {}),
            },
            ...((command.reason === undefined || command.invalidateDirectoryReview)
              ? {
                  $unset: {
                    ...(command.reason === undefined
                      ? { "profileProvenance.$.reviewReason": 1 }
                      : {}),
                    ...(command.invalidateDirectoryReview
                      ? {
                          directoryReviewedAt: 1,
                          directoryReviewedBy: 1,
                          directoryApprovalExpiresAt: 1,
                          directoryReviewReason: 1,
                        }
                      : {}),
                  },
                }
              : {}),
            $push: {
              "profileProvenance.$.reviewHistory": {
                decision: command.decision,
                decidedAt: command.decidedAt,
                decidedBy: toObjectId(command.decidedBy),
                ...(command.reason !== undefined
                  ? { reason: command.reason }
                  : {}),
              },
            },
          },
          { returnDocument: "after", runValidators: true, session },
        )
          .select(
            "+profileProvenance +directoryReviewHistory +directoryReviewedBy +directoryReviewReason",
          )
          .exec();
        if (!document) {
          return null;
        }
        await AuditLog.create([toAuditDocument(command.audit)], { session });
        return toOperatorProfileRecord(document);
      });
    },

    async recordDirectoryReviewDecision(command) {
      if (
        !isObjectIdHex(command.userId) ||
        !isObjectIdHex(command.decidedBy)
      ) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await OperatorProfile.findOneAndUpdate(
          {
            userId: toObjectId(command.userId),
            ...directoryReviewStatusMatch(command.expectedStatus),
          },
          {
            $set: {
              directoryRecordType: "real",
              directoryReviewStatus: command.decision,
              directoryReviewedAt: command.decidedAt,
              directoryReviewedBy: toObjectId(command.decidedBy),
              directoryReviewReason: command.reason,
              ...(command.approvalExpiresAt !== undefined
                ? { directoryApprovalExpiresAt: command.approvalExpiresAt }
                : {}),
            },
            ...(command.approvalExpiresAt === undefined
              ? { $unset: { directoryApprovalExpiresAt: 1 } }
              : {}),
            $push: {
              directoryReviewHistory: {
                decision: command.decision,
                decidedAt: command.decidedAt,
                decidedBy: toObjectId(command.decidedBy),
                reason: command.reason,
              },
            },
          },
          { returnDocument: "after", runValidators: true, session },
        )
          .select(
            "+profileProvenance +directoryReviewHistory +directoryReviewedBy +directoryReviewReason",
          )
          .exec();
        if (!document) {
          return null;
        }
        await AuditLog.create([toAuditDocument(command.audit)], { session });
        return toOperatorProfileRecord(document);
      });
    },

    async addClinicAssociation(userId, clinicId) {
      if (!isObjectIdHex(userId) || !isObjectIdHex(clinicId)) {
        return "missing-profile";
      }
      const clinicObjectId = toObjectId(clinicId);
      const associationGuard = {
        userId: toObjectId(userId),
        clinicIds: { $ne: clinicObjectId },
        $expr: {
          $lt: [
            { $size: { $ifNull: ["$clinicIds", []] } },
            OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT,
          ],
        },
      };
      const realResult = await OperatorProfile.updateOne(
        { ...associationGuard, directoryRecordType: "real" },
        {
          $addToSet: { clinicIds: clinicObjectId },
          $set: { directoryReviewStatus: "pending" },
          $unset: {
            directoryReviewedAt: 1,
            directoryReviewedBy: 1,
            directoryApprovalExpiresAt: 1,
            directoryReviewReason: 1,
          },
        },
      ).exec();
      if (realResult.modifiedCount === 1) {
        return "added";
      }
      const demoResult = await OperatorProfile.updateOne(
        {
          ...associationGuard,
          $or: [
            { directoryRecordType: { $exists: false } },
            { directoryRecordType: "demo" },
          ],
        },
        { $addToSet: { clinicIds: clinicObjectId } },
      ).exec();
      if (demoResult.modifiedCount === 1) {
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
      const realResult = await OperatorProfile.updateOne(
        {
          userId: toObjectId(userId),
          clinicIds: clinicObjectId,
          directoryRecordType: "real",
        },
        {
          $pull: { clinicIds: clinicObjectId },
          $set: { directoryReviewStatus: "pending" },
          $unset: {
            directoryReviewedAt: 1,
            directoryReviewedBy: 1,
            directoryApprovalExpiresAt: 1,
            directoryReviewReason: 1,
          },
        },
      ).exec();
      if (realResult.modifiedCount === 1) {
        return "removed";
      }
      const demoResult = await OperatorProfile.updateOne(
        {
          userId: toObjectId(userId),
          clinicIds: clinicObjectId,
          $or: [
            { directoryRecordType: { $exists: false } },
            { directoryRecordType: "demo" },
          ],
        },
        { $pull: { clinicIds: clinicObjectId } },
      ).exec();
      if (demoResult.modifiedCount === 1) {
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
      if (query.bmdcConfirmationStatus !== undefined) {
        Object.assign(profileMatch, bmdcStatusMatch(query.bmdcConfirmationStatus));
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
                  bmdcConfirmationStatus: 1,
                  directoryRecordType: 1,
                  directoryReviewStatus: 1,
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
        bmdcConfirmationStatus:
          row.bmdcConfirmationStatus ?? "not_submitted",
        directoryRecordType: row.directoryRecordType ?? "demo",
        directoryReviewStatus: row.directoryReviewStatus ?? "not_required",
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
        if (command.nextStatus === "verified") {
          unset.verificationRejectionReason = 1;
        }
        if (command.nextStatus === "rejected") {
          if (command.rejectionReason !== undefined) {
            set.verificationRejectionReason = command.rejectionReason;
          } else {
            unset.verificationRejectionReason = 1;
          }
          unset.verifiedAt = 1;
          unset.verifiedBy = 1;
        }
        if (command.verificationDocumentIds !== undefined) {
          set.verificationDocumentIds = command.verificationDocumentIds.map(
            toObjectId,
          );
        }

        // Re-validate the selected evidence inside this transaction and touch
        // the documents so a concurrent soft delete produces a write conflict
        // instead of invalidating committed evidence.
        if (
          command.verificationDocumentIds !== undefined &&
          command.verificationDocumentIds.length > 0
        ) {
          const documentObjectIds = command.verificationDocumentIds.map(
            toObjectId,
          );
          const operatorObjectId = toObjectId(command.userId);
          // A MongoDB session must not run commands concurrently, so these
          // counts are sequential.
          const activeCount = await VerificationDocument.countDocuments({
            _id: { $in: documentObjectIds },
            operatorId: operatorObjectId,
            deletedAt: { $exists: false },
          })
            .session(session)
            .exec();
          const medicalLicenseCount =
            await VerificationDocument.countDocuments({
              _id: { $in: documentObjectIds },
              operatorId: operatorObjectId,
              deletedAt: { $exists: false },
              documentType: "medical_license",
            })
              .session(session)
              .exec();
          if (
            activeCount !== documentObjectIds.length ||
            medicalLicenseCount === 0
          ) {
            throw verificationEvidenceConflict();
          }
          await VerificationDocument.updateMany(
            {
              _id: { $in: documentObjectIds },
              operatorId: operatorObjectId,
            },
            {
              $set: {
                lastReviewedAt: command.decidedAt,
                lastReviewedBy: toObjectId(command.decidedBy),
              },
            },
            { session },
          ).exec();
        }

        const document = await OperatorProfile.findOneAndUpdate(
          {
            userId: toObjectId(command.userId),
            verificationStatus: command.expectedStatus,
          },
          {
            $set: set,
            ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
            $push: {
              verificationEvidenceHistory: {
                decision: command.nextStatus,
                documentIds: (
                  command.verificationDocumentIds ?? []
                ).map(toObjectId),
                decidedAt: command.decidedAt,
                decidedBy: toObjectId(command.decidedBy),
              },
            },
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

    async resubmitVerification(command: VerificationResubmissionCommand) {
      if (!isObjectIdHex(command.userId)) {
        return null;
      }

      return withTransaction(async (session) => {
        const document = await OperatorProfile.findOneAndUpdate(
          {
            userId: toObjectId(command.userId),
            verificationStatus: "rejected",
          },
          {
            $set: {
              verificationStatus: "pending",
              verificationSubmittedAt: command.submittedAt,
            },
            $unset: {
              verificationRejectionReason: 1,
              verifiedAt: 1,
              verifiedBy: 1,
            },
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

    async submitBmdcRegistration(
      command: BmdcRegistrationSubmitCommand,
    ): Promise<BmdcRegistrationSubmitResult> {
      if (!isObjectIdHex(command.userId)) {
        return "missing-profile";
      }

      try {
        return await withTransaction(async (session) => {
          // Any prior BM&DC evidence decision is cleared because the number
          // changed; review history remains append-only.
          const document = await OperatorProfile.findOneAndUpdate(
            { userId: toObjectId(command.userId) },
            {
              $set: {
                bmdcRegistrationNumber: command.normalizedNumber,
                bmdcRegistrationNumberOriginal: command.originalNumber,
                bmdcConfirmationStatus: "pending",
              },
              $unset: {
                bmdcEvidenceSource: 1,
                bmdcEvidenceType: 1,
                bmdcEvidenceDocumentIds: 1,
                bmdcConfirmedAt: 1,
                bmdcConfirmedBy: 1,
                bmdcRejectionReason: 1,
              },
            },
            { returnDocument: "after", runValidators: true, session },
          ).exec();

          if (!document) {
            return "missing-profile";
          }

          await AuditLog.create([toAuditDocument(command.audit)], { session });
          return "updated";
        });
      } catch (error) {
        // The partial unique index on bmdcRegistrationNumber is the final
        // guard against concurrent duplicate active claims.
        if (isDuplicateKeyError(error)) {
          return "duplicate";
        }
        throw error;
      }
    },

    async recordBmdcDecision(command: BmdcDecisionCommand) {
      if (!isObjectIdHex(command.userId)) {
        return null;
      }

      return withTransaction(async (session) => {
        const documentObjectIds = command.documentIds.map(toObjectId);
        const operatorObjectId = toObjectId(command.userId);

        // Sequential commands: a MongoDB session must not run operations
        // concurrently. Re-check the private evidence inside the transaction
        // and touch it so a concurrent soft delete causes a write conflict.
        const activeCount = await VerificationDocument.countDocuments({
          _id: { $in: documentObjectIds },
          operatorId: operatorObjectId,
          deletedAt: { $exists: false },
        })
          .session(session)
          .exec();
        if (activeCount !== documentObjectIds.length) {
          throw verificationEvidenceConflict();
        }
        if (
          command.nextStatus === "officially_confirmed" &&
          (!isAuthoritativeBmdcEvidenceSource(command.evidenceSource) ||
            !isAuthoritativeBmdcEvidenceType(command.evidenceType))
        ) {
          throw verificationEvidenceConflict();
        }
        if (command.nextStatus === "officially_confirmed") {
          const authoritativeCount =
            await VerificationDocument.countDocuments({
              _id: { $in: documentObjectIds },
              operatorId: operatorObjectId,
              deletedAt: { $exists: false },
              documentType: { $in: [...BMDC_AUTHORITATIVE_DOCUMENT_TYPES] },
            })
              .session(session)
              .exec();
          if (authoritativeCount === 0) {
            throw verificationEvidenceConflict();
          }
        }

        const set: Record<string, unknown> = {
          bmdcConfirmationStatus: command.nextStatus,
          bmdcEvidenceSource: command.evidenceSource,
          bmdcEvidenceType: command.evidenceType,
          bmdcEvidenceDocumentIds: documentObjectIds,
        };
        const unset: Record<string, 1> = {};
        if (command.nextStatus === "officially_confirmed") {
          if (
            command.confirmedAt === undefined ||
            !isObjectIdHex(command.decidedBy)
          ) {
            throw new Error(
              "Official BM&DC confirmation requires confirmedAt and decidedBy.",
            );
          }
          set.bmdcConfirmedAt = command.confirmedAt;
          set.bmdcConfirmedBy = toObjectId(command.decidedBy);
          unset.bmdcRejectionReason = 1;
        } else {
          unset.bmdcConfirmedAt = 1;
          unset.bmdcConfirmedBy = 1;
        }
        if (command.nextStatus === "rejected") {
          if (command.reason !== undefined) {
            set.bmdcRejectionReason = command.reason;
          } else {
            unset.bmdcRejectionReason = 1;
          }
        } else {
          unset.bmdcRejectionReason = 1;
        }

        const document = await OperatorProfile.findOneAndUpdate(
          {
            userId: operatorObjectId,
            ...bmdcStatusMatch(command.expectedStatus),
          },
          {
            $set: set,
            ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
            $push: {
              bmdcReviewHistory: {
                decision: command.decision,
                evidenceSource: command.evidenceSource,
                evidenceType: command.evidenceType,
                documentIds: documentObjectIds,
                decidedAt: command.decidedAt,
                decidedBy: toObjectId(command.decidedBy),
                ...(command.reason !== undefined
                  ? { reason: command.reason }
                  : {}),
              },
            },
          },
          { returnDocument: "after", runValidators: true, session },
        ).exec();

        if (!document) {
          return null;
        }

        await VerificationDocument.updateMany(
          {
            _id: { $in: documentObjectIds },
            operatorId: operatorObjectId,
          },
          {
            $set: {
              lastReviewedAt: command.decidedAt,
              lastReviewedBy: toObjectId(command.decidedBy),
            },
          },
          { session },
        ).exec();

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
