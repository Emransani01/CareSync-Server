import { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import { ConsultationNoteService } from "../src/clinical/consultationNoteService.js";
import type { AppointmentStatus } from "../src/models/shared/enums.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryConsultationNoteRepository } from "./helpers/inMemoryConsultationNoteRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-09-10T08:00:00.000Z");

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function buildContext() {
  const notes = new InMemoryConsultationNoteRepository();
  const scheduling = new InMemorySchedulingRepository(() => NOW);
  const appointments = new InMemoryAppointmentRepository(
    scheduling,
    () => NOW,
  );
  const service = new ConsultationNoteService({
    repository: notes,
    appointments,
    now: () => NOW,
  });
  const patientId = newId();
  const otherPatientId = newId();
  const operatorId = newId();
  const otherOperatorId = newId();

  const addAppointment = (input: {
    patientId?: string;
    operatorId?: string;
    status?: AppointmentStatus;
    id?: string;
  } = {}): AppointmentRecord => {
    const record: AppointmentRecord = {
      id: input.id ?? newId(),
      patientId: input.patientId ?? patientId,
      operatorId: input.operatorId ?? operatorId,
      clinicId: newId(),
      departmentId: newId(),
      slotId: newId(),
      mode: "online",
      status: input.status ?? "in_progress",
      attendance: "present",
      startsAt: NOW,
      endsAt: new Date(NOW.getTime() + 30 * 60_000),
      consultationFeePoisha: 100_000,
      createdAt: NOW,
      updatedAt: NOW,
    };
    appointments.appointments.push(record);
    return record;
  };

  return {
    notes,
    appointments,
    service,
    patientId,
    otherPatientId,
    operatorId,
    otherOperatorId,
    addAppointment,
  };
}

const notePayload = (overrides: Record<string, unknown> = {}) => ({
  content:
    "Patient reports reduced chest tightness. Vitals stable; continue current medication and review in two weeks.",
  ...overrides,
});

async function captureAppError(operation: Promise<unknown>): Promise<AppError> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected operation to fail.");
}

describe("ConsultationNoteService authoring", () => {
  it("creates one note per appointment with copied ownership and an audit entry", async () => {
    const context = buildContext();
    const appointment = context.addAppointment({ status: "in_progress" });

    const note = await context.service.createForOperator(
      context.operatorId,
      appointment.id,
      notePayload(),
    );
    expect(note).toMatchObject({
      appointmentId: appointment.id,
      patientId: context.patientId,
      operatorId: context.operatorId,
      content: notePayload().content,
      createdAt: NOW.toISOString(),
    });
    expect(context.notes.audits.at(-1)).toMatchObject({
      actorId: context.operatorId,
      actorRole: "operator",
      action: "consultation_note.created",
      entityType: "ConsultationNote",
    });
    // Note content never enters audit summaries.
    expect(JSON.stringify(context.notes.audits)).not.toContain(
      "chest tightness",
    );

    const duplicate = await captureAppError(
      context.service.createForOperator(
        context.operatorId,
        appointment.id,
        notePayload(),
      ),
    );
    expect(duplicate).toMatchObject({
      statusCode: 409,
      code: "CONSULTATION_NOTE_ALREADY_EXISTS",
    });
  });

  it("rejects notes for appointments not in consultation, not owned, or missing", async () => {
    const context = buildContext();
    for (const status of ["pending", "confirmed", "cancelled"] as const) {
      const appointment = context.addAppointment({ status });
      const error = await captureAppError(
        context.service.createForOperator(
          context.operatorId,
          appointment.id,
          notePayload(),
        ),
      );
      expect(error).toMatchObject({
        statusCode: 409,
        code: "CONSULTATION_NOTE_NOT_ALLOWED",
      });
    }

    const foreign = context.addAppointment({
      operatorId: context.otherOperatorId,
    });
    for (const appointmentId of [foreign.id, newId(), "not-an-id"]) {
      const error = await captureAppError(
        context.service.createForOperator(
          context.operatorId,
          appointmentId,
          notePayload(),
        ),
      );
      expect([400, 404]).toContain(error.statusCode);
    }
    expect(context.notes.records).toHaveLength(0);
  });

  it("allows notes after completion and updates only the owning operator's note", async () => {
    const context = buildContext();
    const appointment = context.addAppointment({ status: "completed" });
    const note = await context.service.createForOperator(
      context.operatorId,
      appointment.id,
      notePayload(),
    );

    const updated = await context.service.updateForOperator(
      context.operatorId,
      note.id,
      { content: "Updated plan: continue for four weeks." },
    );
    expect(updated.content).toBe("Updated plan: continue for four weeks.");
    expect(context.notes.audits.at(-1)?.action).toBe(
      "consultation_note.updated",
    );

    const foreignUpdate = await captureAppError(
      context.service.updateForOperator(
        context.otherOperatorId,
        note.id,
        { content: "Injected" },
      ),
    );
    expect(foreignUpdate).toMatchObject({ statusCode: 404 });
    expect(
      (await context.notes.findNoteById(note.id))?.content,
    ).toBe("Updated plan: continue for four weeks.");
  });
});

describe("ConsultationNoteService retrieval and download", () => {
  it("scopes patient and operator retrieval to ownership", async () => {
    const context = buildContext();
    const appointment = context.addAppointment();
    const note = await context.service.createForOperator(
      context.operatorId,
      appointment.id,
      notePayload(),
    );

    expect(
      (await context.service.getForPatient(context.patientId, note.id)).id,
    ).toBe(note.id);
    expect(
      (await context.service.getForOperator(context.operatorId, note.id)).id,
    ).toBe(note.id);
    expect(
      await context.service.listForPatient(context.otherPatientId, {}),
    ).toMatchObject({ items: [] });
    expect(
      await context.service.listForOperator(context.otherOperatorId, {}),
    ).toMatchObject({ items: [] });

    for (const operation of [
      context.service.getForPatient(context.otherPatientId, note.id),
      context.service.getForOperator(context.otherOperatorId, note.id),
    ]) {
      expect(await captureAppError(operation)).toMatchObject({
        statusCode: 404,
      });
    }
  });

  it("produces downloadable text for the patient and operator with audit entries", async () => {
    const context = buildContext();
    const appointment = context.addAppointment();
    const note = await context.service.createForOperator(
      context.operatorId,
      appointment.id,
      notePayload(),
    );

    const patientFile = await context.service.downloadForPatient(
      context.patientId,
      note.id,
    );
    expect(patientFile.fileName).toBe(`consultation-note-${note.id}.txt`);
    expect(patientFile.text).toContain("CareSync Consultation Note");
    expect(patientFile.text).toContain(note.id);
    expect(patientFile.text).toContain(appointment.id);
    expect(patientFile.text).toContain(appointment.startsAt.toISOString());
    expect(patientFile.text).toContain(notePayload().content);

    const operatorFile = await context.service.downloadForOperator(
      context.operatorId,
      note.id,
    );
    expect(operatorFile.text).toContain(notePayload().content);

    const downloadAudits = context.notes.audits.filter(
      (audit) => audit.action === "consultation_note.downloaded",
    );
    expect(downloadAudits).toHaveLength(2);
    expect(downloadAudits.map((audit) => audit.actorRole)).toEqual([
      "patient",
      "operator",
    ]);
    expect(JSON.stringify(downloadAudits)).not.toContain("chest tightness");

    const foreignDownload = await captureAppError(
      context.service.downloadForPatient(context.otherPatientId, note.id),
    );
    expect(foreignDownload).toMatchObject({ statusCode: 404 });
  });

  it("validates note payloads, ids, and list queries", async () => {
    const context = buildContext();
    const appointment = context.addAppointment();
    for (const payload of [
      {},
      { content: "" },
      { content: "x".repeat(10_001) },
      { content: "Synthetic", patientId: context.otherPatientId },
      { content: "Synthetic", operatorId: context.otherOperatorId },
    ]) {
      expect(
        await captureAppError(
          context.service.createForOperator(
            context.operatorId,
            appointment.id,
            payload,
          ),
        ),
      ).toMatchObject({ statusCode: 400, code: "VALIDATION_ERROR" });
    }
    expect(
      await captureAppError(
        context.service.getForPatient(context.patientId, "not-an-id"),
      ),
    ).toMatchObject({ statusCode: 400 });
    expect(
      await captureAppError(
        context.service.listForPatient(context.patientId, { limit: "51" }),
      ),
    ).toMatchObject({ statusCode: 400 });
  });
});
