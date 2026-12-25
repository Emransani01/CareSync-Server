import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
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
} from "../../src/reviews/reviewRepository.js";
import type { InMemoryAppointmentRepository } from "./inMemoryAppointmentRepository.js";
import type { InMemoryDiscoveryRepository } from "./inMemoryDiscoveryRepository.js";
import type { InMemorySchedulingRepository } from "./inMemorySchedulingRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneReview(record: ReviewRecord): ReviewRecord {
  return {
    ...record,
    ...(record.moderatedAt ? { moderatedAt: new Date(record.moderatedAt) } : {}),
    ...(record.deletedAt ? { deletedAt: new Date(record.deletedAt) } : {}),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

export class InMemoryReviewRepository implements ReviewRepository {
  public readonly reviews: ReviewRecord[] = [];
  public failNextAuditAppend = false;
  private readonly scheduling: InMemorySchedulingRepository;
  private readonly appointments: InMemoryAppointmentRepository;
  private readonly discovery: InMemoryDiscoveryRepository;
  private readonly now: () => Date;

  constructor(
    scheduling: InMemorySchedulingRepository,
    appointments: InMemoryAppointmentRepository,
    discovery: InMemoryDiscoveryRepository,
    now: () => Date = () => new Date(),
  ) {
    this.scheduling = scheduling;
    this.appointments = appointments;
    this.discovery = discovery;
    this.now = now;
  }

  private pushAudit(audit: AuditLogInput): void {
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic review audit append failure.");
    }
    this.scheduling.audits.push({ ...audit });
  }

  async findReviewById(reviewId: string): Promise<ReviewRecord | null> {
    const review = this.reviews.find((entry) => entry.id === reviewId);
    return review ? cloneReview(review) : null;
  }

  async findReviewByAppointmentId(
    appointmentId: string,
  ): Promise<ReviewRecord | null> {
    const review = this.reviews.find(
      (entry) => entry.appointmentId === appointmentId,
    );
    return review ? cloneReview(review) : null;
  }

  async createReview(
    command: CreateReviewCommand,
  ): Promise<CreateReviewResult> {
    const appointment = this.appointments.appointments.find(
      (entry) => entry.id === command.appointmentId,
    );
    if (
      !appointment ||
      appointment.status !== "completed" ||
      appointment.patientId !== command.patientId ||
      appointment.operatorId !== command.operatorId ||
      appointment.clinicId !== command.clinicId
    ) {
      return { status: "appointment-not-eligible" };
    }
    const existing = this.reviews.find(
      (entry) => entry.appointmentId === command.appointmentId,
    );
    if (existing) {
      return { status: "duplicate", review: cloneReview(existing) };
    }
    const timestamp = this.now();
    const review: ReviewRecord = {
      id: newId(),
      appointmentId: command.appointmentId,
      patientId: command.patientId,
      operatorId: command.operatorId,
      clinicId: command.clinicId,
      rating: command.rating,
      ...(command.comment !== undefined ? { comment: command.comment } : {}),
      status: "pending",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.pushAudit({ ...command.audit, entityId: review.id });
    this.reviews.push(review);
    return { status: "created", review: cloneReview(review) };
  }

  async moderateReview(
    command: ModerateReviewCommand,
  ): Promise<ModerateReviewResult> {
    const review = this.reviews.find((entry) => entry.id === command.reviewId);
    if (!review) {
      return { status: "not-found" };
    }
    if (
      review.status !== command.expectedStatus ||
      review.status === "deleted"
    ) {
      return { status: "conflict", review: cloneReview(review) };
    }
    review.status = command.nextStatus;
    review.moderatedBy = command.moderatedBy;
    review.moderatedAt = new Date(command.now);
    if (command.moderationReason !== undefined) {
      review.moderationReason = command.moderationReason;
    } else {
      delete review.moderationReason;
    }
    review.updatedAt = new Date(command.now);
    this.pushAudit({ ...command.audit, entityId: review.id });
    return { status: "updated", review: cloneReview(review) };
  }

  async softDeleteReview(
    command: SoftDeleteReviewCommand,
  ): Promise<SoftDeleteReviewResult> {
    const review = this.reviews.find((entry) => entry.id === command.reviewId);
    if (!review || review.patientId !== command.patientId) {
      return { status: "not-found" };
    }
    if (review.status === "deleted") {
      return { status: "already-deleted", review: cloneReview(review) };
    }
    review.status = "deleted";
    review.deletedAt = new Date(command.now);
    review.updatedAt = new Date(command.now);
    this.pushAudit({ ...command.audit, entityId: review.id });
    return { status: "deleted", review: cloneReview(review) };
  }

  async listReviews(query: ListReviewsQuery): Promise<PaginatedReviewRecords> {
    const filtered = this.reviews
      .filter((entry) => {
        if (query.patientId && entry.patientId !== query.patientId) return false;
        if (query.operatorId && entry.operatorId !== query.operatorId)
          return false;
        if (query.clinicId && entry.clinicId !== query.clinicId) return false;
        if (
          query.statuses &&
          query.statuses.length > 0 &&
          !query.statuses.includes(entry.status)
        ) {
          return false;
        }
        return true;
      })
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          right.id.localeCompare(left.id),
      );
    return {
      items: filtered
        .slice(query.skip, query.skip + query.limit)
        .map(cloneReview),
      totalItems: filtered.length,
    };
  }

  private isCompletedAppointment(appointmentId: string): boolean {
    return (
      this.appointments.appointments.find(
        (entry) => entry.id === appointmentId,
      )?.status === "completed"
    );
  }

  async listPublicReviews(
    query: PublicReviewListQuery,
  ): Promise<PaginatedReviewRecords> {
    const filtered = this.reviews
      .filter(
        (entry) =>
          entry.status === "approved" &&
          this.isCompletedAppointment(entry.appointmentId) &&
          (query.operatorId === undefined ||
            entry.operatorId === query.operatorId) &&
          (query.clinicId === undefined || entry.clinicId === query.clinicId),
      )
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          right.id.localeCompare(left.id),
      );
    return {
      items: filtered
        .slice(query.skip, query.skip + query.limit)
        .map(cloneReview),
      totalItems: filtered.length,
    };
  }

  private summarize(
    predicate: (review: ReviewRecord) => boolean,
  ): RatingSummaryRecord {
    const eligible = this.reviews.filter(
      (review) =>
        review.status === "approved" &&
        this.isCompletedAppointment(review.appointmentId) &&
        predicate(review),
    );
    if (eligible.length === 0) {
      return { averageRating: null, reviewCount: 0 };
    }
    const total = eligible.reduce((sum, review) => sum + review.rating, 0);
    return {
      averageRating: total / eligible.length,
      reviewCount: eligible.length,
    };
  }

  async getOperatorRatingSummary(
    operatorId: string,
  ): Promise<RatingSummaryRecord> {
    return this.summarize((review) => review.operatorId === operatorId);
  }

  async getClinicRatingSummary(
    clinicId: string,
  ): Promise<RatingSummaryRecord> {
    return this.summarize((review) => review.clinicId === clinicId);
  }

  private isPublicOperator(operatorId: string, departmentId?: string): boolean {
    const user = this.discovery.users.find(
      (entry) =>
        entry.id === operatorId &&
        entry.role === "operator" &&
        entry.status === "active",
    );
    if (!user) return false;
    const profile = this.discovery.profiles.find(
      (entry) =>
        entry.userId === operatorId && entry.verificationStatus === "verified",
    );
    if (!profile) return false;
    const directoryVisible =
      profile.directoryRecordType !== "real" ||
      (profile.directoryReviewStatus === "approved" &&
        profile.directoryApprovalExpiresAt !== undefined &&
        profile.directoryApprovalExpiresAt.getTime() > this.now().getTime());
    if (!directoryVisible) return false;
    return (
      departmentId === undefined ||
      profile.departmentId === departmentId ||
      profile.specialtyDepartmentIds.includes(departmentId)
    );
  }

  async listTopRatedOperators(
    query: TopRatedOperatorQuery,
  ): Promise<PaginatedTopRatedOperators> {
    const grouped = new Map<string, { total: number; count: number }>();
    for (const review of this.reviews) {
      if (
        review.status !== "approved" ||
        !this.isCompletedAppointment(review.appointmentId)
      ) {
        continue;
      }
      const current = grouped.get(review.operatorId) ?? { total: 0, count: 0 };
      current.total += review.rating;
      current.count += 1;
      grouped.set(review.operatorId, current);
    }
    const items = [...grouped.entries()]
      .filter(([operatorId]) =>
        this.isPublicOperator(operatorId, query.departmentId),
      )
      .map(([operatorId, value]) => ({
        operatorId,
        averageRating: value.total / value.count,
        reviewCount: value.count,
      }))
      .sort(
        (left, right) =>
          right.averageRating - left.averageRating ||
          right.reviewCount - left.reviewCount ||
          left.operatorId.localeCompare(right.operatorId),
      );
    return {
      items: items.slice(query.skip, query.skip + query.limit),
      totalItems: items.length,
    };
  }

  async appendAudit(audit: AuditLogInput): Promise<void> {
    this.pushAudit(audit);
  }
}
