import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Prescription,
  PRESCRIPTION_MEDICATIONS_MAX_COUNT,
  PRESCRIPTION_MODEL_NAME,
  type PrescriptionFields,
} from "../src/models/Prescription.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";

const APPOINTMENT_ID = new Types.ObjectId();
const PATIENT_ID = new Types.ObjectId();
const OPERATOR_ID = new Types.ObjectId();
const CLINIC_ID = new Types.ObjectId();
const DEPARTMENT_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof PrescriptionFields, unknown>>;

function medication(overrides: Record<string, unknown> = {}) {
  return {
    name: "Amoxicillin",
    dosage: "500 mg",
    frequency: "Twice daily",
    ...overrides,
  };
}

function validInput(
  overrides: Partial<PrescriptionFields> = {},
): Partial<PrescriptionFields> {
  return {
    appointmentId: APPOINTMENT_ID,
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    clinicId: CLINIC_ID,
    departmentId: DEPARTMENT_ID,
    medications: [medication()],
    issuedAt: new Date("2026-09-10T08:00:00.000Z"),
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Prescription(input as Partial<PrescriptionFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Prescription model registration and conventions", () => {
  it("registers with the explicit prescriptions collection", () => {
    expect(Prescription.modelName).toBe("Prescription");
    expect(PRESCRIPTION_MODEL_NAME).toBe("Prescription");
    expect(Prescription.collection.collectionName).toBe("prescriptions");
    expect(COLLECTION_NAMES.prescriptions).toBe("prescriptions");
    expect(mongoose.models.Prescription).toBe(Prescription);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Prescription.schema.options.timestamps).toBe(true);
    expect(Prescription.schema.options.versionKey).toBe(false);
    expect(Prescription.schema.options.strict).toBe(true);
    expect(Prescription.schema.options.autoIndex).toBe(false);
  });

  it("defines only allowlisted top-level paths", () => {
    const topLevel = Object.keys(Prescription.schema.paths)
      .filter((path) => !path.includes("."))
      .sort();
    expect(topLevel).toEqual(
      [
        "appointmentId",
        "patientId",
        "operatorId",
        "clinicId",
        "departmentId",
        "diagnosis",
        "medications",
        "advice",
        "followUpAt",
        "issuedAt",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines patient, operator, and appointment indexes", () => {
    const indexes = Prescription.schema.indexes();
    expect(
      indexes.find(
        ([fields]) => "patientId" in fields && "issuedAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_prescriptions_patient_issued" });
    expect(
      indexes.find(
        ([fields]) => "operatorId" in fields && "issuedAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_prescriptions_operator_issued" });
    expect(
      indexes.find(
        ([fields]) => "appointmentId" in fields && "issuedAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_prescriptions_appointment_issued" });
  });
});

describe("Prescription validation", () => {
  it("accepts a valid prescription with optional fields", async () => {
    await expect(
      new Prescription(validInput()).validate(),
    ).resolves.toBeUndefined();
    await expect(
      new Prescription(
        validInput({
          diagnosis: "Synthetic diagnosis",
          advice: "Synthetic advice",
          followUpAt: new Date("2026-09-17T08:00:00.000Z"),
          medications: [
            medication({ duration: "7 days", instructions: "After food" }),
          ],
        }),
      ).validate(),
    ).resolves.toBeUndefined();
  });

  it("requires ownership context, issuedAt, and at least one medication", async () => {
    for (const field of [
      "appointmentId",
      "patientId",
      "operatorId",
      "clinicId",
      "departmentId",
      "issuedAt",
    ] as const) {
      const input = validInput();
      delete input[field];
      const error = await validationErrorFor(input);
      expect(error.errors[field]).toBeDefined();
    }
    const emptyMedications = await validationErrorFor(
      validInput({ medications: [] }),
    );
    expect(emptyMedications.errors.medications).toBeDefined();
  });

  it("bounds the medication list and validates medication fields", async () => {
    const tooMany = Array.from(
      { length: PRESCRIPTION_MEDICATIONS_MAX_COUNT + 1 },
      (_, index) => medication({ name: `Medication ${index}` }),
    );
    expect(
      (await validationErrorFor(validInput({ medications: tooMany }))).errors
        .medications,
    ).toBeDefined();

    for (const invalid of [
      medication({ name: "" }),
      medication({ dosage: "" }),
      medication({ frequency: "" }),
      medication({ name: "x".repeat(201) }),
      medication({ dosage: "x".repeat(101) }),
      medication({ frequency: "x".repeat(101) }),
      medication({ duration: "x".repeat(101) }),
      medication({ instructions: "x".repeat(501) }),
    ]) {
      const error = await validationErrorFor(
        validInput({ medications: [invalid] }),
      );
      expect(
        Object.keys(error.errors).some((key) =>
          key.startsWith("medications"),
        ),
      ).toBe(true);
    }
  });
});
