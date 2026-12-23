import { z } from "zod";

import { REFUND_NOTES_MAX_LENGTH, REFUND_REASON_MAX_LENGTH } from "../models/Refund.model.js";
import { idempotencyKeySchema } from "./appointment.schemas.js";
import { objectIdSchema } from "./auth.schemas.js";

export const refundCreateSchema = z
  .object({
    paymentId: objectIdSchema,
    amountPoisha: z
      .number()
      .int("amountPoisha must be an integer.")
      .min(1, "amountPoisha must be at least 1.")
      .max(Number.MAX_SAFE_INTEGER, "amountPoisha is too large."),
    reason: z
      .string()
      .trim()
      .min(1, "reason must not be empty.")
      .max(
        REFUND_REASON_MAX_LENGTH,
        `reason must not exceed ${REFUND_REASON_MAX_LENGTH} characters.`,
      )
      .optional(),
    notes: z
      .string()
      .trim()
      .min(1, "notes must not be empty.")
      .max(
        REFUND_NOTES_MAX_LENGTH,
        `notes must not exceed ${REFUND_NOTES_MAX_LENGTH} characters.`,
      )
      .optional(),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

export type RefundCreateInput = z.infer<typeof refundCreateSchema>;
