import { z } from "zod";

import { APPOINTMENT_CANCELLATION_REASON_MAX_LENGTH } from "../models/Appointment.model.js";
import { IDEMPOTENCY_KEY_MAX_LENGTH } from "../models/IdempotencyRecord.model.js";
import {
  APPOINTMENT_STATUSES,
  PAYMENT_METHODS,
} from "../models/shared/enums.js";
import { isValidDateKey } from "../scheduling/time.js";
import { objectIdSchema } from "./auth.schemas.js";
import { isoInstantSchema } from "./scheduling.schemas.js";

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1, "idempotencyKey must not be empty.")
  .max(IDEMPOTENCY_KEY_MAX_LENGTH, "idempotencyKey is too long.")
  .regex(
    /^[A-Za-z0-9._:-]+$/,
    "idempotencyKey may only contain letters, digits, dot, underscore, colon, and hyphen.",
  );

export const appointmentCreateSchema = z
  .object({
    slotId: objectIdSchema,
    paymentMethod: z.enum(PAYMENT_METHODS),
    idempotencyKey: idempotencyKeySchema.optional(),
  })
  .strict();

export const appointmentCancelSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, "reason must not be empty.")
      .max(
        APPOINTMENT_CANCELLATION_REASON_MAX_LENGTH,
        `reason must not exceed ${APPOINTMENT_CANCELLATION_REASON_MAX_LENGTH} characters.`,
      )
      .optional(),
  })
  .strict();

export const appointmentAttendanceSchema = z
  .object({
    attendance: z.enum(["present", "absent"]),
  })
  .strict();

export const appointmentRescheduleSchema = z
  .object({
    targetSlotId: objectIdSchema,
    idempotencyKey: idempotencyKeySchema.optional(),
  })
  .strict();

const pageSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "page must be a positive integer.")
  .default("1")
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1, "page must be at least 1."));

const limitSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "limit must be a positive integer.")
  .default("20")
  .transform((value) => Number(value))
  .pipe(
    z
      .number()
      .int()
      .min(1, "limit must be at least 1.")
      .max(50, "limit must not exceed 50."),
  );

const dateKeySchema = z
  .string()
  .trim()
  .refine(isValidDateKey, "date must be a valid YYYY-MM-DD calendar date.");

const appointmentListBase = {
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  date: dateKeySchema.optional(),
  from: isoInstantSchema.optional(),
  to: isoInstantSchema.optional(),
  page: pageSchema,
  limit: limitSchema,
  sort: z.enum(["asc", "desc"]).default("asc"),
};

function refineAppointmentRange(
  value: {
    date?: string;
    from?: Date;
    to?: Date;
  },
  context: z.RefinementCtx,
): void {
  if (value.date && (value.from || value.to)) {
    context.addIssue({
      code: "custom",
      path: ["date"],
      message: "date cannot be combined with from/to.",
    });
    return;
  }
  if (!(value.from instanceof Date) || !(value.to instanceof Date)) {
    return;
  }
  if (value.to.getTime() <= value.from.getTime()) {
    context.addIssue({
      code: "custom",
      path: ["to"],
      message: "to must be later than from.",
    });
    return;
  }
  const rangeDays =
    (value.to.getTime() - value.from.getTime()) / (24 * 60 * 60 * 1000);
  if (rangeDays > 366) {
    context.addIssue({
      code: "custom",
      path: ["to"],
      message: "The requested date range is too large.",
    });
  }
}

export const appointmentListQuerySchema = z
  .object(appointmentListBase)
  .strict()
  .superRefine(refineAppointmentRange);

export const operatorAppointmentListQuerySchema = z
  .object({
    ...appointmentListBase,
    patientId: objectIdSchema.optional(),
  })
  .strict()
  .superRefine(refineAppointmentRange);

export const operatorQueueQuerySchema = z
  .object({
    date: dateKeySchema.optional(),
  })
  .strict();

const adminLimitSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "limit must be a positive integer.")
  .default("20")
  .transform((value) => Number(value))
  .pipe(
    z
      .number()
      .int()
      .min(1, "limit must be at least 1.")
      .max(100, "limit must not exceed 100."),
  );

/**
 * Admin-only platform-wide appointment oversight query. Identity filters are
 * optional ObjectIds and all free-text query parameters are rejected by the
 * strict schema.
 */
export const adminAppointmentListQuerySchema = z
  .object({
    ...appointmentListBase,
    limit: adminLimitSchema,
    sort: z.enum(["asc", "desc"]).default("desc"),
    patientId: objectIdSchema.optional(),
    operatorId: objectIdSchema.optional(),
    clinicId: objectIdSchema.optional(),
    departmentId: objectIdSchema.optional(),
  })
  .strict()
  .superRefine(refineAppointmentRange);

export type AppointmentCreateInput = z.infer<typeof appointmentCreateSchema>;
export type AppointmentCancelInput = z.infer<typeof appointmentCancelSchema>;
export type AppointmentRescheduleInput = z.infer<
  typeof appointmentRescheduleSchema
>;
export type AppointmentListQuery = z.infer<typeof appointmentListQuerySchema>;
export type OperatorAppointmentListQuery = z.infer<
  typeof operatorAppointmentListQuerySchema
>;
export type AdminAppointmentListQuery = z.infer<
  typeof adminAppointmentListQuerySchema
>;
export type OperatorQueueQuery = z.infer<typeof operatorQueueQuerySchema>;
