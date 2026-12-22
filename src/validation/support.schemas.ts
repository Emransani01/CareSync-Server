import { z } from "zod";

import {
  SUPPORT_MESSAGE_CONTENT_MAX_LENGTH,
  SUPPORT_TICKET_CATEGORY_MAX_LENGTH,
  SUPPORT_TICKET_SUBJECT_MAX_LENGTH,
} from "../models/SupportTicket.model.js";
import {
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_STATUSES,
} from "../models/shared/enums.js";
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

export const supportTicketListQuerySchema = z
  .object({
    status: z.enum(SUPPORT_TICKET_STATUSES).optional(),
    priority: z.enum(SUPPORT_TICKET_PRIORITIES).optional(),
    assignedTo: objectIdSchema.optional(),
    userId: objectIdSchema.optional(),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const supportTicketCreateSchema = z
  .object({
    subject: z
      .string()
      .trim()
      .min(1, "subject must not be empty.")
      .max(
        SUPPORT_TICKET_SUBJECT_MAX_LENGTH,
        `subject must not exceed ${SUPPORT_TICKET_SUBJECT_MAX_LENGTH} characters.`,
      ),
    category: z
      .string()
      .trim()
      .min(1, "category must not be empty.")
      .max(
        SUPPORT_TICKET_CATEGORY_MAX_LENGTH,
        `category must not exceed ${SUPPORT_TICKET_CATEGORY_MAX_LENGTH} characters.`,
      )
      .optional(),
    message: z
      .string()
      .trim()
      .min(1, "message must not be empty.")
      .max(
        SUPPORT_MESSAGE_CONTENT_MAX_LENGTH,
        `message must not exceed ${SUPPORT_MESSAGE_CONTENT_MAX_LENGTH} characters.`,
      ),
  })
  .strict();

export const supportMessageCreateSchema = z
  .object({
    content: z
      .string()
      .trim()
      .min(1, "content must not be empty.")
      .max(
        SUPPORT_MESSAGE_CONTENT_MAX_LENGTH,
        `content must not exceed ${SUPPORT_MESSAGE_CONTENT_MAX_LENGTH} characters.`,
      ),
  })
  .strict();

export const supportAdminUpdateSchema = z
  .object({
    status: z.enum(SUPPORT_TICKET_STATUSES).optional(),
    priority: z.enum(SUPPORT_TICKET_PRIORITIES).optional(),
    assignedTo: objectIdSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.status !== undefined ||
      value.priority !== undefined ||
      value.assignedTo !== undefined,
    { message: "At least one support ticket field must be provided." },
  );

export const supportTicketIdParamSchema = objectIdSchema;

export type SupportTicketListQuery = z.infer<
  typeof supportTicketListQuerySchema
>;
export type SupportTicketCreateInput = z.infer<
  typeof supportTicketCreateSchema
>;
export type SupportMessageCreateInput = z.infer<
  typeof supportMessageCreateSchema
>;
export type SupportAdminUpdateInput = z.infer<typeof supportAdminUpdateSchema>;
