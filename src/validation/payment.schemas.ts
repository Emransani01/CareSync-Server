import { z } from "zod";

import { PAYMENT_STATUSES } from "../models/shared/enums.js";
import { isValidDateKey } from "../scheduling/time.js";
import { idempotencyKeySchema } from "./appointment.schemas.js";
import { objectIdSchema } from "./auth.schemas.js";

export const paymentInitiateSchema = z
  .object({
    appointmentId: objectIdSchema,
    idempotencyKey: idempotencyKeySchema.optional(),
  })
  .strict();

export type PaymentInitiateInput = z.infer<typeof paymentInitiateSchema>;

const calendarDateQuerySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must use YYYY-MM-DD format.")
  .refine(isValidDateKey, "Date must be a valid calendar date.");

const transactionPageSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "page must be a positive integer.")
  .default("1")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER));

const transactionLimitSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "limit must be a positive integer.")
  .default("20")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(100));

/**
 * Admin transaction audit query. `from` and `to` are inclusive calendar dates
 * interpreted in the platform scheduling timezone (Asia/Dhaka) and applied to
 * payment `createdAt`.
 */
export const adminTransactionListQuerySchema = z
  .object({
    status: z.enum(PAYMENT_STATUSES).optional(),
    from: calendarDateQuerySchema.optional(),
    to: calendarDateQuerySchema.optional(),
    page: transactionPageSchema,
    limit: transactionLimitSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.from !== undefined &&
      value.to !== undefined &&
      value.from > value.to
    ) {
      context.addIssue({
        code: "custom",
        path: ["to"],
        message: "to must be on or after from.",
      });
    }
  });

export type AdminTransactionListQuery = z.infer<
  typeof adminTransactionListQuerySchema
>;

const patientPaymentLimitSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "limit must be a positive integer.")
  .default("10")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(100));

/**
 * Patient-owned payment history query. Identity is always derived from the
 * authenticated patient, so a `patientId` query parameter is rejected by the
 * strict schema rather than trusted.
 */
export const patientPaymentListQuerySchema = z
  .object({
    page: transactionPageSchema,
    limit: patientPaymentLimitSchema,
  })
  .strict();

export type PatientPaymentListQuery = z.infer<
  typeof patientPaymentListQuerySchema
>;
