import { z } from "zod";

import { objectIdSchema } from "./auth.schemas.js";

export const favoritePageSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "page must be a positive integer.")
  .default("1")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER));

export const favoriteLimitSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "limit must be a positive integer.")
  .default("10")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(50));

export const favoriteListQuerySchema = z
  .object({
    page: favoritePageSchema,
    limit: favoriteLimitSchema,
    targetType: z.enum(["operator", "clinic", "doctor"]).optional(),
  })
  .strict();

export const favoriteCreateSchema = z
  .object({
    targetType: z.enum(["operator", "clinic", "doctor"]),
    targetId: objectIdSchema,
  })
  .strict();

export const favoriteTargetParamsSchema = z
  .object({
    targetType: z.enum(["operator", "clinic", "doctor"]),
    targetId: objectIdSchema,
  })
  .strict();

export type FavoriteListQuery = z.infer<typeof favoriteListQuerySchema>;
export type FavoriteCreateInput = z.infer<typeof favoriteCreateSchema>;
export type FavoriteTargetParams = z.infer<typeof favoriteTargetParamsSchema>;
