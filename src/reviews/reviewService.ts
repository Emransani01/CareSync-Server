import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { AppointmentRepository } from "../appointments/appointmentRepository.js";
import type { DiscoveryService } from "../discovery/discoveryService.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import { parseWithZod } from "../utils/validation.js";
import { computeSkip } from "../utils/pagination.js";
import { objectIdSchema } from "../validation/auth.schemas.js";
import {
  adminReviewListQuerySchema,
  featuredOperatorsQuerySchema,
  reviewCreateSchema,
  reviewModerationSchema,
  reviewPaginationQuerySchema,
  topRatedQuerySchema,
} from "../validation/review.schemas.js";
import {
  toPublicReviewDto,
  toReviewDto,
  roundRating,
  type PublicReviewDto,
  type RatingSummaryDto,
  type ReviewDto,
  type TopRatedOperatorDto,
} from "./reviewDtos.js";
import {
  reviewAlreadyExists,
  reviewAppointmentNotCompleted,
  reviewInvalidTransition,
  reviewNotFound,
} from "./reviewErrors.js";
import type { ReviewRepository } from "./reviewRepository.js";

export interface ReviewServiceDependencies {
  repository: ReviewRepository;
  appointmentRepository: Pick<AppointmentRepository, "findAppointmentById">;
  discoveryService: Pick<DiscoveryService, "getOperator" | "getClinic">;
  now?: () => Date;
}

export interface ReviewListResult<T> {
  items: T[];
  pagination: PaginationMetadata;
}

function buildPagination(
  page: number,
  limit: number,
  totalItems: number,
): PaginationMetadata {
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

export class ReviewService {
  private readonly repository: ReviewRepository;
  private readonly appointmentRepository: Pick<
    AppointmentRepository,
    "findAppointmentById"
  >;
  private readonly discoveryService: Pick<
    DiscoveryService,
    "getOperator" | "getClinic"
  >;
  private readonly now: () => Date;

  constructor(dependencies: ReviewServiceDependencies) {
    this.repository = dependencies.repository;
    this.appointmentRepository = dependencies.appointmentRepository;
    this.discoveryService = dependencies.discoveryService;
    this.now = dependencies.now ?? (() => new Date());
  }

  async createReview(
    patientId: string,
    rawInput: unknown,
  ): Promise<ReviewDto> {
    const input = parseWithZod(reviewCreateSchema, rawInput);
    const appointment = await this.appointmentRepository.findAppointmentById(
      input.appointmentId,
    );
    if (!appointment || appointment.patientId !== patientId) {
      throw reviewNotFound();
    }
    if (appointment.status !== "completed") {
      throw reviewAppointmentNotCompleted();
    }

    const result = await this.repository.createReview({
      appointmentId: appointment.id,
      patientId,
      operatorId: appointment.operatorId,
      clinicId: appointment.clinicId,
      rating: input.rating,
      ...(input.comment !== undefined ? { comment: input.comment } : {}),
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: patientId,
        actorRole: "patient",
        action: "review.created",
        entityType: "Review",
        redactedSummary: buildAuditSummary("Review submitted", {
          appointmentId: appointment.id,
          operatorId: appointment.operatorId,
          clinicId: appointment.clinicId,
          rating: input.rating,
        }),
      },
    });

    switch (result.status) {
      case "appointment-not-eligible":
        throw reviewAppointmentNotCompleted();
      case "duplicate":
        throw reviewAlreadyExists();
      case "created":
        return toReviewDto(result.review);
    }
  }

  async listMyReviews(
    patientId: string,
    rawQuery: unknown,
  ): Promise<ReviewListResult<ReviewDto>> {
    const query = parseWithZod(reviewPaginationQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listReviews({
      patientId,
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toReviewDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async getMyReview(patientId: string, rawReviewId: unknown): Promise<ReviewDto> {
    const reviewId = parseWithZod(objectIdSchema, rawReviewId).toLowerCase();
    const review = await this.repository.findReviewById(reviewId);
    if (!review || review.patientId !== patientId) {
      throw reviewNotFound();
    }
    return toReviewDto(review);
  }

  async deleteMyReview(
    patientId: string,
    rawReviewId: unknown,
  ): Promise<ReviewDto> {
    const reviewId = parseWithZod(objectIdSchema, rawReviewId).toLowerCase();
    const result = await this.repository.softDeleteReview({
      reviewId,
      patientId,
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: patientId,
        actorRole: "patient",
        action: "review.deleted",
        entityType: "Review",
        redactedSummary: buildAuditSummary("Review deleted by patient", {
          reviewId,
        }),
      },
    });
    if (result.status === "not-found") {
      throw reviewNotFound();
    }
    return toReviewDto(result.review);
  }

  async listReviewsForAdmin(
    rawQuery: unknown,
  ): Promise<ReviewListResult<ReviewDto>> {
    const query = parseWithZod(adminReviewListQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listReviews({
      ...(query.status ? { statuses: [query.status] } : {}),
      ...(query.operatorId ? { operatorId: query.operatorId } : {}),
      ...(query.clinicId ? { clinicId: query.clinicId } : {}),
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toReviewDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async moderateReview(
    adminId: string,
    rawReviewId: unknown,
    rawInput: unknown,
  ): Promise<ReviewDto> {
    const reviewId = parseWithZod(objectIdSchema, rawReviewId).toLowerCase();
    const input = parseWithZod(reviewModerationSchema, rawInput);
    const current = await this.repository.findReviewById(reviewId);
    if (!current) {
      throw reviewNotFound();
    }
    if (current.status === "deleted" || current.status === input.decision) {
      throw reviewInvalidTransition();
    }

    const result = await this.repository.moderateReview({
      reviewId,
      expectedStatus: current.status,
      nextStatus: input.decision,
      moderatedBy: adminId,
      ...(input.reason !== undefined
        ? { moderationReason: input.reason }
        : {}),
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: adminId,
        actorRole: "admin",
        action: "review.moderated",
        entityType: "Review",
        redactedSummary: buildAuditSummary("Review moderation decision", {
          reviewId,
          decision: input.decision,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
        }),
      },
    });
    switch (result.status) {
      case "not-found":
        throw reviewNotFound();
      case "conflict":
        throw reviewInvalidTransition();
      case "updated":
        return toReviewDto(result.review);
    }
  }

  async listOperatorReviews(
    rawOperatorId: unknown,
    rawQuery: unknown,
  ): Promise<ReviewListResult<PublicReviewDto>> {
    const operator = await this.discoveryService.getOperator(rawOperatorId);
    const query = parseWithZod(reviewPaginationQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listPublicReviews({
      operatorId: operator.id,
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toPublicReviewDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async listClinicReviews(
    rawClinicId: unknown,
    rawQuery: unknown,
  ): Promise<ReviewListResult<PublicReviewDto>> {
    const clinicId = parseWithZod(objectIdSchema, rawClinicId).toLowerCase();
    const clinic = await this.discoveryService.getClinic(clinicId);
    const query = parseWithZod(reviewPaginationQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listPublicReviews({
      clinicId: clinic.id,
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toPublicReviewDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async getOperatorRatingSummary(
    rawOperatorId: unknown,
  ): Promise<RatingSummaryDto> {
    const operator = await this.discoveryService.getOperator(rawOperatorId);
    const summary = await this.repository.getOperatorRatingSummary(operator.id);
    return {
      targetType: "operator",
      targetId: operator.id,
      averageRating:
        summary.averageRating === null
          ? null
          : roundRating(summary.averageRating),
      reviewCount: summary.reviewCount,
    };
  }

  async getClinicRatingSummary(
    rawClinicId: unknown,
  ): Promise<RatingSummaryDto> {
    const clinicId = parseWithZod(objectIdSchema, rawClinicId).toLowerCase();
    const clinic = await this.discoveryService.getClinic(clinicId);
    const summary = await this.repository.getClinicRatingSummary(clinic.id);
    return {
      targetType: "clinic",
      targetId: clinic.id,
      averageRating:
        summary.averageRating === null
          ? null
          : roundRating(summary.averageRating),
      reviewCount: summary.reviewCount,
    };
  }

  private async toTopRatedDto(
    item: { operatorId: string; averageRating: number; reviewCount: number },
  ): Promise<TopRatedOperatorDto | null> {
    try {
      const operator = await this.discoveryService.getOperator(item.operatorId);
      return {
        operatorId: item.operatorId,
        rating: {
          targetType: "operator",
          targetId: item.operatorId,
          averageRating: roundRating(item.averageRating),
          reviewCount: item.reviewCount,
        },
        operator,
      };
    } catch {
      // Visibility may have changed between aggregation and enrichment; never
      // publish an operator that discovery no longer exposes publicly.
      return null;
    }
  }

  async listTopRatedOperators(
    rawQuery: unknown,
  ): Promise<ReviewListResult<TopRatedOperatorDto>> {
    const query = parseWithZod(topRatedQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listTopRatedOperators({
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      skip,
      limit: query.limit,
    });
    const enriched = await Promise.all(
      result.items.map((item) => this.toTopRatedDto(item)),
    );
    return {
      items: enriched.filter(
        (item): item is TopRatedOperatorDto => item !== null,
      ),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async listFeaturedOperators(
    rawQuery: unknown,
  ): Promise<{ items: TopRatedOperatorDto[] }> {
    const query = parseWithZod(featuredOperatorsQuerySchema, rawQuery ?? {});
    const result = await this.repository.listTopRatedOperators({
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      skip: 0,
      limit: query.limit,
    });
    const enriched = await Promise.all(
      result.items.map((item) => this.toTopRatedDto(item)),
    );
    return {
      items: enriched.filter(
        (item): item is TopRatedOperatorDto => item !== null,
      ),
    };
  }
}
