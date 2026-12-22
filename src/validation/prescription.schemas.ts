import { z } from "zod";

import {
  PRESCRIPTION_ADVICE_MAX_LENGTH,
  PRESCRIPTION_DIAGNOSIS_MAX_LENGTH,
  PRESCRIPTION_MEDICATIONS_MAX_COUNT,
  PRESCRIPTION_MEDICATION_DOSAGE_MAX_LENGTH,
  PRESCRIPTION_MEDICATION_DURATION_MAX_LENGTH,
  PRESCRIPTION_MEDICATION_FREQUENCY_MAX_LENGTH,
  PRESCRIPTION_MEDICATION_INSTRUCTIONS_MAX_LENGTH,
  PRESCRIPTION_MEDICATION_NAME_MAX_LENGTH,
} from "../models/Prescription.model.js";
import { objectIdSchema } from "./auth.schemas.js";
import { isoInstantSchema } from "./scheduling.schemas.js";

const prescriptionMedicationSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Medication name must not be empty.")
      .max(
        PRESCRIPTION_MEDICATION_NAME_MAX_LENGTH,
        `Medication name must be at most ${PRESCRIPTION_MEDICATION_NAME_MAX_LENGTH} characters.`,
      ),
    dosage: z
      .string()
      .trim()
      .min(1, "Dosage must not be empty.")
      .max(
        PRESCRIPTION_MEDICATION_DOSAGE_MAX_LENGTH,
        `Dosage must be at most ${PRESCRIPTION_MEDICATION_DOSAGE_MAX_LENGTH} characters.`,
      ),
    frequency: z
      .string()
      .trim()
      .min(1, "Frequency must not be empty.")
      .max(
        PRESCRIPTION_MEDICATION_FREQUENCY_MAX_LENGTH,
        `Frequency must be at most ${PRESCRIPTION_MEDICATION_FREQUENCY_MAX_LENGTH} characters.`,
      ),
    duration: z
      .string()
      .trim()
      .min(1, "Duration must not be empty.")
      .max(
        PRESCRIPTION_MEDICATION_DURATION_MAX_LENGTH,
        `Duration must be at most ${PRESCRIPTION_MEDICATION_DURATION_MAX_LENGTH} characters.`,
      )
      .optional(),
    instructions: z
      .string()
      .trim()
      .min(1, "Instructions must not be empty.")
      .max(
        PRESCRIPTION_MEDICATION_INSTRUCTIONS_MAX_LENGTH,
        `Instructions must be at most ${PRESCRIPTION_MEDICATION_INSTRUCTIONS_MAX_LENGTH} characters.`,
      )
      .optional(),
  })
  .strict();

export const prescriptionCreateSchema = z
  .object({
    diagnosis: z
      .string()
      .trim()
      .min(1, "Diagnosis must not be empty.")
      .max(
        PRESCRIPTION_DIAGNOSIS_MAX_LENGTH,
        `Diagnosis must be at most ${PRESCRIPTION_DIAGNOSIS_MAX_LENGTH} characters.`,
      )
      .optional(),
    medications: z
      .array(prescriptionMedicationSchema)
      .min(1, "At least one medication is required.")
      .max(
        PRESCRIPTION_MEDICATIONS_MAX_COUNT,
        `At most ${PRESCRIPTION_MEDICATIONS_MAX_COUNT} medications are allowed.`,
      ),
    advice: z
      .string()
      .trim()
      .min(1, "Advice must not be empty.")
      .max(
        PRESCRIPTION_ADVICE_MAX_LENGTH,
        `Advice must be at most ${PRESCRIPTION_ADVICE_MAX_LENGTH} characters.`,
      )
      .optional(),
    followUpAt: isoInstantSchema.optional(),
  })
  .strict();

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

export const prescriptionListQuerySchema = z
  .object({
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const operatorPrescriptionListQuerySchema = z
  .object({
    appointmentId: objectIdSchema.optional(),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const prescriptionIdParamSchema = objectIdSchema;

export type PrescriptionCreateInput = z.infer<typeof prescriptionCreateSchema>;
export type PrescriptionListQuery = z.infer<
  typeof prescriptionListQuerySchema
>;
export type OperatorPrescriptionListQuery = z.infer<
  typeof operatorPrescriptionListQuerySchema
>;
