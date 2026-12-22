import { z } from "zod";

import { REVIEW_LIMIT_MAX } from "./review.schemas.js";
import { objectIdSchema } from "./auth.schemas.js";

export const notificationParamSchema = objectIdSchema;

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
  .pipe(z.number().int().min(1).max(REVIEW_LIMIT_MAX));

export const notificationListQuerySchema = z
  .object({
    unread: z.enum(["true", "false"]).optional().transform((value) =>
      value === undefined ? undefined : value === "true",
    ),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;
