import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  ACTIVE_APPOINTMENT_STATUSES,
  APPOINTMENT_STATUSES,
  ATTENDANCE_STATUSES,
  CONSULTATION_MODES,
  type AppointmentStatus,
  type AttendanceStatus,
  type ConsultationMode,
} from "./shared/enums.js";
import { poishaValidator } from "./shared/money.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const APPOINTMENT_MODEL_NAME = "Appointment" as const;
export const APPOINTMENT_CANCELLATION_REASON_MAX_LENGTH = 1000;

export interface AppointmentFields {
  patientId: Types.ObjectId;
  operatorId: Types.ObjectId;
  clinicId: Types.ObjectId;
  departmentId: Types.ObjectId;
  slotId: Types.ObjectId;
  mode: ConsultationMode;
  status: AppointmentStatus;
  /** Persisted operator-marked attendance; independent of `status`. */
  attendance: AttendanceStatus;
  attendanceMarkedAt?: Date;
  attendanceMarkedBy?: Types.ObjectId;
  startsAt: Date;
  endsAt: Date;
  consultationFeePoisha: number;
  holdExpiresAt?: Date;
  confirmedAt?: Date;
  startedAt?: Date;
  completedAt?: Date;
  cancelledAt?: Date;
  cancelledBy?: Types.ObjectId;
  cancellationReason?: string;
  rescheduledFromAppointmentId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const appointmentSchema = new Schema<AppointmentFields>(
  {
    patientId: objectIdRef("User"),
    operatorId: objectIdRef("User"),
    clinicId: objectIdRef("Clinic"),
    departmentId: objectIdRef("Department"),
    slotId: objectIdRef("Slot"),
    mode: {
      type: String,
      enum: [...CONSULTATION_MODES],
      required: true,
    },
    status: {
      type: String,
      enum: [...APPOINTMENT_STATUSES],
      required: true,
      default: "pending",
    },
    // Explicitly marked by the operator. Never inferred from `status`.
    attendance: {
      type: String,
      enum: [...ATTENDANCE_STATUSES],
      required: true,
      default: "not_marked",
    },
    attendanceMarkedAt: {
      type: Date,
    },
    attendanceMarkedBy: objectIdRef("User", false),
    // Appointment interval is copied from the Slot at booking time. It uses
    // half-open semantics: [startsAt, endsAt).
    startsAt: {
      type: Date,
      required: true,
    },
    endsAt: {
      type: Date,
      required: true,
    },
    // Persisted booking-time snapshot of the Slot fee, in integer poisha.
    consultationFeePoisha: {
      type: Number,
      required: true,
      validate: poishaValidator,
    },
    // Optional hold deadline for online booking; no duration is defaulted by
    // the model. Pay-at-Clinic appointments do not create an online hold.
    holdExpiresAt: {
      type: Date,
    },
    confirmedAt: {
      type: Date,
    },
    startedAt: {
      type: Date,
    },
    completedAt: {
      type: Date,
    },
    cancelledAt: {
      type: Date,
    },
    cancelledBy: objectIdRef("User", false),
    cancellationReason: {
      type: String,
      trim: true,
      maxlength: APPOINTMENT_CANCELLATION_REASON_MAX_LENGTH,
    },
    rescheduledFromAppointmentId: objectIdRef("Appointment", false),
  },
  MODEL_SCHEMA_OPTIONS,
);

appointmentSchema.pre("validate", function () {
  if (
    this.startsAt &&
    this.endsAt &&
    this.endsAt.getTime() <= this.startsAt.getTime()
  ) {
    this.invalidate("endsAt", "endsAt must be later than startsAt");
  }
});

applyModelConventions(appointmentSchema);

// A Slot may only have one appointment in an active status. Cancelled
// appointments are excluded so a cancelled booking releases the slot.
appointmentSchema.index(
  { slotId: 1 },
  {
    unique: true,
    name: "uniq_appointments_active_slot",
    partialFilterExpression: {
      status: { $in: [...ACTIVE_APPOINTMENT_STATUSES] },
    },
  },
);

appointmentSchema.index(
  { patientId: 1, startsAt: -1 },
  { name: "idx_appointments_patient_starts_at" },
);

appointmentSchema.index(
  { operatorId: 1, status: 1, startsAt: 1 },
  { name: "idx_appointments_operator_status_starts_at" },
);

appointmentSchema.index(
  { clinicId: 1, startsAt: 1 },
  { name: "idx_appointments_clinic_starts_at" },
);

appointmentSchema.index(
  { status: 1, startsAt: 1 },
  { name: "idx_appointments_status_starts_at" },
);

export const Appointment = registerModel<AppointmentFields>(
  APPOINTMENT_MODEL_NAME,
  COLLECTION_NAMES.appointments,
  appointmentSchema,
);

export type AppointmentDocument = HydratedDocument<AppointmentFields>;
