import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const CONSULTATION_NOTE_MODEL_NAME = "ConsultationNote" as const;
export const CONSULTATION_NOTE_CONTENT_MAX_LENGTH = 10_000;

export interface ConsultationNoteFields {
  appointmentId: Types.ObjectId;
  patientId: Types.ObjectId;
  operatorId: Types.ObjectId;
  content: string;
  createdAt: Date;
  updatedAt: Date;
}

const consultationNoteSchema = new Schema<ConsultationNoteFields>(
  {
    appointmentId: objectIdRef("Appointment"),
    // Denormalized ownership copied from the appointment; never client input.
    patientId: objectIdRef("User"),
    operatorId: objectIdRef("User"),
    content: {
      type: String,
      required: true,
      trim: true,
      maxlength: CONSULTATION_NOTE_CONTENT_MAX_LENGTH,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(consultationNoteSchema);

// One consultation note per appointment; updates go through the note id.
consultationNoteSchema.index(
  { appointmentId: 1 },
  { unique: true, name: "uniq_consultation_notes_appointment" },
);

consultationNoteSchema.index(
  { patientId: 1, createdAt: -1 },
  { name: "idx_consultation_notes_patient_created" },
);

consultationNoteSchema.index(
  { operatorId: 1, createdAt: -1 },
  { name: "idx_consultation_notes_operator_created" },
);

export const ConsultationNote = registerModel<ConsultationNoteFields>(
  CONSULTATION_NOTE_MODEL_NAME,
  COLLECTION_NAMES.consultationNotes,
  consultationNoteSchema,
);

export type ConsultationNoteDocument =
  HydratedDocument<ConsultationNoteFields>;
