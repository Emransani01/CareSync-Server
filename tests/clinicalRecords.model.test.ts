import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  ClinicalRecord,
  CLINICAL_RECORD_MODEL_NAME,
  CLINICAL_RECORD_SYMPTOMS_MAX_COUNT,
  type ClinicalRecordFields,
} from "../src/models/ClinicalRecord.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import {
  CLINICAL_RECORD_TYPES,
  SYMPTOM_SEVERITIES,
} from "../src/models/shared/enums.js";

const PATIENT_ID = new Types.ObjectId();
const OPERATOR_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof ClinicalRecordFields, unknown>>;

function validInput(
  overrides: Partial<ClinicalRecordFields> = {},
): Partial<ClinicalRecordFields> {
  return {
    patientId: PATIENT_ID,
    recordedBy: OPERATOR_ID,
    recordedByRole: "operator",
    recordType: "medical_history",
    title: "Synthetic history",
    description: "Synthetic clinical description",
    symptoms: [],
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new ClinicalRecord(input as Partial<ClinicalRecordFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("ClinicalRecord model registration and conventions", () => {
  it("registers with the explicit clinical_records collection", () => {
    expect(ClinicalRecord.modelName).toBe("ClinicalRecord");
    expect(CLINICAL_RECORD_MODEL_NAME).toBe("ClinicalRecord");
    expect(ClinicalRecord.collection.collectionName).toBe("clinical_records");
    expect(COLLECTION_NAMES.clinicalRecords).toBe("clinical_records");
    expect(mongoose.models.ClinicalRecord).toBe(ClinicalRecord);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(ClinicalRecord.schema.options.timestamps).toBe(true);
    expect(ClinicalRecord.schema.options.versionKey).toBe(false);
    expect(ClinicalRecord.schema.options.strict).toBe(true);
    expect(ClinicalRecord.schema.options.autoIndex).toBe(false);
  });

  it("defines only allowlisted paths", () => {
    expect(Object.keys(ClinicalRecord.schema.paths).sort()).toEqual(
      [
        "patientId",
        "appointmentId",
        "recordedBy",
        "recordedByRole",
        "recordType",
        "title",
        "description",
        "symptoms",
        "severity",
        "onsetAt",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines patient, type, appointment, and recorder indexes with no TTL", () => {
    const indexes = ClinicalRecord.schema.indexes();
    expect(
      indexes.find(
        ([fields]) => "patientId" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_clinical_records_patient_created" });
    expect(
      indexes.find(
        ([fields]) =>
          "patientId" in fields && "recordType" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_clinical_records_patient_type_created" });
    expect(
      indexes.find(
        ([fields]) => "appointmentId" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_clinical_records_appointment_created" });
    expect(
      indexes.find(
        ([fields]) => "recordedBy" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_clinical_records_recorder_created" });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("ClinicalRecord validation and invariants", () => {
  it("accepts valid history and symptom records", async () => {
    await expect(
      new ClinicalRecord(validInput()).validate(),
    ).resolves.toBeUndefined();
    await expect(
      new ClinicalRecord(
        validInput({
          recordType: "symptom_log",
          symptoms: ["Headache", "Nausea"],
          severity: "moderate",
          onsetAt: new Date("2026-09-09T06:00:00.000Z"),
          appointmentId: new Types.ObjectId(),
          recordedByRole: "patient",
          recordedBy: PATIENT_ID,
        }),
      ).validate(),
    ).resolves.toBeUndefined();
    for (const recordType of CLINICAL_RECORD_TYPES) {
      await expect(
        new ClinicalRecord(
          validInput({
            recordType,
            ...(recordType === "symptom_log"
              ? { symptoms: ["Cough"] }
              : {}),
          }),
        ).validate(),
      ).resolves.toBeUndefined();
    }
  });

  it("requires core fields and validates enums", async () => {
    for (const field of [
      "patientId",
      "recordedBy",
      "recordedByRole",
      "recordType",
      "title",
    ] as const) {
      const input = validInput();
      delete input[field];
      const error = await validationErrorFor(input);
      expect(error.errors[field]).toBeDefined();
    }
    expect(
      (await validationErrorFor(validInput({ recordType: "diagnosis" as never })))
        .errors.recordType,
    ).toBeDefined();
    expect(
      (await validationErrorFor(validInput({ recordedByRole: "admin" as never })))
        .errors.recordedByRole,
    ).toBeDefined();
    expect(
      (await validationErrorFor(validInput({ severity: "critical" as never })))
        .errors.severity,
    ).toBeDefined();
  });

  it("requires symptoms for symptom logs and restricts severity to them", async () => {
    const missingSymptoms = await validationErrorFor(
      validInput({ recordType: "symptom_log" }),
    );
    expect(missingSymptoms.errors.symptoms?.kind).toBe("user defined");

    const historySeverity = await validationErrorFor(
      validInput({ recordType: "medical_history", severity: "mild" }),
    );
    expect(historySeverity.errors.severity?.kind).toBe("user defined");

    for (const severity of SYMPTOM_SEVERITIES) {
      await expect(
        new ClinicalRecord(
          validInput({
            recordType: "symptom_log",
            symptoms: ["Cough"],
            severity,
          }),
        ).validate(),
      ).resolves.toBeUndefined();
    }
  });

  it("validates symptom list bounds and uniqueness", async () => {
    const tooMany = Array.from(
      { length: CLINICAL_RECORD_SYMPTOMS_MAX_COUNT + 1 },
      (_, index) => `symptom-${index}`,
    );
    for (const symptoms of [
      tooMany,
      ["Cough", "cough"],
      [""],
      ["x".repeat(201)],
    ]) {
      const error = await validationErrorFor(
        validInput({ recordType: "symptom_log", symptoms }),
      );
      expect(error.errors.symptoms).toBeDefined();
    }
  });
});
