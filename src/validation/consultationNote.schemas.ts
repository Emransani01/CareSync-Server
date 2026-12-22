import { z } from "zod";

import { CONSULTATION_NOTE_CONTENT_MAX_LENGTH } from "../models/ConsultationNote.model.js";
import { objectIdSchema } from "./auth.schemas.js";

const contentSchema = z
  .string()
  .trim()
  .min(1, "content must not be empty.")
  .max(
    CONSULTATION_NOTE_CONTENT_MAX_LENGTH,
    `content must not exceed ${CONSULTATION_NOTE_CONTENT_MAX_LENGTH} characters.`,
  );

export const consultationNoteWriteSchema = z
  .object({
    content: contentSchema,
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

export const consultationNoteListQuerySchema = z
  .object({
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const operatorConsultationNoteListQuerySchema = z
  .object({
    appointmentId: objectIdSchema.optional(),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const consultationNoteIdParamSchema = objectIdSchema;

export type ConsultationNoteWriteInput = z.infer<
  typeof consultationNoteWriteSchema
>;
export type ConsultationNoteListQuery = z.infer<
  typeof consultationNoteListQuerySchema
>;
export type OperatorConsultationNoteListQuery = z.infer<
  typeof operatorConsultationNoteListQuerySchema
>;
