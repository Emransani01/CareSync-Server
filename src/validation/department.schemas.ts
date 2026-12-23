import { z } from "zod";

import {
  DEPARTMENT_DESCRIPTION_MAX_LENGTH,
  DEPARTMENT_ICON_MAX_LENGTH,
  DEPARTMENT_NAME_MAX_LENGTH,
  DEPARTMENT_SLUG_MAX_LENGTH,
} from "../models/Department.model.js";
import { SLUG_PATTERN } from "../models/shared/slug.js";
import { objectIdSchema } from "./auth.schemas.js";

export const DEPARTMENT_LIST_LIMIT_DEFAULT = 20;
export const DEPARTMENT_LIST_LIMIT_MAX = 100;
export const DEPARTMENT_SEARCH_MAX_LENGTH = 100;
export const DEPARTMENT_REASON_MAX_LENGTH = 500;

export const departmentNameSchema = z
  .string()
  .trim()
  .min(1, "Department name is required.")
  .max(
    DEPARTMENT_NAME_MAX_LENGTH,
    `Department name must be at most ${DEPARTMENT_NAME_MAX_LENGTH} characters.`,
  );

export const departmentSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "Department slug is required.")
  .max(
    DEPARTMENT_SLUG_MAX_LENGTH,
    `Department slug must be at most ${DEPARTMENT_SLUG_MAX_LENGTH} characters.`,
  )
  .regex(
    SLUG_PATTERN,
    "Department slug must be lowercase kebab-case (letters, digits, single hyphens).",
  );

const departmentDescriptionSchema = z
  .string()
  .trim()
  .min(1, "Description must not be empty.")
  .max(
    DEPARTMENT_DESCRIPTION_MAX_LENGTH,
    `Description must be at most ${DEPARTMENT_DESCRIPTION_MAX_LENGTH} characters.`,
  );

const departmentIconSchema = z
  .string()
  .trim()
  .min(1, "Icon must not be empty.")
  .max(
    DEPARTMENT_ICON_MAX_LENGTH,
    `Icon must be at most ${DEPARTMENT_ICON_MAX_LENGTH} characters.`,
  );

export const departmentCreateSchema = z
  .object({
    name: departmentNameSchema,
    slug: departmentSlugSchema.optional(),
    description: departmentDescriptionSchema.optional(),
    icon: departmentIconSchema.optional(),
  })
  .strict();

export const departmentUpdateSchema = z
  .object({
    name: departmentNameSchema.optional(),
    slug: departmentSlugSchema.optional(),
    description: departmentDescriptionSchema.nullable().optional(),
    icon: departmentIconSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one department field must be provided.",
  );

export const departmentStatusSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, "Reason must not be empty.")
      .max(
        DEPARTMENT_REASON_MAX_LENGTH,
        `Reason must be at most ${DEPARTMENT_REASON_MAX_LENGTH} characters.`,
      )
      .optional(),
  })
  .strict()
  .default({});

export const departmentIdParamSchema = objectIdSchema;

export const departmentListQuerySchema = z
  .object({
    q: z
      .string()
      .trim()
      .min(1, "q must not be empty.")
      .max(
        DEPARTMENT_SEARCH_MAX_LENGTH,
        `q must be at most ${DEPARTMENT_SEARCH_MAX_LENGTH} characters.`,
      )
      .optional(),
    isActive: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
    page: z
      .string()
      .trim()
      .regex(/^\d+$/, "page must be a positive integer.")
      .default("1")
      .transform((value) => Number(value))
      .pipe(z.number().int().min(1, "page must be at least 1.")),
    limit: z
      .string()
      .trim()
      .regex(/^\d+$/, "limit must be a positive integer.")
      .default(String(DEPARTMENT_LIST_LIMIT_DEFAULT))
      .transform((value) => Number(value))
      .pipe(
        z
          .number()
          .int()
          .min(1, "limit must be at least 1.")
          .max(
            DEPARTMENT_LIST_LIMIT_MAX,
            `limit must not exceed ${DEPARTMENT_LIST_LIMIT_MAX}.`,
          ),
      ),
  })
  .strict();

export type DepartmentCreateInput = z.infer<typeof departmentCreateSchema>;
export type DepartmentUpdateInput = z.infer<typeof departmentUpdateSchema>;
export type DepartmentStatusInput = z.infer<typeof departmentStatusSchema>;
export type DepartmentListQuery = z.infer<typeof departmentListQuerySchema>;
