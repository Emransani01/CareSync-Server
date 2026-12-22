import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  CONSULTATION_NOTE_CONTENT_MAX_LENGTH,
  ConsultationNote,
  CONSULTATION_NOTE_MODEL_NAME,
  type ConsultationNoteFields,
} from "../src/models/ConsultationNote.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";

const APPOINTMENT_ID = new Types.ObjectId();
const PATIENT_ID = new Types.ObjectId();
const OPERATOR_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof ConsultationNoteFields, unknown>>;

function validInput(
  overrides: Partial<ConsultationNoteFields> = {},
): Partial<ConsultationNoteFields> {
  return {
    appointmentId: APPOINTMENT_ID,
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    content: "Synthetic consultation note content.",
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new ConsultationNote(
    input as Partial<ConsultationNoteFields>,
  )
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("ConsultationNote model registration and conventions", () => {
  it("registers with the explicit consultation_notes collection", () => {
    expect(ConsultationNote.modelName).toBe("ConsultationNote");
    expect(CONSULTATION_NOTE_MODEL_NAME).toBe("ConsultationNote");
    expect(ConsultationNote.collection.collectionName).toBe(
      "consultation_notes",
    );
    expect(COLLECTION_NAMES.consultationNotes).toBe("consultation_notes");
    expect(mongoose.models.ConsultationNote).toBe(ConsultationNote);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(ConsultationNote.schema.options.timestamps).toBe(true);
    expect(ConsultationNote.schema.options.versionKey).toBe(false);
    expect(ConsultationNote.schema.options.strict).toBe(true);
    expect(ConsultationNote.schema.options.autoIndex).toBe(false);
  });

  it("defines only allowlisted paths", () => {
    expect(Object.keys(ConsultationNote.schema.paths).sort()).toEqual(
      [
        "appointmentId",
        "patientId",
        "operatorId",
        "content",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines a unique appointment index and ownership indexes", () => {
    const indexes = ConsultationNote.schema.indexes();
    const appointmentIndex = indexes.find(
      ([fields]) => "appointmentId" in fields && Object.keys(fields).length === 1,
    );
    expect(appointmentIndex?.[0]).toEqual({ appointmentId: 1 });
    expect(appointmentIndex?.[1]).toMatchObject({
      unique: true,
      name: "uniq_consultation_notes_appointment",
    });
    expect(
      indexes.find(
        ([fields]) => "patientId" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_consultation_notes_patient_created" });
    expect(
      indexes.find(
        ([fields]) => "operatorId" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_consultation_notes_operator_created" });
  });
});

describe("ConsultationNote validation", () => {
  it("accepts a valid note and trims content", async () => {
    const note = new ConsultationNote(validInput({ content: "  Note  " }));
    await expect(note.validate()).resolves.toBeUndefined();
    expect(note.content).toBe("Note");
  });

  it("requires ownership references and bounded content", async () => {
    for (const field of [
      "appointmentId",
      "patientId",
      "operatorId",
      "content",
    ] as const) {
      const input = validInput();
      delete input[field];
      const error = await validationErrorFor(input);
      expect(error.errors[field]).toBeDefined();
    }
    expect(
      (await validationErrorFor(validInput({ content: "   " }))).errors.content,
    ).toBeDefined();
    expect(
      (
        await validationErrorFor(
          validInput({
            content: "x".repeat(CONSULTATION_NOTE_CONTENT_MAX_LENGTH + 1),
          }),
        )
      ).errors.content,
    ).toBeDefined();
  });
});
