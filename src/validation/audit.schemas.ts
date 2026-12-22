import { z } from "zod";

import { objectIdSchema } from "./auth.schemas.js";

const pageSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "page must be a positive integer.")
  .default("1")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER));

const limitSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "limit must be a positive integer.")
  .default("20")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(100));

const trimmedFilterSchema = z
  .string()
  .trim()
  .min(1)
  .max(100);

export const auditLogListQuerySchema = z
  .object({
    action: trimmedFilterSchema.optional(),
    entityType: trimmedFilterSchema.optional(),
    entityId: objectIdSchema.optional(),
    actorId: objectIdSchema.optional(),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const auditLogCorrectionSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, "reason must not be empty.")
      .max(1000, "reason must not exceed 1000 characters."),
  })
  .strict();

export const auditLogIdParamSchema = objectIdSchema;
