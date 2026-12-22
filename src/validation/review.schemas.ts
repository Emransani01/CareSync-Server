import { z } from "zod";

import {
  REVIEW_COMMENT_MAX_LENGTH,
  REVIEW_MODERATION_REASON_MAX_LENGTH,
} from "../models/Review.model.js";
import { objectIdSchema } from "./auth.schemas.js";

export const REVIEW_PAGE_DEFAULT = 1;
export const REVIEW_LIMIT_DEFAULT = 10;
export const REVIEW_LIMIT_MAX = 50;

const pageSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "page must be a positive integer.")
  .default("1")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER));

const limitSchema = (maximum: number) =>
  z
    .string()
    .trim()
    .regex(/^\d+$/, "limit must be a positive integer.")
    .default(String(Math.min(REVIEW_LIMIT_DEFAULT, maximum)))
    .transform((value) => Number(value))
    .pipe(z.number().int().min(1).max(maximum));

export const reviewPaginationQuerySchema = z
  .object({
    page: pageSchema,
    limit: limitSchema(REVIEW_LIMIT_MAX),
  })
  .strict();

export const adminReviewListQuerySchema = z
  .object({
    status: z.enum(["pending", "approved", "rejected", "deleted"]).optional(),
    operatorId: objectIdSchema.optional(),
    clinicId: objectIdSchema.optional(),
    page: pageSchema,
    limit: limitSchema(REVIEW_LIMIT_MAX),
  })
  .strict();

export const reviewCreateSchema = z
  .object({
    appointmentId: objectIdSchema,
    rating: z
      .number()
      .int("rating must be an integer.")
      .min(1, "rating must be at least 1.")
      .max(5, "rating must be at most 5."),
    comment: z
      .string()
      .trim()
      .min(1, "comment must not be empty.")
      .max(
        REVIEW_COMMENT_MAX_LENGTH,
        `comment must not exceed ${REVIEW_COMMENT_MAX_LENGTH} characters.`,
      )
      .optional(),
  })
  .strict();

export const reviewModerationSchema = z
  .object({
    decision: z.enum(["approved", "rejected"]),
    reason: z
      .string()
      .trim()
      .min(1, "reason must not be empty.")
      .max(
        REVIEW_MODERATION_REASON_MAX_LENGTH,
        `reason must not exceed ${REVIEW_MODERATION_REASON_MAX_LENGTH} characters.`,
      )
      .optional(),
  })
  .strict();

export const reviewIdParamSchema = objectIdSchema;

export const topRatedQuerySchema = z
  .object({
    departmentId: objectIdSchema.optional(),
    page: pageSchema,
    limit: limitSchema(20),
  })
  .strict();

export const featuredOperatorsQuerySchema = z
  .object({
    departmentId: objectIdSchema.optional(),
    limit: limitSchema(12),
  })
  .strict();

export type ReviewPaginationQuery = z.infer<typeof reviewPaginationQuerySchema>;
export type AdminReviewListQuery = z.infer<typeof adminReviewListQuerySchema>;
export type ReviewCreateInput = z.infer<typeof reviewCreateSchema>;
export type ReviewModerationInput = z.infer<typeof reviewModerationSchema>;
export type TopRatedQuery = z.infer<typeof topRatedQuerySchema>;
export type FeaturedOperatorsQuery = z.infer<
  typeof featuredOperatorsQuerySchema
>;
