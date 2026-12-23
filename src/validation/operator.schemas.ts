import { z } from "zod";

import {
  OPERATOR_BIO_MAX_LENGTH,
  OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT,
  OPERATOR_EXPERIENCE_YEARS_MAX,
  OPERATOR_QUALIFICATIONS_MAX_COUNT,
  OPERATOR_QUALIFICATION_MAX_LENGTH,
  OPERATOR_PROFESSIONAL_TITLE_MAX_LENGTH,
  OPERATOR_SPECIALTIES_MAX_COUNT,
  OPERATOR_PROFILE_SOURCE_CLAIM_KEY_MAX_LENGTH,
  OPERATOR_PROFILE_SOURCE_LOCATOR_MAX_LENGTH,
  OPERATOR_PROFILE_SOURCE_URL_MAX_LENGTH,
  PROFILE_PROVENANCE_REVIEW_REASON_MAX_LENGTH,
  DOCTOR_DIRECTORY_REVIEW_REASON_MAX_LENGTH,
} from "../models/OperatorProfile.model.js";
import {
  BMDC_CONFIRMATION_STATUSES,
  PROFILE_PROVENANCE_FIELDS,
  PROFILE_PROVENANCE_SOURCE_TYPES,
  PROFILE_PROVENANCE_REVIEW_STATUSES,
  VERIFICATION_STATUSES,
} from "../models/shared/enums.js";
import { objectIdSchema, personNameSchema } from "./auth.schemas.js";
import { avatarUrlSchema, phoneSchema } from "./profileFields.js";

export { OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT };

export const OPERATOR_PROFILE_UPDATE_FIELDS = [
  "name",
  "phone",
  "avatarUrl",
  "bio",
  "qualifications",
  "experienceYears",
  "departmentId",
  "professionalTitle",
  "specialtyDepartmentIds",
] as const;

const bioSchema = z
  .string()
  .trim()
  .max(
    OPERATOR_BIO_MAX_LENGTH,
    `Bio must be at most ${OPERATOR_BIO_MAX_LENGTH} characters.`,
  );

const qualificationsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "A qualification must not be empty.")
      .max(
        OPERATOR_QUALIFICATION_MAX_LENGTH,
        `A qualification must be at most ${OPERATOR_QUALIFICATION_MAX_LENGTH} characters.`,
      ),
  )
  .max(
    OPERATOR_QUALIFICATIONS_MAX_COUNT,
    `At most ${OPERATOR_QUALIFICATIONS_MAX_COUNT} qualifications are allowed.`,
  )
  .refine(
    (value) => new Set(value).size === value.length,
    "Qualifications must not contain duplicates.",
  );

const professionalTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(OPERATOR_PROFESSIONAL_TITLE_MAX_LENGTH);

const specialtyDepartmentIdsSchema = z
  .array(objectIdSchema)
  .max(OPERATOR_SPECIALTIES_MAX_COUNT)
  .refine(
    (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
    "Specialty department references must not contain duplicates.",
  );

const experienceYearsSchema = z
  .number()
  .int("Experience years must be an integer.")
  .min(0, "Experience years must not be negative.")
  .max(
    OPERATOR_EXPERIENCE_YEARS_MAX,
    `Experience years must be at most ${OPERATOR_EXPERIENCE_YEARS_MAX}.`,
  );

/**
 * Operator self-service profile update. Only approved personal and
 * professional fields are accepted; admin-controlled fields (role,
 * verification, suspension, license number, clinic associations, documents)
 * are rejected by `.strict()`. `null` explicitly clears an optional field.
 */
export const operatorProfileUpdateSchema = z
  .object({
    name: personNameSchema.optional(),
    phone: phoneSchema.nullable().optional(),
    avatarUrl: avatarUrlSchema.nullable().optional(),
    bio: bioSchema.nullable().optional(),
    qualifications: qualificationsSchema.optional(),
    experienceYears: experienceYearsSchema.nullable().optional(),
    departmentId: objectIdSchema.optional(),
    professionalTitle: professionalTitleSchema.nullable().optional(),
    specialtyDepartmentIds: specialtyDepartmentIdsSchema.optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one profile field must be provided.",
  );

export const operatorProfileMeParamSchema = objectIdSchema;

export const clinicAssociationParamsSchema = z
  .object({
    operatorId: objectIdSchema,
    clinicId: objectIdSchema,
  })
  .strict();

export const operatorIdParamSchema = objectIdSchema;

const httpsSourceUrlSchema = z
  .string()
  .trim()
  .url()
  .max(OPERATOR_PROFILE_SOURCE_URL_MAX_LENGTH)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  }, "Source URLs must use HTTPS and must not contain embedded credentials.");

export const addOperatorProfileProvenanceSchema = z
  .object({
    field: z.enum(PROFILE_PROVENANCE_FIELDS),
    claimKey: z
      .string()
      .trim()
      .min(1)
      .max(OPERATOR_PROFILE_SOURCE_CLAIM_KEY_MAX_LENGTH),
    sourceType: z.enum(PROFILE_PROVENANCE_SOURCE_TYPES),
    sourceUrl: httpsSourceUrlSchema,
    checkedAt: z.iso.datetime({ offset: true }),
    pageLocator: z
      .string()
      .trim()
      .min(1)
      .max(OPERATOR_PROFILE_SOURCE_LOCATOR_MAX_LENGTH),
  })
  .strict();

const provenanceDecisionReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(PROFILE_PROVENANCE_REVIEW_REASON_MAX_LENGTH);

export const profileProvenanceDecisionSchema = z
  .object({
    decision: z.enum(["accepted", "rejected", "conflict", "stale"]),
    reason: provenanceDecisionReasonSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.decision !== "accepted" && value.reason === undefined) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "A reason is required for a non-acceptance source decision.",
      });
    }
  });

export const directoryReviewDecisionSchema = z
  .object({
    decision: z.enum(["approved", "rejected"]),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(DOCTOR_DIRECTORY_REVIEW_REASON_MAX_LENGTH),
    duplicateCheckCompleted: z.boolean().default(false),
  })
  .strict();

export const verificationDecisionSchema = z
  .object({
    decision: z.enum(["verified", "rejected"]),
    reason: z
      .string()
      .trim()
      .min(1, "A reason is required for a verification decision.")
      .max(500, "Reason must be at most 500 characters.")
      .optional(),
    verificationDocumentIds: z
      .array(objectIdSchema)
      .max(50, "At most 50 verification documents may be referenced.")
      .refine(
        (ids) =>
          new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
        "Verification document references must be unique.",
      )
      .default([]),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.decision === "rejected" &&
      value.reason === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "A reason is required when rejecting verification.",
      });
    }
  });

export const accountActionSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, "A reason is required.")
      .max(500, "Reason must be at most 500 characters.")
      .optional(),
  })
  .strict()
  .default({});

export const operatorListQuerySchema = z
  .object({
    verificationStatus: z.enum(VERIFICATION_STATUSES).optional(),
    bmdcConfirmationStatus: z.enum(BMDC_CONFIRMATION_STATUSES).optional(),
    accountStatus: z.enum(["active", "suspended"]).optional(),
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
      .default("10")
      .transform((value) => Number(value))
      .pipe(
        z
          .number()
          .int()
          .min(1, "limit must be at least 1.")
          .max(50, "limit must not exceed 50."),
      ),
  })
  .strict();

export type OperatorProfileUpdateInput = z.infer<
  typeof operatorProfileUpdateSchema
>;
export type VerificationDecisionInput = z.infer<
  typeof verificationDecisionSchema
>;
export type AddOperatorProfileProvenanceInput = z.infer<
  typeof addOperatorProfileProvenanceSchema
>;
export type ProfileProvenanceDecisionInput = z.infer<
  typeof profileProvenanceDecisionSchema
>;
export type DirectoryReviewDecisionInput = z.infer<
  typeof directoryReviewDecisionSchema
>;
export type AccountActionInput = z.infer<typeof accountActionSchema>;
export type OperatorListQuery = z.infer<typeof operatorListQuerySchema>;
