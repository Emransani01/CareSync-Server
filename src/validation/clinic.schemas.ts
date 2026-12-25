import { z } from "zod";

import {
  districtBelongsToDivision,
  DISTRICT_SLUGS,
  DIVISION_SLUGS,
} from "../locations/bangladeshLocations.js";
import {
  CLINIC_ADDRESS_MAX_LENGTH,
  CLINIC_AMENITIES_MAX_COUNT,
  CLINIC_AMENITY_MAX_LENGTH,
  CLINIC_CITY_MAX_LENGTH,
  CLINIC_DESCRIPTION_MAX_LENGTH,
  CLINIC_IMAGE_URL_MAX_LENGTH,
  CLINIC_NAME_MAX_LENGTH,
  CLINIC_SLUG_MAX_LENGTH,
  CLINIC_UPAZILA_MAX_LENGTH,
} from "../models/Clinic.model.js";
import { SLUG_PATTERN } from "../models/shared/slug.js";
import { objectIdSchema } from "./auth.schemas.js";

export const CLINIC_LIST_LIMIT_DEFAULT = 20;
export const CLINIC_LIST_LIMIT_MAX = 100;
export const CLINIC_SEARCH_MAX_LENGTH = 100;
export const CLINIC_REASON_MAX_LENGTH = 500;

const clinicNameSchema = z
  .string()
  .trim()
  .min(1, "Clinic name is required.")
  .max(
    CLINIC_NAME_MAX_LENGTH,
    `Clinic name must be at most ${CLINIC_NAME_MAX_LENGTH} characters.`,
  );

const clinicSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "Clinic slug is required.")
  .max(
    CLINIC_SLUG_MAX_LENGTH,
    `Clinic slug must be at most ${CLINIC_SLUG_MAX_LENGTH} characters.`,
  )
  .regex(
    SLUG_PATTERN,
    "Clinic slug must be lowercase kebab-case (letters, digits, single hyphens).",
  );

const clinicDescriptionSchema = z
  .string()
  .trim()
  .min(1, "Description must not be empty.")
  .max(
    CLINIC_DESCRIPTION_MAX_LENGTH,
    `Description must be at most ${CLINIC_DESCRIPTION_MAX_LENGTH} characters.`,
  );

const clinicAddressSchema = z
  .string()
  .trim()
  .min(1, "Clinic address is required.")
  .max(
    CLINIC_ADDRESS_MAX_LENGTH,
    `Clinic address must be at most ${CLINIC_ADDRESS_MAX_LENGTH} characters.`,
  );

const clinicCitySchema = z
  .string()
  .trim()
  .min(1, "City is required.")
  .max(
    CLINIC_CITY_MAX_LENGTH,
    `City must be at most ${CLINIC_CITY_MAX_LENGTH} characters.`,
  );
const clinicUpazilaSchema = z
  .string()
  .trim()
  .min(1)
  .max(CLINIC_UPAZILA_MAX_LENGTH);

const clinicDivisionSchema = z.enum([...DIVISION_SLUGS]);
const clinicDistrictSchema = z.enum([...DISTRICT_SLUGS]);

const clinicLocationSchema = z
  .object({
    type: z.literal("Point"),
    coordinates: z.tuple([
      z.number().min(-180).max(180),
      z.number().min(-90).max(90),
    ]),
  })
  .strict();

const clinicImageUrlSchema = z
  .string()
  .trim()
  .max(
    CLINIC_IMAGE_URL_MAX_LENGTH,
    `Image URL must be at most ${CLINIC_IMAGE_URL_MAX_LENGTH} characters.`,
  )
  .refine((value) => /^https?:\/\/\S+$/i.test(value), "Image URL must be an http(s) URL.");

const clinicDepartmentIdsSchema = z
  .array(objectIdSchema)
  .max(50, "At most 50 departments may be associated.")
  .refine(
    (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
    "Department references must be unique.",
  );

const clinicAmenitiesSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "An amenity must not be empty.")
      .max(
        CLINIC_AMENITY_MAX_LENGTH,
        `An amenity must be at most ${CLINIC_AMENITY_MAX_LENGTH} characters.`,
      ),
  )
  .max(
    CLINIC_AMENITIES_MAX_COUNT,
    `At most ${CLINIC_AMENITIES_MAX_COUNT} amenities are allowed.`,
  )
  .refine(
    (values) => new Set(values).size === values.length,
    "Amenities must not contain duplicates.",
  );

function addLocationPairIssue(
  value: {
    division?: string | null;
    district?: string | null;
  },
  context: z.RefinementCtx,
): void {
  const hasDivision = value.division !== undefined;
  const hasDistrict = value.district !== undefined;
  if (hasDivision !== hasDistrict) {
    context.addIssue({
      code: "custom",
      path: [hasDivision ? "district" : "division"],
      message: "division and district must be provided together.",
    });
    return;
  }
  if (
    typeof value.division === "string" &&
    typeof value.district === "string" &&
    !districtBelongsToDivision(value.district, value.division)
  ) {
    context.addIssue({
      code: "custom",
      path: ["district"],
      message: "district must belong to the selected division.",
    });
  }
}

function addLocationMembershipIssue(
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

export const clinicCreateSchema = z
  .object({
    name: clinicNameSchema,
    slug: clinicSlugSchema.optional(),
    description: clinicDescriptionSchema.optional(),
    address: clinicAddressSchema,
    city: clinicCitySchema,
    upazila: clinicUpazilaSchema.optional(),
    division: clinicDivisionSchema.optional(),
    district: clinicDistrictSchema.optional(),
    location: clinicLocationSchema,
    imageUrl: clinicImageUrlSchema.optional(),
    departmentIds: clinicDepartmentIdsSchema.optional(),
    amenities: clinicAmenitiesSchema.optional(),
  })
  .strict()
  .superRefine(addLocationPairIssue);

export const clinicUpdateSchema = z
  .object({
    name: clinicNameSchema.optional(),
    slug: clinicSlugSchema.optional(),
    description: clinicDescriptionSchema.nullable().optional(),
    address: clinicAddressSchema.optional(),
    city: clinicCitySchema.optional(),
    upazila: clinicUpazilaSchema.nullable().optional(),
    division: clinicDivisionSchema.nullable().optional(),
    district: clinicDistrictSchema.nullable().optional(),
    location: clinicLocationSchema.optional(),
    imageUrl: clinicImageUrlSchema.nullable().optional(),
    departmentIds: clinicDepartmentIdsSchema.optional(),
    amenities: clinicAmenitiesSchema.optional(),
  })
  .strict()
  .superRefine(addLocationPairIssue)
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one clinic field must be provided.",
  );

export const clinicVerificationSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, "Reason must not be empty.")
      .max(
        CLINIC_REASON_MAX_LENGTH,
        `Reason must be at most ${CLINIC_REASON_MAX_LENGTH} characters.`,
      )
      .optional(),
  })
  .strict()
  .default({});

export const clinicIdParamSchema = objectIdSchema;

export const adminClinicListQuerySchema = z
  .object({
    q: z
      .string()
      .trim()
      .min(1, "q must not be empty.")
      .max(
        CLINIC_SEARCH_MAX_LENGTH,
        `q must be at most ${CLINIC_SEARCH_MAX_LENGTH} characters.`,
      )
      .optional(),
    division: clinicDivisionSchema.optional(),
    district: clinicDistrictSchema.optional(),
    city: clinicCitySchema.optional(),
    verificationStatus: z.enum(["pending", "verified", "rejected"]).optional(),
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
      .default(String(CLINIC_LIST_LIMIT_DEFAULT))
      .transform((value) => Number(value))
      .pipe(
        z
          .number()
          .int()
          .min(1, "limit must be at least 1.")
          .max(
            CLINIC_LIST_LIMIT_MAX,
            `limit must not exceed ${CLINIC_LIST_LIMIT_MAX}.`,
          ),
      ),
  })
  .strict()
  .superRefine(addLocationMembershipIssue);

export type ClinicCreateInput = z.infer<typeof clinicCreateSchema>;
export type ClinicUpdateInput = z.infer<typeof clinicUpdateSchema>;
export type ClinicVerificationInput = z.infer<typeof clinicVerificationSchema>;
export type AdminClinicListQuery = z.infer<typeof adminClinicListQuerySchema>;
