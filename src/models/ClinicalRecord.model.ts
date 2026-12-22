import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  CLINICAL_RECORD_TYPES,
  SYMPTOM_SEVERITIES,
  type ClinicalRecordType,
  type SymptomSeverity,
} from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const CLINICAL_RECORD_MODEL_NAME = "ClinicalRecord" as const;
export const CLINICAL_RECORD_TITLE_MAX_LENGTH = 200;
export const CLINICAL_RECORD_DESCRIPTION_MAX_LENGTH = 5000;
export const CLINICAL_RECORD_SYMPTOM_MAX_LENGTH = 200;
export const CLINICAL_RECORD_SYMPTOMS_MAX_COUNT = 30;

export interface ClinicalRecordFields {
  patientId: Types.ObjectId;
  appointmentId?: Types.ObjectId;
  recordedBy: Types.ObjectId;
  recordedByRole: "patient" | "operator";
  recordType: ClinicalRecordType;
  title: string;
  description?: string;
  symptoms: string[];
  severity?: SymptomSeverity;
  onsetAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

function trimStringArraySetter(value: unknown): unknown {
  return Array.isArray(value)
    ? value.map((item) => (typeof item === "string" ? item.trim() : item))
    : value;
}

function isValidSymptoms(value: string[]): boolean {
  return (
    value.length <= CLINICAL_RECORD_SYMPTOMS_MAX_COUNT &&
    value.every(
      (item) =>
        item.length > 0 && item.length <= CLINICAL_RECORD_SYMPTOM_MAX_LENGTH,
    ) &&
    new Set(value.map((item) => item.toLowerCase())).size === value.length
  );
}

const clinicalRecordSchema = new Schema<ClinicalRecordFields>(
  {
    patientId: objectIdRef("User"),
    appointmentId: objectIdRef("Appointment", false),
    recordedBy: objectIdRef("User"),
    recordedByRole: {
      type: String,
      enum: ["patient", "operator"],
      required: true,
    },
    recordType: {
      type: String,
      enum: [...CLINICAL_RECORD_TYPES],
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: CLINICAL_RECORD_TITLE_MAX_LENGTH,
    },
    description: {
      type: String,
      trim: true,
      maxlength: CLINICAL_RECORD_DESCRIPTION_MAX_LENGTH,
    },
    symptoms: {
      type: [String],
      default: [],
      set: trimStringArraySetter,
      validate: {
        validator: isValidSymptoms,
        message: `symptoms must contain at most ${CLINICAL_RECORD_SYMPTOMS_MAX_COUNT} unique non-empty strings of at most ${CLINICAL_RECORD_SYMPTOM_MAX_LENGTH} characters`,
      },
    },
    severity: {
      type: String,
      enum: [...SYMPTOM_SEVERITIES],
    },
    onsetAt: {
      type: Date,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

clinicalRecordSchema.pre("validate", function () {
  if (this.recordType === "symptom_log") {
    if (!this.symptoms || this.symptoms.length === 0) {
      this.invalidate(
        "symptoms",
        "symptoms are required for a symptom log",
      );
    }
  }
  if (this.severity !== undefined && this.recordType !== "symptom_log") {
    this.invalidate(
      "severity",
      "severity is only valid for a symptom log",
    );
  }
});

applyModelConventions(clinicalRecordSchema);

clinicalRecordSchema.index(
  { patientId: 1, createdAt: -1 },
  { name: "idx_clinical_records_patient_created" },
);

clinicalRecordSchema.index(
  { patientId: 1, recordType: 1, createdAt: -1 },
  { name: "idx_clinical_records_patient_type_created" },
);

clinicalRecordSchema.index(
  { appointmentId: 1, createdAt: -1 },
  { name: "idx_clinical_records_appointment_created" },
);

clinicalRecordSchema.index(
  { recordedBy: 1, createdAt: -1 },
  { name: "idx_clinical_records_recorder_created" },
);

// No TTL index: clinical retention policy requires explicit review.

export const ClinicalRecord = registerModel<ClinicalRecordFields>(
  CLINICAL_RECORD_MODEL_NAME,
  COLLECTION_NAMES.clinicalRecords,
  clinicalRecordSchema,
);

export type ClinicalRecordDocument = HydratedDocument<ClinicalRecordFields>;
