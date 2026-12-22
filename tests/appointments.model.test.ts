import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Appointment,
  APPOINTMENT_MODEL_NAME,
  type AppointmentFields,
} from "../src/models/Appointment.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { ACTIVE_APPOINTMENT_STATUSES } from "../src/models/shared/enums.js";

const PATIENT_ID = new Types.ObjectId();
const OPERATOR_ID = new Types.ObjectId();
const CLINIC_ID = new Types.ObjectId();
const DEPARTMENT_ID = new Types.ObjectId();
const SLOT_ID = new Types.ObjectId();
const STARTS_AT = new Date("2030-01-01T09:00:00.000Z");
const ENDS_AT = new Date("2030-01-01T09:30:00.000Z");

type RawInput = Partial<Record<keyof AppointmentFields, unknown>>;

function validInput(
  overrides: Partial<AppointmentFields> = {},
): Partial<AppointmentFields> {
  return {
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    clinicId: CLINIC_ID,
    departmentId: DEPARTMENT_ID,
    slotId: SLOT_ID,
    mode: "online",
    startsAt: STARTS_AT,
    endsAt: ENDS_AT,
    consultationFeePoisha: 150000,
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Appointment(input as Partial<AppointmentFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Appointment model registration and conventions", () => {
  it("registers with the explicit appointments collection", () => {
    expect(Appointment.modelName).toBe("Appointment");
    expect(APPOINTMENT_MODEL_NAME).toBe("Appointment");
    expect(Appointment.collection.collectionName).toBe("appointments");
    expect(COLLECTION_NAMES.appointments).toBe("appointments");
    expect(mongoose.models.Appointment).toBe(Appointment);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Appointment.schema.options.timestamps).toBe(true);
    expect(Appointment.schema.options.versionKey).toBe(false);
    expect(Appointment.schema.options.strict).toBe(true);
    expect(Appointment.schema.options.autoIndex).toBe(false);
    expect(Appointment.schema.path("createdAt")?.instance).toBe("Date");
    expect(Appointment.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted paths", () => {
    expect(Object.keys(Appointment.schema.paths).sort()).toEqual(
      [
        "patientId",
        "operatorId",
        "clinicId",
        "departmentId",
        "slotId",
        "mode",
        "status",
        "attendance",
        "attendanceMarkedAt",
        "attendanceMarkedBy",
        "startsAt",
        "endsAt",
        "consultationFeePoisha",
        "holdExpiresAt",
        "confirmedAt",
        "startedAt",
        "completedAt",
        "cancelledAt",
        "cancelledBy",
        "cancellationReason",
        "rescheduledFromAppointmentId",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines the active-slot partial unique index and query indexes", () => {
    const indexes = Appointment.schema.indexes();
    const activeSlot = indexes.find(
      ([fields]) => "slotId" in fields && Object.keys(fields).length === 1,
    );

    expect(activeSlot?.[0]).toEqual({ slotId: 1 });
    expect(activeSlot?.[1]).toMatchObject({
      unique: true,
      name: "uniq_appointments_active_slot",
      partialFilterExpression: {
        status: { $in: [...ACTIVE_APPOINTMENT_STATUSES] },
      },
    });

    expect(
      indexes.find(
        ([fields]) =>
          "patientId" in fields && "startsAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_appointments_patient_starts_at" });
    expect(
      indexes.find(
        ([fields]) =>
          "operatorId" in fields &&
          "status" in fields &&
          "startsAt" in fields,
      )?.[1],
    ).toMatchObject({
      name: "idx_appointments_operator_status_starts_at",
    });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("Appointment fields and validation", () => {
  it("accepts a valid appointment with pending status default", async () => {
    const appointment = new Appointment(validInput());
    await expect(appointment.validate()).resolves.toBeUndefined();
    expect(appointment.status).toBe("pending");
    expect(appointment.consultationFeePoisha).toBe(150000);
    expect(appointment.holdExpiresAt).toBeUndefined();
  });

  it("requires relationships, mode, interval, and fee", async () => {
    const error = await validationErrorFor({});
    for (const field of [
      "patientId",
      "operatorId",
      "clinicId",
      "departmentId",
      "slotId",
      "mode",
      "startsAt",
      "endsAt",
      "consultationFeePoisha",
    ]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
  });

  it("references User, Clinic, Department, Slot, and self", () => {
    expect(Appointment.schema.path("patientId")?.options.ref).toBe("User");
    expect(Appointment.schema.path("operatorId")?.options.ref).toBe("User");
    expect(Appointment.schema.path("clinicId")?.options.ref).toBe("Clinic");
    expect(Appointment.schema.path("departmentId")?.options.ref).toBe(
      "Department",
    );
    expect(Appointment.schema.path("slotId")?.options.ref).toBe("Slot");
    expect(
      Appointment.schema.path("rescheduledFromAppointmentId")?.options.ref,
    ).toBe("Appointment");
  });

  it("requires endsAt later than startsAt", async () => {
    for (const endsAt of [STARTS_AT, new Date(STARTS_AT.getTime() - 1)]) {
      const error = await validationErrorFor(validInput({ endsAt }));
      expect(error.errors.endsAt?.kind).toBe("user defined");
    }
  });

  it("validates consultationFeePoisha as integer poisha", async () => {
    for (const consultationFeePoisha of [-1, 10.5, Number.NaN]) {
      const error = await validationErrorFor(
        validInput({ consultationFeePoisha }),
      );
      expect(error.errors.consultationFeePoisha).toBeDefined();
    }
  });

  it("accepts all approved appointment statuses and rejects others", async () => {
    for (const status of [
      "pending",
      "confirmed",
      "in_progress",
      "completed",
      "cancelled",
    ] as const) {
      await expect(
        new Appointment(validInput({ status })).validate(),
      ).resolves.toBeUndefined();
    }
    const error = await validationErrorFor(
      validInput({ status: "no_show" as never }),
    );
    expect(error.errors.status?.kind).toBe("enum");
  });

  it("defaults and validates persisted attendance independently of status", async () => {
    const appointment = new Appointment(validInput({ status: "in_progress" }));
    expect(appointment.attendance).toBe("not_marked");
    await expect(appointment.validate()).resolves.toBeUndefined();

    for (const attendance of ["not_marked", "present", "absent"] as const) {
      await expect(
        new Appointment(validInput({ attendance })).validate(),
      ).resolves.toBeUndefined();
    }
    const error = await validationErrorFor(
      validInput({ attendance: "waiting" as never }),
    );
    expect(error.errors.attendance?.kind).toBe("enum");
  });

  it("keeps payment state separate and does not default hold duration", async () => {
    expect(Appointment.schema.path("paymentStatus")).toBeUndefined();
    expect(Appointment.schema.path("holdExpiresAt")?.options.default).toBeUndefined();

    const holdExpiresAt = new Date("2030-01-01T08:55:00.000Z");
    const appointment = new Appointment(
      validInput({ status: "pending", holdExpiresAt }),
    );
    await expect(appointment.validate()).resolves.toBeUndefined();
  });

  it("supports cancellation and reschedule metadata", async () => {
    const cancelledBy = new Types.ObjectId();
    const previousAppointment = new Types.ObjectId();
    const cancelledAt = new Date("2030-01-01T08:00:00.000Z");
    const appointment = new Appointment(
      validInput({
        status: "cancelled",
        cancelledAt,
        cancelledBy,
        cancellationReason: "  Synthetic reason  ",
        rescheduledFromAppointmentId: previousAppointment,
      }),
    );
    await expect(appointment.validate()).resolves.toBeUndefined();
    expect(appointment.cancellationReason).toBe("Synthetic reason");
    expect(appointment.cancelledBy).toEqual(cancelledBy);
    expect(appointment.rescheduledFromAppointmentId).toEqual(previousAppointment);
  });

  it("rejects unsupported mode", async () => {
    const error = await validationErrorFor(
      validInput({ mode: "phone" as never }),
    );
    expect(error.errors.mode?.kind).toBe("enum");
  });
});
