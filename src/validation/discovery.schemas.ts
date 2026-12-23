import { z } from "zod";

import {
  districtBelongsToDivision,
  DISTRICT_SLUGS,
  DIVISION_SLUGS,
} from "../locations/bangladeshLocations.js";
import { SLUG_PATTERN } from "../models/shared/slug.js";
import { objectIdSchema } from "./auth.schemas.js";

export const DISCOVERY_PAGE_DEFAULT = 1;
export const DISCOVERY_LIMIT_DEFAULT = 10;
export const DISCOVERY_LIMIT_MAX = 50;
export const DISCOVERY_SEARCH_MAX_LENGTH = 100;
export const DISCOVERY_CITY_MAX_LENGTH = 100;
export const DISCOVERY_SLUG_MAX_LENGTH = 160;

export const OPERATOR_SORT_FIELDS = [
  "name",
  "experienceYears",
  "createdAt",
] as const;
export const CLINIC_SORT_FIELDS = ["name", "city", "createdAt"] as const;
export const DEPARTMENT_SORT_FIELDS = ["name", "createdAt"] as const;
export const DISCOVERY_SORT_DIRECTIONS = ["asc", "desc"] as const;

export type OperatorSortFieldInput = (typeof OPERATOR_SORT_FIELDS)[number];
export type ClinicSortFieldInput = (typeof CLINIC_SORT_FIELDS)[number];
export type DepartmentSortFieldInput = (typeof DEPARTMENT_SORT_FIELDS)[number];
export type DiscoverySortDirectionInput =
  (typeof DISCOVERY_SORT_DIRECTIONS)[number];

const nonNegativeIntegerQuery = (label: string) =>
  z
    .string()
    .trim()
    .regex(/^\d+$/, `${label} must be a non-negative integer in poisha.`)
    .transform((value) => Number(value))
    .pipe(
      z
        .number()
        .int()
        .min(0, `${label} must not be negative.`)
        .max(Number.MAX_SAFE_INTEGER, `${label} is too large.`),
    );

const feeQuery = (label: string) =>
  nonNegativeIntegerQuery(label).optional();

const paginationFields = {
  page: z
    .string()
    .trim()
    .regex(/^\d+$/, "page must be a positive integer.")
    .default(String(DISCOVERY_PAGE_DEFAULT))
    .transform((value) => Number(value))
    .pipe(
      z
        .number()
        .int()
        .min(1, "page must be at least 1.")
        .max(Number.MAX_SAFE_INTEGER, "page is too large."),
    ),
  limit: z
    .string()
    .trim()
    .regex(/^\d+$/, "limit must be a positive integer.")
    .default(String(DISCOVERY_LIMIT_DEFAULT))
    .transform((value) => Number(value))
    .pipe(
      z
        .number()
        .int()
        .min(1, "limit must be at least 1.")
        .max(
          DISCOVERY_LIMIT_MAX,
          `limit must not exceed ${DISCOVERY_LIMIT_MAX}.`,
        ),
    ),
};

const searchQuery = z
  .string()
  .trim()
  .min(1, "q must not be empty.")
  .max(
    DISCOVERY_SEARCH_MAX_LENGTH,
    `q must not exceed ${DISCOVERY_SEARCH_MAX_LENGTH} characters.`,
  )
  .optional();

const cityQuery = z
  .string()
  .trim()
  .min(1, "city must not be empty.")
  .max(
    DISCOVERY_CITY_MAX_LENGTH,
    `city must not exceed ${DISCOVERY_CITY_MAX_LENGTH} characters.`,
  )
  .optional();

const divisionQuery = z.enum([...DIVISION_SLUGS]).optional();
const districtQuery = z.enum([...DISTRICT_SLUGS]).optional();

function addLocationIssue(
  value: { division?: string; district?: string },
  context: z.RefinementCtx,
): void {
  if (
    value.division !== undefined &&
    value.district !== undefined &&
    !districtBelongsToDivision(value.district, value.division)
  ) {
    context.addIssue({
      code: "custom",
      path: ["district"],
      message: "district must belong to the selected division.",
    });
  }
}

function addFeeRangeIssue(
  value: { minFee?: number; maxFee?: number },
  context: z.RefinementCtx,
): void {
  if (
    value.minFee !== undefined &&
    value.maxFee !== undefined &&
    value.minFee > value.maxFee
  ) {
    context.addIssue({
      code: "custom",
      path: ["maxFee"],
      message: "maxFee must be greater than or equal to minFee.",
    });
  }
}

export const operatorListQuerySchema = z
  .object({
    q: searchQuery,
    departmentId: objectIdSchema.optional(),
    minFee: feeQuery("minFee"),
    maxFee: feeQuery("maxFee"),
    city: cityQuery,
    division: divisionQuery,
    district: districtQuery,
    sort: z.enum(OPERATOR_SORT_FIELDS).default("name"),
    order: z.enum(DISCOVERY_SORT_DIRECTIONS).default("asc"),
    ...paginationFields,
  })
  .strict()
  .superRefine((value, context) => {
    addFeeRangeIssue(value, context);
    addLocationIssue(value, context);
  });

export const clinicListQuerySchema = z
  .object({
    q: searchQuery,
    departmentId: objectIdSchema.optional(),
    city: cityQuery,
    division: divisionQuery,
    district: districtQuery,
    sort: z.enum(CLINIC_SORT_FIELDS).default("name"),
    order: z.enum(DISCOVERY_SORT_DIRECTIONS).default("asc"),
    ...paginationFields,
  })
  .strict()
  .superRefine(addLocationIssue);

export const departmentListQuerySchema = z
  .object({
    q: searchQuery,
    sort: z.enum(DEPARTMENT_SORT_FIELDS).default("name"),
    order: z.enum(DISCOVERY_SORT_DIRECTIONS).default("asc"),
    ...paginationFields,
  })
  .strict();

export const operatorIdParamSchema = objectIdSchema;

const slugSchema = (label: string, maxLength: number) =>
  z
    .string()
    .trim()
    .min(1, `${label} must not be empty.`)
    .max(maxLength, `${label} is too long.`)
    .regex(SLUG_PATTERN, `${label} is invalid.`);

export const clinicSlugParamSchema = slugSchema(
  "clinic identifier",
  DISCOVERY_SLUG_MAX_LENGTH,
);

export const departmentSlugParamSchema = slugSchema(
  "department identifier",
  100,
);

export type OperatorListQuery = z.infer<typeof operatorListQuerySchema>;
export type ClinicListQuery = z.infer<typeof clinicListQuerySchema>;
export type DepartmentListQuery = z.infer<typeof departmentListQuerySchema>;
