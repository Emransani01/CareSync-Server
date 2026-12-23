import { z } from "zod";

import {
  PAYMENT_RECOVERY_REASONS,
  PAYMENT_RECOVERY_STATUSES,
} from "../models/PaymentRecovery.model.js";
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
  .default("20")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(100));

export const paymentRecoveryListQuerySchema = z
  .object({
    status: z.enum(PAYMENT_RECOVERY_STATUSES).optional(),
    reason: z.enum(PAYMENT_RECOVERY_REASONS).optional(),
    paymentId: objectIdSchema.optional(),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict();

export const paymentRecoveryIdParamSchema = objectIdSchema;

export const paymentRecoveryResolveSchema = z
  .object({
    status: z.enum(["resolved", "ignored"]),
    note: z
      .string()
      .trim()
      .min(1, "A resolution note is required.")
      .max(500, "Resolution note must be at most 500 characters."),
    /**
     * Explicit acknowledgement of the linked payment and amount. Required for
     * every payment-linked recovery.
     */
    acknowledge: z
      .object({
        paymentId: objectIdSchema,
        amountPoisha: z
          .number()
          .int()
          .min(0, "Acknowledged amount must not be negative."),
      })
      .strict()
      .optional(),
    /**
     * Explicit manual override when the linked payment is not financially
     * resolved (for example after a reviewed Stripe-side refund).
     */
    overrideUnresolved: z.boolean().optional(),
  })
  .strict();

export const paymentReconcileParamSchema = objectIdSchema;

export type PaymentRecoveryListQuery = z.infer<
  typeof paymentRecoveryListQuerySchema
>;
export type PaymentRecoveryResolveInput = z.infer<
  typeof paymentRecoveryResolveSchema
>;
