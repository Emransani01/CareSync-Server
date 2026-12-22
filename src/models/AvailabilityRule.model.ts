import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  CONSULTATION_MODES,
  type ConsultationMode,
} from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const AVAILABILITY_RULE_MODEL_NAME = "AvailabilityRule" as const;

export const AVAILABILITY_TIMEZONE_MAX_LENGTH = 64;
export const AVAILABILITY_MIN_SLOT_DURATION_MINUTES = 5;
export const AVAILABILITY_MAX_SLOT_DURATION_MINUTES = 480;

export interface AvailabilityRuleFields {
  operatorId: Types.ObjectId;
  clinicId: Types.ObjectId;
  departmentId: Types.ObjectId;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  timezone: string;
  slotDurationMinutes: number;
  mode: ConsultationMode;
  effectiveFrom?: Date;
  effectiveTo?: Date;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const availabilityRuleSchema = new Schema<AvailabilityRuleFields>(
  {
    operatorId: objectIdRef("User"),
    clinicId: objectIdRef("Clinic"),
    departmentId: objectIdRef("Department"),
    // 0 = Sunday through 6 = Saturday, in the rule's local timezone.
    dayOfWeek: {
      type: Number,
      required: true,
      min: 0,
      max: 6,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: "dayOfWeek must be an integer",
      },
    },
    // Local wall-clock minutes from midnight: [0, 1440].
    startMinute: {
      type: Number,
      required: true,
      min: 0,
      max: 1439,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: "startMinute must be an integer",
      },
    },
    endMinute: {
      type: Number,
      required: true,
      min: 1,
      max: 1440,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: "endMinute must be an integer",
      },
    },
    timezone: {
      type: String,
      required: true,
      trim: true,
      maxlength: AVAILABILITY_TIMEZONE_MAX_LENGTH,
      default: "Asia/Dhaka",
    },
    slotDurationMinutes: {
      type: Number,
      required: true,
      min: AVAILABILITY_MIN_SLOT_DURATION_MINUTES,
      max: AVAILABILITY_MAX_SLOT_DURATION_MINUTES,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: "slotDurationMinutes must be an integer",
      },
    },
    mode: {
      type: String,
      enum: [...CONSULTATION_MODES],
      required: true,
    },
    effectiveFrom: {
      type: Date,
    },
    effectiveTo: {
      type: Date,
    },
    active: {
      type: Boolean,
      required: true,
      default: true,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

availabilityRuleSchema.pre("validate", function () {
  if (
    typeof this.startMinute === "number" &&
    typeof this.endMinute === "number" &&
    this.endMinute <= this.startMinute
  ) {
    this.invalidate("endMinute", "endMinute must be later than startMinute");
  }

  if (
    this.effectiveFrom &&
    this.effectiveTo &&
    this.effectiveTo.getTime() <= this.effectiveFrom.getTime()
  ) {
    this.invalidate(
      "effectiveTo",
      "effectiveTo must be later than effectiveFrom",
    );
  }
});

applyModelConventions(availabilityRuleSchema);

availabilityRuleSchema.index(
  { operatorId: 1, clinicId: 1, dayOfWeek: 1, mode: 1 },
  { name: "idx_availability_rules_operator_clinic_day_mode" },
);

availabilityRuleSchema.index(
  { clinicId: 1, dayOfWeek: 1, active: 1 },
  { name: "idx_availability_rules_clinic_day_active" },
);

export const AvailabilityRule = registerModel<AvailabilityRuleFields>(
  AVAILABILITY_RULE_MODEL_NAME,
  COLLECTION_NAMES.availabilityRules,
  availabilityRuleSchema,
);

export type AvailabilityRuleDocument =
  HydratedDocument<AvailabilityRuleFields>;
