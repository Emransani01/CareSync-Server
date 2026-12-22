import { z } from "zod";

import {
  AVAILABILITY_MAX_SLOT_DURATION_MINUTES,
  AVAILABILITY_MIN_SLOT_DURATION_MINUTES,
  AVAILABILITY_TIMEZONE_MAX_LENGTH,
} from "../models/AvailabilityRule.model.js";
import {
  CONSULTATION_MODES,
  SLOT_STATUSES,
} from "../models/shared/enums.js";
import {
  DAY_MINUTES,
  isValidDateKey,
  isValidTimeZone,
} from "../scheduling/time.js";
import { objectIdSchema } from "./auth.schemas.js";

const ISO_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

export const isoInstantSchema = z
  .string()
  .trim()
  .regex(
    ISO_INSTANT_PATTERN,
    "Must be an ISO-8601 timestamp with an explicit UTC offset or Z.",
  )
  .refine((value) => !Number.isNaN(new Date(value).getTime()), {
    message: "Must be a valid ISO-8601 timestamp.",
  })
  .transform((value) => new Date(value));

export const poishaInputSchema = z
  .number()
  .int("Amount must be an integer number of poisha.")
  .min(0, "Amount must not be negative.")
  .max(Number.MAX_SAFE_INTEGER, "Amount is too large.")
  .refine((value) => !Object.is(value, -0), "Amount must be a valid integer.");

export const dayOfWeekSchema = z
  .number()
  .int("dayOfWeek must be an integer.")
  .min(0, "dayOfWeek must be between 0 and 6.")
  .max(6, "dayOfWeek must be between 0 and 6.");

export const startMinuteSchema = z
  .number()
  .int("startMinute must be an integer.")
  .min(0, "startMinute must be within [0, 1439].")
  .max(DAY_MINUTES - 1, "startMinute must be within [0, 1439].");

export const endMinuteSchema = z
  .number()
  .int("endMinute must be an integer.")
  .min(1, "endMinute must be within [1, 1440].")
  .max(DAY_MINUTES, "endMinute must be within [1, 1440].");

export const slotDurationMinutesSchema = z
  .number()
  .int("slotDurationMinutes must be an integer.")
  .min(
    AVAILABILITY_MIN_SLOT_DURATION_MINUTES,
    `slotDurationMinutes must be at least ${AVAILABILITY_MIN_SLOT_DURATION_MINUTES}.`,
  )
  .max(
    AVAILABILITY_MAX_SLOT_DURATION_MINUTES,
    `slotDurationMinutes must not exceed ${AVAILABILITY_MAX_SLOT_DURATION_MINUTES}.`,
  );

export const timezoneSchema = z
  .string()
  .trim()
  .min(1, "Timezone is required.")
  .max(AVAILABILITY_TIMEZONE_MAX_LENGTH, "Timezone is too long.")
  .refine(isValidTimeZone, "Timezone must be a valid IANA timezone.");

export const availabilityRuleCreateSchema = z
  .object({
    clinicId: objectIdSchema,
    departmentId: objectIdSchema.optional(),
    dayOfWeek: dayOfWeekSchema,
    startMinute: startMinuteSchema,
    endMinute: endMinuteSchema,
    slotDurationMinutes: slotDurationMinutesSchema,
    timezone: timezoneSchema.default("Asia/Dhaka"),
    mode: z.enum(CONSULTATION_MODES),
    effectiveFrom: isoInstantSchema.optional(),
    effectiveTo: isoInstantSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      typeof value.startMinute !== "number" ||
      typeof value.endMinute !== "number" ||
      typeof value.slotDurationMinutes !== "number"
    ) {
      return;
    }
    if (value.endMinute <= value.startMinute) {
      context.addIssue({
        code: "custom",
        path: ["endMinute"],
        message: "endMinute must be later than startMinute.",
      });
      return;
    }
    if (value.slotDurationMinutes > value.endMinute - value.startMinute) {
      context.addIssue({
        code: "custom",
        path: ["slotDurationMinutes"],
        message: "slotDurationMinutes must fit within the availability window.",
      });
    }
    if (
      value.effectiveFrom instanceof Date &&
      value.effectiveTo instanceof Date &&
      value.effectiveTo.getTime() <= value.effectiveFrom.getTime()
    ) {
      context.addIssue({
        code: "custom",
        path: ["effectiveTo"],
        message: "effectiveTo must be later than effectiveFrom.",
      });
    }
  });

export const availabilityRuleUpdateSchema = z
  .object({
    clinicId: objectIdSchema.optional(),
    dayOfWeek: dayOfWeekSchema.optional(),
    startMinute: startMinuteSchema.optional(),
    endMinute: endMinuteSchema.optional(),
    slotDurationMinutes: slotDurationMinutesSchema.optional(),
    timezone: timezoneSchema.optional(),
    mode: z.enum(CONSULTATION_MODES).optional(),
    effectiveFrom: isoInstantSchema.nullable().optional(),
    effectiveTo: isoInstantSchema.nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one availability rule field must be provided.",
  );

export const availabilityRuleListQuerySchema = z
  .object({
    includeInactive: z.enum(["true", "false"]).optional(),
  })
  .strict();

export const slotCreateSchema = z
  .object({
    availabilityRuleId: objectIdSchema,
    startsAt: isoInstantSchema,
    endsAt: isoInstantSchema,
    feePoisha: poishaInputSchema,
  })
  .strict()
  .refine(
    (value) =>
      !(value.startsAt instanceof Date) ||
      !(value.endsAt instanceof Date) ||
      value.endsAt.getTime() > value.startsAt.getTime(),
    {
      path: ["endsAt"],
      message: "endsAt must be later than startsAt.",
    },
  );

export const slotUpdateSchema = z
  .object({
    startsAt: isoInstantSchema.optional(),
    endsAt: isoInstantSchema.optional(),
    mode: z.enum(CONSULTATION_MODES).optional(),
    clinicId: objectIdSchema.optional(),
    feePoisha: poishaInputSchema.optional(),
    status: z.enum(["available", "cancelled"]).optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one slot field must be provided.",
  )
  .superRefine((value, context) => {
    if (
      value.startsAt instanceof Date &&
      value.endsAt instanceof Date &&
      value.endsAt.getTime() <= value.startsAt.getTime()
    ) {
      context.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "endsAt must be later than startsAt.",
      });
    }
  });

export const slotStatusUpdateSchema = z
  .object({
    status: z.enum(["available", "cancelled"]),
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

export const operatorSlotListQuerySchema = z
  .object({
    status: z.enum(SLOT_STATUSES).optional(),
    availabilityRuleId: objectIdSchema.optional(),
    clinicId: objectIdSchema.optional(),
    mode: z.enum(CONSULTATION_MODES).optional(),
    from: isoInstantSchema.optional(),
    to: isoInstantSchema.optional(),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.from instanceof Date &&
      value.to instanceof Date &&
      value.to.getTime() <= value.from.getTime()
    ) {
      context.addIssue({
        code: "custom",
        path: ["to"],
        message: "to must be later than from.",
      });
    }
  });

export const publicSlotListQuerySchema = z
  .object({
    operatorId: objectIdSchema.optional(),
    clinicId: objectIdSchema.optional(),
    departmentId: objectIdSchema.optional(),
    mode: z.enum(CONSULTATION_MODES).optional(),
    date: z
      .string()
      .trim()
      .refine(isValidDateKey, "date must be a valid YYYY-MM-DD calendar date.")
      .optional(),
    from: isoInstantSchema.optional(),
    to: isoInstantSchema.optional(),
    page: pageSchema,
    limit: limitSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.date && (value.from || value.to)) {
      context.addIssue({
        code: "custom",
        path: ["date"],
        message: "date cannot be combined with from/to.",
      });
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
    if (rangeDays > 62) {
      context.addIssue({
        code: "custom",
        path: ["to"],
        message: "The requested date range must not exceed 62 days.",
      });
    }
  });

export type AvailabilityRuleCreateInput = z.infer<
  typeof availabilityRuleCreateSchema
>;
export type AvailabilityRuleUpdateInput = z.infer<
  typeof availabilityRuleUpdateSchema
>;
export type SlotCreateInput = z.infer<typeof slotCreateSchema>;
export type SlotUpdateInput = z.infer<typeof slotUpdateSchema>;
export type OperatorSlotListQuery = z.infer<
  typeof operatorSlotListQuerySchema
>;
export type PublicSlotListQuery = z.infer<typeof publicSlotListQuerySchema>;
