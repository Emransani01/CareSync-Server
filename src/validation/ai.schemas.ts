import { z } from "zod";

import {
  AI_CONVERSATION_TITLE_MAX_LENGTH,
  AI_MESSAGE_CONTENT_MAX_LENGTH,
} from "../models/AIConversation.model.js";
import { objectIdSchema } from "./auth.schemas.js";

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

export const aiConversationCreateSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "title must not be empty.")
      .max(
        AI_CONVERSATION_TITLE_MAX_LENGTH,
        `title must not exceed ${AI_CONVERSATION_TITLE_MAX_LENGTH} characters.`,
      )
      .optional(),
  })
  .strict();

export const aiMessageCreateSchema = z
  .object({
    content: z
      .string()
      .trim()
      .min(1, "content must not be empty.")
      .max(
        AI_MESSAGE_CONTENT_MAX_LENGTH,
        `content must not exceed ${AI_MESSAGE_CONTENT_MAX_LENGTH} characters.`,
      ),
  })
  .strict();

export const aiConversationListQuerySchema = z
  .object({
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const aiConversationIdParamSchema = objectIdSchema;
