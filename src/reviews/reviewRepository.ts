import type { ReviewStatus } from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export type PendingReviewAudit = Omit<AuditLogInput, "entityId">;

export interface ReviewRecord {
  id: string;
  appointmentId: string;
  patientId: string;
  operatorId: string;
  clinicId: string;
  rating: number;
  comment?: string;
  status: ReviewStatus;
  moderatedBy?: string;
  moderatedAt?: Date;
  moderationReason?: string;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateReviewCommand {
  appointmentId: string;
  patientId: string;
  operatorId: string;
  clinicId: string;
  rating: number;
  comment?: string;
  now: Date;
  audit: PendingReviewAudit;
}

export type CreateReviewResult =
  | { status: "created"; review: ReviewRecord }
  | { status: "duplicate"; review: ReviewRecord }
  | { status: "appointment-not-eligible" };

export interface ModerateReviewCommand {
  reviewId: string;
  expectedStatus: ReviewStatus;
  nextStatus: "approved" | "rejected";
  moderatedBy: string;
  moderationReason?: string;
  now: Date;
  audit: PendingReviewAudit;
}

export type ModerateReviewResult =
  | { status: "updated"; review: ReviewRecord }
  | { status: "not-found" }
  | { status: "conflict"; review: ReviewRecord };

export interface SoftDeleteReviewCommand {
  reviewId: string;
  patientId: string;
  now: Date;
  audit: PendingReviewAudit;
}

export type SoftDeleteReviewResult =
  | { status: "deleted"; review: ReviewRecord }
  | { status: "already-deleted"; review: ReviewRecord }
  | { status: "not-found" };

export interface ListReviewsQuery {
  patientId?: string;
  operatorId?: string;
  clinicId?: string;
  statuses?: readonly ReviewStatus[];
  skip: number;
  limit: number;
}

export interface PaginatedReviewRecords {
  items: ReviewRecord[];
  totalItems: number;
}

export interface PublicReviewListQuery {
  operatorId?: string;
  clinicId?: string;
  skip: number;
  limit: number;
}

export interface RatingSummaryRecord {
  averageRating: number | null;
  reviewCount: number;
}

export interface TopRatedOperatorQuery {
  departmentId?: string;
  skip: number;
  limit: number;
}

export interface TopRatedOperatorRecord {
  operatorId: string;
  averageRating: number;
  reviewCount: number;
}

export interface PaginatedTopRatedOperators {
  items: TopRatedOperatorRecord[];
  totalItems: number;
}

export interface ReviewRepository {
  findReviewById(reviewId: string): Promise<ReviewRecord | null>;
  findReviewByAppointmentId(
    appointmentId: string,
  ): Promise<ReviewRecord | null>;
  createReview(command: CreateReviewCommand): Promise<CreateReviewResult>;
  moderateReview(command: ModerateReviewCommand): Promise<ModerateReviewResult>;
  softDeleteReview(
    command: SoftDeleteReviewCommand,
  ): Promise<SoftDeleteReviewResult>;
  listReviews(query: ListReviewsQuery): Promise<PaginatedReviewRecords>;
  listPublicReviews(
    query: PublicReviewListQuery,
  ): Promise<PaginatedReviewRecords>;
  getOperatorRatingSummary(operatorId: string): Promise<RatingSummaryRecord>;
  getClinicRatingSummary(clinicId: string): Promise<RatingSummaryRecord>;
  listTopRatedOperators(
    query: TopRatedOperatorQuery,
  ): Promise<PaginatedTopRatedOperators>;
  appendAudit(audit: AuditLogInput): Promise<void>;
}
