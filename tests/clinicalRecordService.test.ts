import { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import { ClinicalRecordService } from "../src/clinical/clinicalRecordService.js";
import type { AppointmentStatus } from "../src/models/shared/enums.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryClinicalRecordRepository } from "./helpers/inMemoryClinicalRecordRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-09-10T08:00:00.000Z");

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function buildContext() {
  const clinical = new InMemoryClinicalRecordRepository();
  const scheduling = new InMemorySchedulingRepository(() => NOW);
  const appointments = new InMemoryAppointmentRepository(
    scheduling,
    () => NOW,
  );
  const service = new ClinicalRecordService({
    repository: clinical,
    appointments,
    now: () => NOW,
  });
  const patientId = newId();
  const otherPatientId = newId();
  const operatorId = newId();
  const otherOperatorId = newId();

  const addAppointment = (input: {
    patientId: string;
    operatorId: string;
    status?: AppointmentStatus;
    id?: string;
  }): AppointmentRecord => {
    const record: AppointmentRecord = {
      id: input.id ?? newId(),
      patientId: input.patientId,
      operatorId: input.operatorId,
      clinicId: newId(),
      departmentId: newId(),
      slotId: newId(),
      mode: "online",
      status: input.status ?? "confirmed",
      attendance: "not_marked",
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
    clinical,
    appointments,
    service,
    patientId,
    otherPatientId,
    operatorId,
    otherOperatorId,
    addAppointment,
  };
}

function historyPayload(overrides: Record<string, unknown> = {}) {
  return {
    recordType: "medical_history",
    title: "Hypertension history",
    description: "Diagnosed in 2020; managed with medication.",
    ...overrides,
  };
}

function symptomPayload(overrides: Record<string, unknown> = {}) {
  return {
    recordType: "symptom_log",
    title: "Morning symptoms",
    symptoms: ["Headache", "Nausea"],
    severity: "moderate",
    onsetAt: "2026-09-09T06:00:00.000Z",
    ...overrides,
  };
}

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

describe("ClinicalRecordService patient records", () => {
  it("creates history and symptom logs for the session patient and lists only owned records", async () => {
    const context = buildContext();
    const appointment = context.addAppointment({
      patientId: context.patientId,
      operatorId: context.operatorId,
    });

    const history = await context.service.createForPatient(
      context.patientId,
      historyPayload({ appointmentId: appointment.id }),
    );
    expect(history).toMatchObject({
      patientId: context.patientId,
      appointmentId: appointment.id,
      recordedBy: context.patientId,
      recordedByRole: "patient",
      recordType: "medical_history",
      symptoms: [],
    });

    const symptom = await context.service.createForPatient(
      context.patientId,
      symptomPayload(),
    );
    expect(symptom).toMatchObject({
      recordType: "symptom_log",
      symptoms: ["Headache", "Nausea"],
      severity: "moderate",
      onsetAt: "2026-09-09T06:00:00.000Z",
    });
    expect(context.clinical.audits.map((audit) => audit.action)).toEqual([
      "clinical_record.created",
      "clinical_record.created",
    ]);
    // Clinical content never appears in audit summaries.
    expect(JSON.stringify(context.clinical.audits)).not.toContain("Headache");
    expect(JSON.stringify(context.clinical.audits)).not.toContain(
      "Hypertension",
    );

    const list = await context.service.listForPatient(context.patientId, {});
    expect(list.items.map((item) => item.id).sort()).toEqual(
      [history.id, symptom.id].sort(),
    );
    expect(list.pagination).toMatchObject({ page: 1, limit: 20, totalItems: 2 });

    const filtered = await context.service.listForPatient(context.patientId, {
      recordType: "symptom_log",
    });
    expect(filtered.items.map((item) => item.id)).toEqual([symptom.id]);

    expect(
      (await context.service.getForPatient(context.patientId, symptom.id)).id,
    ).toBe(symptom.id);
    const foreign = await captureAppError(
      context.service.getForPatient(context.otherPatientId, symptom.id),
    );
    expect(foreign).toMatchObject({
      statusCode: 404,
      code: "RESOURCE_NOT_FOUND",
    });
    expect(
      await context.service.listForPatient(context.otherPatientId, {}),
    ).toMatchObject({ items: [] });
  });

  it("rejects an appointment that does not belong to the patient", async () => {
    const context = buildContext();
    const foreignAppointment = context.addAppointment({
      patientId: context.otherPatientId,
      operatorId: context.operatorId,
    });
    const error = await captureAppError(
      context.service.createForPatient(context.patientId, {
        ...historyPayload(),
        appointmentId: foreignAppointment.id,
      }),
    );
    expect(error).toMatchObject({
      statusCode: 404,
      code: "RESOURCE_NOT_FOUND",
    });
    expect(context.clinical.records).toHaveLength(0);
  });

  it("validates payloads strictly", async () => {
    const context = buildContext();
    for (const payload of [
      {},
      historyPayload({ recordType: "diagnosis" }),
      historyPayload({ title: "" }),
      historyPayload({ unknownField: true }),
      symptomPayload({ symptoms: [] }),
      symptomPayload({ symptoms: ["Headache", "headache"] }),
      symptomPayload({ symptoms: ["x".repeat(201)] }),
      historyPayload({ severity: "mild" }),
      symptomPayload({ severity: "critical" }),
      symptomPayload({ onsetAt: "2026-09-09" }),
      historyPayload({ appointmentId: "not-an-id" }),
      symptomPayload({ symptoms: Array.from({ length: 31 }, (_, i) => `s${i}`) }),
    ]) {
      const error = await captureAppError(
        context.service.createForPatient(context.patientId, payload),
      );
      expect(error).toMatchObject({
        statusCode: 400,
        code: "VALIDATION_ERROR",
      });
    }
    expect(context.clinical.records).toHaveLength(0);

    const badQuery = await captureAppError(
      context.service.listForPatient(context.patientId, { limit: "51" }),
    );
    expect(badQuery).toMatchObject({ statusCode: 400 });
  });
});

describe("ClinicalRecordService operator authorization", () => {
  it("allows operators with a treatment relationship to read and author records", async () => {
    const context = buildContext();
    const appointment = context.addAppointment({
      patientId: context.patientId,
      operatorId: context.operatorId,
      status: "completed",
    });
    const patientRecord = await context.service.createForPatient(
      context.patientId,
      historyPayload(),
    );

    const list = await context.service.listForOperator(
      context.operatorId,
      context.patientId,
      {},
    );
    expect(list.items.map((item) => item.id)).toEqual([patientRecord.id]);

    const created = await context.service.createForOperator(
      context.operatorId,
      context.patientId,
      symptomPayload({ appointmentId: appointment.id }),
    );
    expect(created).toMatchObject({
      patientId: context.patientId,
      appointmentId: appointment.id,
      recordedBy: context.operatorId,
      recordedByRole: "operator",
    });

    expect(
      (
        await context.service.getForOperator(
          context.operatorId,
          patientRecord.id,
        )
      ).id,
    ).toBe(patientRecord.id);
  });

  it("denies operators without a non-cancelled appointment relationship", async () => {
    const context = buildContext();
    const record = await context.service.createForPatient(
      context.patientId,
      historyPayload(),
    );
    context.addAppointment({
      patientId: context.patientId,
      operatorId: context.otherOperatorId,
      status: "cancelled",
    });

    for (const operation of [
      context.service.listForOperator(
        context.otherOperatorId,
        context.patientId,
        {},
      ),
      context.service.createForOperator(
        context.otherOperatorId,
        context.patientId,
        historyPayload(),
      ),
      context.service.getForOperator(
        context.otherOperatorId,
        record.id,
      ),
    ]) {
      const error = await captureAppError(operation);
      expect(error).toMatchObject({
        statusCode: 404,
        code: "RESOURCE_NOT_FOUND",
      });
    }
  });

  it("rejects an appointment that belongs to another operator or patient", async () => {
    const context = buildContext();
    context.addAppointment({
      patientId: context.patientId,
      operatorId: context.operatorId,
    });
    const otherOperatorAppointment = context.addAppointment({
      patientId: context.patientId,
      operatorId: context.otherOperatorId,
    });
    const otherPatientAppointment = context.addAppointment({
      patientId: context.otherPatientId,
      operatorId: context.operatorId,
    });

    for (const appointmentId of [
      otherOperatorAppointment.id,
      otherPatientAppointment.id,
    ]) {
      const error = await captureAppError(
        context.service.createForOperator(
          context.operatorId,
          context.patientId,
          symptomPayload({ appointmentId }),
        ),
      );
      expect(error).toMatchObject({ statusCode: 404 });
    }
    expect(context.clinical.records).toHaveLength(0);
  });
});
