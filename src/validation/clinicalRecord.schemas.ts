import { z } from "zod";

import {
  CLINICAL_RECORD_DESCRIPTION_MAX_LENGTH,
  CLINICAL_RECORD_SYMPTOM_MAX_LENGTH,
  CLINICAL_RECORD_SYMPTOMS_MAX_COUNT,
  CLINICAL_RECORD_TITLE_MAX_LENGTH,
} from "../models/ClinicalRecord.model.js";
import {
  CLINICAL_RECORD_TYPES,
  SYMPTOM_SEVERITIES,
} from "../models/shared/enums.js";
import { objectIdSchema } from "./auth.schemas.js";
import { isoInstantSchema } from "./scheduling.schemas.js";

const symptomSchema = z
  .string()
  .trim()
  .min(1, "A symptom must not be empty.")
  .max(
    CLINICAL_RECORD_SYMPTOM_MAX_LENGTH,
    `A symptom must be at most ${CLINICAL_RECORD_SYMPTOM_MAX_LENGTH} characters.`,
  );

export const clinicalRecordCreateSchema = z
  .object({
    recordType: z.enum(CLINICAL_RECORD_TYPES),
    title: z
      .string()
      .trim()
      .min(1, "title must not be empty.")
      .max(
        CLINICAL_RECORD_TITLE_MAX_LENGTH,
        `title must not exceed ${CLINICAL_RECORD_TITLE_MAX_LENGTH} characters.`,
      ),
    description: z
      .string()
      .trim()
      .min(1, "description must not be empty.")
      .max(
        CLINICAL_RECORD_DESCRIPTION_MAX_LENGTH,
        `description must not exceed ${CLINICAL_RECORD_DESCRIPTION_MAX_LENGTH} characters.`,
      )
      .optional(),
    symptoms: z
      .array(symptomSchema)
      .max(
        CLINICAL_RECORD_SYMPTOMS_MAX_COUNT,
        `At most ${CLINICAL_RECORD_SYMPTOMS_MAX_COUNT} symptoms are allowed.`,
      )
      .refine(
        (value) =>
          new Set(value.map((item) => item.toLowerCase())).size ===
          value.length,
        "Symptoms must not contain duplicates.",
      )
      .default([]),
    severity: z.enum(SYMPTOM_SEVERITIES).optional(),
    onsetAt: isoInstantSchema.optional(),
    appointmentId: objectIdSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.recordType === "symptom_log" && value.symptoms.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["symptoms"],
        message: "At least one symptom is required for a symptom log.",
      });
    }
    if (value.severity !== undefined && value.recordType !== "symptom_log") {
      context.addIssue({
        code: "custom",
        path: ["severity"],
        message: "severity is only valid for a symptom log.",
      });
    }
  });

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
  .pipe(z.number().int().min(1).max(50));

export const clinicalRecordListQuerySchema = z
  .object({
    recordType: z.enum(CLINICAL_RECORD_TYPES).optional(),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const clinicalRecordIdParamSchema = objectIdSchema;
export const clinicalPatientParamSchema = objectIdSchema;

export type ClinicalRecordCreateInput = z.infer<
  typeof clinicalRecordCreateSchema
>;
export type ClinicalRecordListQuery = z.infer<
  typeof clinicalRecordListQuerySchema
>;
