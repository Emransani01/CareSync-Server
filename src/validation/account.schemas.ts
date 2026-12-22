import { z } from "zod";

import {
  ACCOUNT_STATUSES,
  USER_ROLES,
} from "../models/shared/enums.js";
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

const reasonSchema = z
  .string()
  .trim()
  .min(1, "reason must not be empty.")
  .max(500, "reason must not exceed 500 characters.");

export const accountListQuerySchema = z
  .object({
    role: z.enum(USER_ROLES).optional(),
    status: z.enum(ACCOUNT_STATUSES).optional(),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const accountActionSchema = z
  .object({
    reason: reasonSchema.optional(),
  })
  .strict();

export const accountRoleUpdateSchema = z
  .object({
    role: z.enum(["patient", "operator"], {
      message: "role must be either patient or operator.",
    }),
    reason: reasonSchema.optional(),
  })
  .strict();

export const accountIdParamSchema = objectIdSchema;
