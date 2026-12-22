import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  CONSULTATION_MODES,
  SLOT_STATUSES,
  type ConsultationMode,
  type SlotStatus,
} from "./shared/enums.js";
import { poishaValidator } from "./shared/money.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const SLOT_MODEL_NAME = "Slot" as const;

export interface SlotFields {
  operatorId: Types.ObjectId;
  clinicId: Types.ObjectId;
  departmentId: Types.ObjectId;
  availabilityRuleId: Types.ObjectId;
  startsAt: Date;
  endsAt: Date;
  mode: ConsultationMode;
  feePoisha: number;
  status: SlotStatus;
  heldUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const slotSchema = new Schema<SlotFields>(
  {
    operatorId: objectIdRef("User"),
    clinicId: objectIdRef("Clinic"),
    departmentId: objectIdRef("Department"),
    availabilityRuleId: objectIdRef("AvailabilityRule"),
    // Intervals use half-open semantics: [startsAt, endsAt).
    startsAt: {
      type: Date,
      required: true,
    },
    endsAt: {
      type: Date,
      required: true,
    },
    mode: {
      type: String,
      enum: [...CONSULTATION_MODES],
      required: true,
    },
    // Consultation fee is owned by each Slot, persisted in integer poisha.
    feePoisha: {
      type: Number,
      required: true,
      validate: poishaValidator,
    },
    status: {
      type: String,
      enum: [...SLOT_STATUSES],
      required: true,
      default: "available",
    },
    // Optional hold deadline; no duration is defaulted or inferred by the
    // model. The 10-minute online booking hold is a separate booking rule.
    heldUntil: {
      type: Date,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

slotSchema.pre("validate", function () {
  if (
    this.startsAt &&
    this.endsAt &&
    this.endsAt.getTime() <= this.startsAt.getTime()
  ) {
    this.invalidate("endsAt", "endsAt must be later than startsAt");
  }
});

applyModelConventions(slotSchema);

// Duplicate-start guard only. Arbitrary interval overlap must still be
// prevented by an overlap query, ScheduleLock coordination and transactions.
slotSchema.index(
  { operatorId: 1, startsAt: 1 },
  { unique: true, name: "uniq_slots_operator_starts_at" },
);

// Supports the overlap query over half-open intervals.
slotSchema.index(
  { operatorId: 1, status: 1, startsAt: 1, endsAt: 1 },
  { name: "idx_slots_operator_status_interval" },
);

slotSchema.index(
  { clinicId: 1, status: 1, startsAt: 1 },
  { name: "idx_slots_clinic_status_starts_at" },
);

slotSchema.index(
  { availabilityRuleId: 1 },
  { name: "idx_slots_availability_rule" },
);

// Supports public discovery fee filtering: find operators with at least one
// available Slot whose integer feePoisha falls within an allowed range.
slotSchema.index(
  { status: 1, feePoisha: 1, operatorId: 1 },
  { name: "idx_slots_status_fee_operator" },
);

export const Slot = registerModel<SlotFields>(
  SLOT_MODEL_NAME,
  COLLECTION_NAMES.slots,
  slotSchema,
);

export type SlotDocument = HydratedDocument<SlotFields>;
