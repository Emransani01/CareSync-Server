import { z } from "zod";

import {
  MEDICAL_DOCUMENT_DESCRIPTION_MAX_LENGTH,
  MEDICAL_DOCUMENT_FILE_NAME_MAX_LENGTH,
  MEDICAL_DOCUMENT_TITLE_MAX_LENGTH,
} from "../models/MedicalDocument.model.js";
import { MEDICAL_DOCUMENT_TYPES } from "../models/shared/enums.js";
import { objectIdSchema } from "./auth.schemas.js";

export const MEDICAL_DOCUMENT_MAX_BYTES = 2 * 1024 * 1024;
export const MEDICAL_DOCUMENT_MAX_BASE64_LENGTH =
  Math.ceil(MEDICAL_DOCUMENT_MAX_BYTES / 3) * 4 + 4;

export const ALLOWED_MEDICAL_DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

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
  .default("10")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(50));

const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const safeFileNameSchema = z
  .string()
  .trim()
  .min(1, "fileName must not be empty.")
  .max(
    MEDICAL_DOCUMENT_FILE_NAME_MAX_LENGTH,
    `fileName must not exceed ${MEDICAL_DOCUMENT_FILE_NAME_MAX_LENGTH} characters.`,
  )
  .refine((value) => {
    for (const character of value) {
      const code = character.codePointAt(0) ?? 0;
      if (
        character === "\\" ||
        character === "/" ||
        character === '"' ||
        code <= 0x1f ||
        code === 0x7f
      ) {
        return false;
      }
    }
    return true;
  }, "fileName contains unsupported characters.");

export const medicalDocumentCreateSchema = z
  .object({
    documentType: z.enum(MEDICAL_DOCUMENT_TYPES),
    title: z
      .string()
      .trim()
      .min(1, "title must not be empty.")
      .max(
        MEDICAL_DOCUMENT_TITLE_MAX_LENGTH,
        `title must not exceed ${MEDICAL_DOCUMENT_TITLE_MAX_LENGTH} characters.`,
      ),
    description: z
      .string()
      .trim()
      .min(1, "description must not be empty.")
      .max(
        MEDICAL_DOCUMENT_DESCRIPTION_MAX_LENGTH,
        `description must not exceed ${MEDICAL_DOCUMENT_DESCRIPTION_MAX_LENGTH} characters.`,
      )
      .optional(),
    appointmentId: objectIdSchema.optional(),
    fileName: safeFileNameSchema,
    mimeType: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(ALLOWED_MEDICAL_DOCUMENT_MIME_TYPES)),
    contentBase64: z
      .string()
      .min(1, "contentBase64 must not be empty.")
      .max(
        MEDICAL_DOCUMENT_MAX_BASE64_LENGTH,
        "Document exceeds the maximum upload size.",
      )
      .regex(base64Pattern, "contentBase64 must be valid base64."),
  })
  .strict();

export const medicalDocumentListQuerySchema = z
  .object({
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const medicalDocumentIdParamSchema = objectIdSchema;

export type MedicalDocumentCreateInput = z.infer<
  typeof medicalDocumentCreateSchema
>;
export type MedicalDocumentListQuery = z.infer<
  typeof medicalDocumentListQuerySchema
>;
