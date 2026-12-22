import { z } from "zod";

import {
  VERIFICATION_DOCUMENT_DESCRIPTION_MAX_LENGTH,
  VERIFICATION_DOCUMENT_FILE_NAME_MAX_LENGTH,
  VERIFICATION_DOCUMENT_TITLE_MAX_LENGTH,
} from "../models/VerificationDocument.model.js";
import { VERIFICATION_DOCUMENT_TYPES } from "../models/shared/enums.js";
import { objectIdSchema } from "./auth.schemas.js";

export const VERIFICATION_DOCUMENT_MAX_BYTES = 2 * 1024 * 1024;
export const VERIFICATION_DOCUMENT_MAX_BASE64_LENGTH =
  Math.ceil(VERIFICATION_DOCUMENT_MAX_BYTES / 3) * 4 + 4;

export const ALLOWED_VERIFICATION_DOCUMENT_MIME_TYPES = [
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

// Linear-time shape check; canonical base64 is verified after decoding.
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/;

const safeFileNameSchema = z
  .string()
  .trim()
  .min(1, "fileName must not be empty.")
  .max(
    VERIFICATION_DOCUMENT_FILE_NAME_MAX_LENGTH,
    `fileName must not exceed ${VERIFICATION_DOCUMENT_FILE_NAME_MAX_LENGTH} characters.`,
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

export const verificationDocumentCreateSchema = z
  .object({
    documentType: z.enum(VERIFICATION_DOCUMENT_TYPES),
    title: z
      .string()
      .trim()
      .min(1, "title must not be empty.")
      .max(
        VERIFICATION_DOCUMENT_TITLE_MAX_LENGTH,
        `title must not exceed ${VERIFICATION_DOCUMENT_TITLE_MAX_LENGTH} characters.`,
      ),
    description: z
      .string()
      .trim()
      .min(1, "description must not be empty.")
      .max(
        VERIFICATION_DOCUMENT_DESCRIPTION_MAX_LENGTH,
        `description must not exceed ${VERIFICATION_DOCUMENT_DESCRIPTION_MAX_LENGTH} characters.`,
      )
      .optional(),
    fileName: safeFileNameSchema,
    mimeType: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(ALLOWED_VERIFICATION_DOCUMENT_MIME_TYPES)),
    contentBase64: z
      .string()
      .min(1, "contentBase64 must not be empty.")
      .max(
        VERIFICATION_DOCUMENT_MAX_BASE64_LENGTH,
        "Document exceeds the maximum upload size.",
      )
      .regex(base64Pattern, "contentBase64 must be valid base64.")
      .refine(
        (value) => value.length % 4 === 0,
        "contentBase64 must be valid base64.",
      ),
  })
  .strict();

export const verificationDocumentListQuerySchema = z
  .object({
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const verificationDocumentIdParamSchema = objectIdSchema;

export type VerificationDocumentCreateInput = z.infer<
  typeof verificationDocumentCreateSchema
>;
export type VerificationDocumentListQuery = z.infer<
  typeof verificationDocumentListQuerySchema
>;
