import { z } from "zod";

import {
  BMDC_EVIDENCE_SOURCES,
  BMDC_EVIDENCE_TYPES,
} from "../models/shared/enums.js";
import {
  BMDC_REGISTRATION_INPUT_PATTERN,
  BMDC_REGISTRATION_NUMBER_ORIGINAL_MAX_LENGTH,
  BMDC_REVIEW_REASON_MAX_LENGTH,
  isAuthoritativeBmdcEvidenceSource,
  isAuthoritativeBmdcEvidenceType,
} from "../operators/bmdcRegistration.js";
import { objectIdSchema } from "./auth.schemas.js";

/**
 * Doctor-submitted BM&DC registration number. Normalization happens in the
 * service; the exact original string is preserved separately for audit.
 * No other personal BM&DC details (NID, date of birth, etc.) are accepted.
 */
export const bmdcRegistrationSubmitSchema = z
  .object({
    registrationNumber: z
      .string()
      .trim()
      .min(
        4,
        "BM&DC registration number must be at least 4 characters.",
      )
      .max(
        BMDC_REGISTRATION_NUMBER_ORIGINAL_MAX_LENGTH,
        `BM&DC registration number must be at most ${BMDC_REGISTRATION_NUMBER_ORIGINAL_MAX_LENGTH} characters.`,
      )
      .regex(
        BMDC_REGISTRATION_INPUT_PATTERN,
        "Use letters, digits, spaces, hyphens, slashes, dots, or underscores only, starting and ending with a letter or digit.",
      ),
  })
  .strict();

const bmdcReasonSchema = z
  .string()
  .trim()
  .min(1, "A reason is required.")
  .max(
    BMDC_REVIEW_REASON_MAX_LENGTH,
    `Reason must be at most ${BMDC_REVIEW_REASON_MAX_LENGTH} characters.`,
  );

/**
 * Admin BM&DC evidence review decision. Authoritative confirmation requires
 * an authoritative BM&DC evidence source/type, reviewed private documents,
 * and explicit admin attestation that the authoritative evidence was inspected.
 */
export const bmdcDecisionSchema = z
  .object({
    decision: z.enum([
      "internally_reviewed",
      "officially_confirmed",
      "rejected",
    ]),
    evidenceSource: z.enum(BMDC_EVIDENCE_SOURCES),
    evidenceType: z.enum(BMDC_EVIDENCE_TYPES),
    verificationDocumentIds: z
      .array(objectIdSchema)
      .min(1, "Select at least one private verification document to review.")
      .max(50, "At most 50 verification documents may be referenced.")
      .refine(
        (ids) =>
          new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
        "Verification document references must be unique.",
      ),
    reason: bmdcReasonSchema.optional(),
    authoritativeEvidenceReviewed: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.decision === "rejected" && value.reason === undefined) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "A reason is required when rejecting BM&DC evidence.",
      });
    }
    if (value.decision === "officially_confirmed") {
      if (!isAuthoritativeBmdcEvidenceSource(value.evidenceSource)) {
        context.addIssue({
          code: "custom",
          path: ["evidenceSource"],
          message:
            "Authoritative BM&DC evidence source is required for official confirmation.",
        });
      }
      if (!isAuthoritativeBmdcEvidenceType(value.evidenceType)) {
        context.addIssue({
          code: "custom",
          path: ["evidenceType"],
          message:
            "Authoritative BM&DC evidence type is required for official confirmation.",
        });
      }
      if (value.authoritativeEvidenceReviewed !== true) {
        context.addIssue({
          code: "custom",
          path: ["authoritativeEvidenceReviewed"],
          message:
            "Confirm that authoritative BM&DC evidence was inspected before recording official confirmation.",
        });
      }
    } else if (value.authoritativeEvidenceReviewed === true) {
      context.addIssue({
        code: "custom",
        path: ["authoritativeEvidenceReviewed"],
        message:
          "Authoritative evidence attestation applies only to official confirmation.",
      });
    }
  });

export const bmdcConfirmationIdParamSchema = objectIdSchema;

export type BmdcRegistrationSubmitInput = z.infer<
  typeof bmdcRegistrationSubmitSchema
>;
export type BmdcDecisionInput = z.infer<typeof bmdcDecisionSchema>;
