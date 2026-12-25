import { Types, type PipelineStage } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { Appointment } from "../models/Appointment.model.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { Review, type ReviewDocument } from "../models/Review.model.js";
import { COLLECTION_NAMES } from "../models/shared/collectionNames.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";
import type {
  CreateReviewCommand,
  CreateReviewResult,
  ListReviewsQuery,
  ModerateReviewCommand,
  ModerateReviewResult,
  PaginatedReviewRecords,
  PaginatedTopRatedOperators,
  PublicReviewListQuery,
  RatingSummaryRecord,
  ReviewRecord,
  ReviewRepository,
  SoftDeleteReviewCommand,
  SoftDeleteReviewResult,
  TopRatedOperatorQuery,
} from "./reviewRepository.js";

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

function toReviewRecord(document: ReviewDocument): ReviewRecord {
  return {
    id: document._id.toString(),
    appointmentId: document.appointmentId.toString(),
    patientId: document.patientId.toString(),
    operatorId: document.operatorId.toString(),
    clinicId: document.clinicId.toString(),
    rating: document.rating,
    ...(document.comment !== undefined ? { comment: document.comment } : {}),
    status: document.status,
    ...(document.moderatedBy !== undefined
      ? { moderatedBy: document.moderatedBy.toString() }
      : {}),
    ...(document.moderatedAt !== undefined
      ? { moderatedAt: document.moderatedAt }
      : {}),
    ...(document.moderationReason !== undefined
      ? { moderationReason: document.moderationReason }
      : {}),
    ...(document.deletedAt !== undefined
      ? { deletedAt: document.deletedAt }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

interface LeanReviewRow {
  _id: Types.ObjectId;
  appointmentId: Types.ObjectId;
  patientId: Types.ObjectId;
  operatorId: Types.ObjectId;
  clinicId: Types.ObjectId;
  rating: number;
  comment?: string;
  status: ReviewRecord["status"];
  moderatedBy?: Types.ObjectId;
  moderatedAt?: Date;
  moderationReason?: string;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

function leanToReviewRecord(row: LeanReviewRow): ReviewRecord {
  return {
    id: row._id.toString(),
    appointmentId: row.appointmentId.toString(),
    patientId: row.patientId.toString(),
    operatorId: row.operatorId.toString(),
    clinicId: row.clinicId.toString(),
    rating: row.rating,
    ...(row.comment !== undefined ? { comment: row.comment } : {}),
    status: row.status,
    ...(row.moderatedBy !== undefined
      ? { moderatedBy: row.moderatedBy.toString() }
      : {}),
    ...(row.moderatedAt !== undefined ? { moderatedAt: row.moderatedAt } : {}),
    ...(row.moderationReason !== undefined
      ? { moderationReason: row.moderationReason }
      : {}),
    ...(row.deletedAt !== undefined ? { deletedAt: row.deletedAt } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function completedAppointmentMatch(
  localField: "operatorId" | "clinicId",
  targetId: string,
): PipelineStage[] {
  return [
    {
      $match: {
        status: "approved",
        [localField]: toObjectId(targetId),
      },
    },
    {
      $lookup: {
        from: COLLECTION_NAMES.appointments,
        localField: "appointmentId",
        foreignField: "_id",
        as: "appointment",
      },
    },
    { $match: { "appointment.status": "completed" } },
  ];
}

async function summarize(
  matchPipeline: PipelineStage[],
): Promise<RatingSummaryRecord> {
  const rows = await Review.aggregate<{
    averageRating: number;
    reviewCount: number;
  }>([
    ...matchPipeline,
    {
      $group: {
        _id: null,
        averageRating: { $avg: "$rating" },
        reviewCount: { $sum: 1 },
      },
    },
  ]).exec();
  const row = rows[0];
  if (!row) {
    return { averageRating: null, reviewCount: 0 };
  }
  return {
    averageRating: row.averageRating,
    reviewCount: row.reviewCount,
  };
}

export interface MongooseReviewRepositoryOptions {
  /** Clock used for public directory approval-expiry visibility. */
  now?: () => Date;
}

export function createMongooseReviewRepository(
  options: MongooseReviewRepositoryOptions = {},
): ReviewRepository {
  const now = options.now ?? (() => new Date());
  return {
    async findReviewById(reviewId) {
      if (!isObjectIdHex(reviewId)) {
        return null;
      }
      const review = await Review.findById(reviewId).exec();
      return review ? toReviewRecord(review) : null;
    },

    async findReviewByAppointmentId(appointmentId) {
      if (!isObjectIdHex(appointmentId)) {
        return null;
      }
      const review = await Review.findOne({ appointmentId }).exec();
      return review ? toReviewRecord(review) : null;
    },

    async createReview(
      command: CreateReviewCommand,
    ): Promise<CreateReviewResult> {
      try {
        return await withTransaction(async (session) => {
          const appointment = await Appointment.findById(command.appointmentId)
            .session(session)
            .exec();
          if (
            !appointment ||
            appointment.status !== "completed" ||
            appointment.patientId.toString() !== command.patientId ||
            appointment.operatorId.toString() !== command.operatorId ||
            appointment.clinicId.toString() !== command.clinicId
          ) {
            return { status: "appointment-not-eligible" };
          }

          const [review] = await Review.create(
            [
              {
                appointmentId: toObjectId(command.appointmentId),
                patientId: toObjectId(command.patientId),
                operatorId: toObjectId(command.operatorId),
                clinicId: toObjectId(command.clinicId),
                rating: command.rating,
                ...(command.comment !== undefined
                  ? { comment: command.comment }
                  : {}),
                status: "pending",
              },
            ],
            { session },
          );
          if (!review) {
            throw new Error("Review creation returned no document.");
          }
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audit,
                entityId: review._id.toString(),
              }),
            ],
            { session },
          );
          return { status: "created", review: toReviewRecord(review) };
        });
      } catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error;
        }
        const existing = await Review.findOne({
          appointmentId: command.appointmentId,
        }).exec();
        if (existing) {
          return { status: "duplicate", review: toReviewRecord(existing) };
        }
        throw error;
      }
    },

    async moderateReview(
      command: ModerateReviewCommand,
    ): Promise<ModerateReviewResult> {
      if (!isObjectIdHex(command.reviewId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const update: Record<string, unknown> = {
          status: command.nextStatus,
          moderatedBy: toObjectId(command.moderatedBy),
          moderatedAt: command.now,
        };
        if (command.moderationReason !== undefined) {
          update.moderationReason = command.moderationReason;
        }
        const updated = await Review.findOneAndUpdate(
          {
            _id: toObjectId(command.reviewId),
            status: command.expectedStatus,
            $and: [{ status: { $ne: "deleted" } }],
          },
          {
            $set: update,
            ...(command.moderationReason === undefined
              ? { $unset: { moderationReason: 1 } }
              : {}),
          },
          { returnDocument: "after", session },
        ).exec();
        if (!updated) {
          const current = await Review.findById(command.reviewId)
            .session(session)
            .exec();
          if (!current) {
            return { status: "not-found" };
          }
          return { status: "conflict", review: toReviewRecord(current) };
        }
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: updated._id.toString(),
            }),
          ],
          { session },
        );
        return { status: "updated", review: toReviewRecord(updated) };
      });
    },

    async softDeleteReview(
      command: SoftDeleteReviewCommand,
    ): Promise<SoftDeleteReviewResult> {
      if (!isObjectIdHex(command.reviewId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const updated = await Review.findOneAndUpdate(
          {
            _id: toObjectId(command.reviewId),
            patientId: toObjectId(command.patientId),
            status: { $ne: "deleted" },
          },
          { $set: { status: "deleted", deletedAt: command.now } },
          { returnDocument: "after", session },
        ).exec();
        if (!updated) {
          const existing = await Review.findById(command.reviewId)
            .session(session)
            .exec();
          if (
            !existing ||
            existing.patientId.toString() !== command.patientId
          ) {
            return { status: "not-found" };
          }
          return {
            status: "already-deleted",
            review: toReviewRecord(existing),
          };
        }
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: updated._id.toString(),
            }),
          ],
          { session },
        );
        return { status: "deleted", review: toReviewRecord(updated) };
      });
    },

    async listReviews(query: ListReviewsQuery): Promise<PaginatedReviewRecords> {
      const filter: Record<string, unknown> = {};
      if (query.patientId) filter.patientId = toObjectId(query.patientId);
      if (query.operatorId) filter.operatorId = toObjectId(query.operatorId);
      if (query.clinicId) filter.clinicId = toObjectId(query.clinicId);
      if (query.statuses && query.statuses.length > 0) {
        filter.status = { $in: [...query.statuses] };
      }
      const [items, totalItems] = await Promise.all([
        Review.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        Review.countDocuments(filter).exec(),
      ]);
      return { items: items.map(toReviewRecord), totalItems };
    },

    async listPublicReviews(
      query: PublicReviewListQuery,
    ): Promise<PaginatedReviewRecords> {
      const match: Record<string, unknown> = { status: "approved" };
      if (query.operatorId) match.operatorId = toObjectId(query.operatorId);
      if (query.clinicId) match.clinicId = toObjectId(query.clinicId);
      const rows = await Review.aggregate<{
        items: LeanReviewRow[];
        total: Array<{ count: number }>;
      }>([
        { $match: match },
        {
          $lookup: {
            from: COLLECTION_NAMES.appointments,
            localField: "appointmentId",
            foreignField: "_id",
            as: "appointment",
          },
        },
        { $match: { "appointment.status": "completed" } },
        { $sort: { createdAt: -1, _id: -1 } },
        {
          $facet: {
            items: [{ $skip: query.skip }, { $limit: query.limit }],
            total: [{ $count: "count" }],
          },
        },
      ]).exec();
      const facet = rows[0];
      return {
        items: (facet?.items ?? []).map(leanToReviewRecord),
        totalItems: facet?.total[0]?.count ?? 0,
      };
    },

    async getOperatorRatingSummary(operatorId: string) {
      if (!isObjectIdHex(operatorId)) {
        return { averageRating: null, reviewCount: 0 };
      }
      return summarize(completedAppointmentMatch("operatorId", operatorId));
    },

    async getClinicRatingSummary(clinicId: string) {
      if (!isObjectIdHex(clinicId)) {
        return { averageRating: null, reviewCount: 0 };
      }
      return summarize(completedAppointmentMatch("clinicId", clinicId));
    },

    async listTopRatedOperators(
      query: TopRatedOperatorQuery,
    ): Promise<PaginatedTopRatedOperators> {
      const at = now();
      const profileVisibilityMatch: Record<string, unknown> = {
        verificationStatus: "verified",
        $or: [
          { directoryRecordType: { $ne: "real" } },
          {
            directoryRecordType: "real",
            directoryReviewStatus: "approved",
            directoryApprovalExpiresAt: { $gt: at },
          },
        ],
      };
      const profileMatch: Record<string, unknown> = query.departmentId
        ? {
            $and: [
              profileVisibilityMatch,
              {
                $or: [
                  { departmentId: toObjectId(query.departmentId) },
                  {
                    specialtyDepartmentIds: toObjectId(query.departmentId),
                  },
                ],
              },
            ],
          }
        : profileVisibilityMatch;
      const rows = await Review.aggregate<{
        items: Array<{
          _id: Types.ObjectId;
          averageRating: number;
          reviewCount: number;
        }>;
        total: Array<{ count: number }>;
      }>([
        { $match: { status: "approved" } },
        {
          $lookup: {
            from: COLLECTION_NAMES.appointments,
            localField: "appointmentId",
            foreignField: "_id",
            as: "appointment",
          },
        },
        { $match: { "appointment.status": "completed" } },
        {
          $group: {
            _id: "$operatorId",
            averageRating: { $avg: "$rating" },
            reviewCount: { $sum: 1 },
          },
        },
        {
          $lookup: {
            from: COLLECTION_NAMES.users,
            localField: "_id",
            foreignField: "_id",
            as: "operatorUser",
          },
        },
        { $match: { "operatorUser.role": "operator" } },
        { $match: { "operatorUser.status": "active" } },
        {
          $lookup: {
            from: COLLECTION_NAMES.operatorProfiles,
            localField: "_id",
            foreignField: "userId",
            as: "operatorProfile",
          },
        },
        {
          $match: {
            operatorProfile: { $elemMatch: profileMatch },
          },
        },
        { $sort: { averageRating: -1, reviewCount: -1, _id: 1 } },
        {
          $facet: {
            items: [{ $skip: query.skip }, { $limit: query.limit }],
            total: [{ $count: "count" }],
          },
        },
      ]).exec();
      const facet = rows[0];
      return {
        items: (facet?.items ?? []).map((row) => ({
          operatorId: row._id.toString(),
          averageRating: row.averageRating,
          reviewCount: row.reviewCount,
        })),
        totalItems: facet?.total[0]?.count ?? 0,
      };
    },

    async appendAudit(audit: AuditLogInput) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },
  };
}
