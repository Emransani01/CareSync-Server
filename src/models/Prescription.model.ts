import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const PRESCRIPTION_MODEL_NAME = "Prescription" as const;
export const PRESCRIPTION_MEDICATIONS_MAX_COUNT = 30;
export const PRESCRIPTION_MEDICATION_NAME_MAX_LENGTH = 200;
export const PRESCRIPTION_MEDICATION_DOSAGE_MAX_LENGTH = 100;
export const PRESCRIPTION_MEDICATION_FREQUENCY_MAX_LENGTH = 100;
export const PRESCRIPTION_MEDICATION_DURATION_MAX_LENGTH = 100;
export const PRESCRIPTION_MEDICATION_INSTRUCTIONS_MAX_LENGTH = 500;
export const PRESCRIPTION_DIAGNOSIS_MAX_LENGTH = 1000;
export const PRESCRIPTION_ADVICE_MAX_LENGTH = 2000;

export interface PrescriptionMedicationFields {
  name: string;
  dosage: string;
  frequency: string;
  duration?: string;
  instructions?: string;
}

export interface PrescriptionFields {
  appointmentId: Types.ObjectId;
  patientId: Types.ObjectId;
  operatorId: Types.ObjectId;
  clinicId: Types.ObjectId;
  departmentId: Types.ObjectId;
  diagnosis?: string;
  medications: PrescriptionMedicationFields[];
  advice?: string;
  followUpAt?: Date;
  issuedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const medicationSchema = new Schema<PrescriptionMedicationFields>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: PRESCRIPTION_MEDICATION_NAME_MAX_LENGTH,
    },
    dosage: {
      type: String,
      required: true,
      trim: true,
      maxlength: PRESCRIPTION_MEDICATION_DOSAGE_MAX_LENGTH,
    },
    frequency: {
      type: String,
      required: true,
      trim: true,
      maxlength: PRESCRIPTION_MEDICATION_FREQUENCY_MAX_LENGTH,
    },
    duration: {
      type: String,
      trim: true,
      maxlength: PRESCRIPTION_MEDICATION_DURATION_MAX_LENGTH,
    },
    instructions: {
      type: String,
      trim: true,
      maxlength: PRESCRIPTION_MEDICATION_INSTRUCTIONS_MAX_LENGTH,
    },
  },
  { _id: false },
);

const prescriptionSchema = new Schema<PrescriptionFields>(
  {
    appointmentId: objectIdRef("Appointment"),
    // Denormalized ownership copied from the appointment at issue time so
    // retrieval never trusts client-supplied patient/operator ids.
    patientId: objectIdRef("User"),
    operatorId: objectIdRef("User"),
    clinicId: objectIdRef("Clinic"),
    departmentId: objectIdRef("Department"),
    diagnosis: {
      type: String,
      trim: true,
      maxlength: PRESCRIPTION_DIAGNOSIS_MAX_LENGTH,
    },
    medications: {
      type: [medicationSchema],
      default: [],
      validate: {
        validator: (value: PrescriptionMedicationFields[]) =>
          value.length >= 1 &&
          value.length <= PRESCRIPTION_MEDICATIONS_MAX_COUNT,
        message: `medications must contain between 1 and ${PRESCRIPTION_MEDICATIONS_MAX_COUNT} entries`,
      },
    },
    advice: {
      type: String,
      trim: true,
      maxlength: PRESCRIPTION_ADVICE_MAX_LENGTH,
    },
    followUpAt: {
      type: Date,
    },
    issuedAt: {
      type: Date,
      required: true,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(prescriptionSchema);

prescriptionSchema.index(
  { patientId: 1, issuedAt: -1 },
  { name: "idx_prescriptions_patient_issued" },
);

prescriptionSchema.index(
  { operatorId: 1, issuedAt: -1 },
  { name: "idx_prescriptions_operator_issued" },
);

prescriptionSchema.index(
  { appointmentId: 1, issuedAt: -1 },
  { name: "idx_prescriptions_appointment_issued" },
);

export const Prescription = registerModel<PrescriptionFields>(
  PRESCRIPTION_MODEL_NAME,
  COLLECTION_NAMES.prescriptions,
  prescriptionSchema,
);

export type PrescriptionDocument = HydratedDocument<PrescriptionFields>;
