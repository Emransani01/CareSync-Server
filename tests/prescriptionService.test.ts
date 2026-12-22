import { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import type { AppointmentRecord } from "../src/appointments/appointmentRepository.js";
import { PrescriptionService } from "../src/clinical/prescriptionService.js";
import type { AppointmentStatus } from "../src/models/shared/enums.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryPrescriptionRepository } from "./helpers/inMemoryPrescriptionRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-09-10T08:00:00.000Z");

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function buildContext() {
  const prescriptions = new InMemoryPrescriptionRepository();
  const scheduling = new InMemorySchedulingRepository(() => NOW);
  const appointments = new InMemoryAppointmentRepository(
    scheduling,
    () => NOW,
  );
  const service = new PrescriptionService({
    repository: prescriptions,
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
    prescriptions,
    appointments,
    service,
    patientId,
    otherPatientId,
    operatorId,
    otherOperatorId,
    addAppointment,
  };
}

function prescriptionPayload(overrides: Record<string, unknown> = {}) {
  return {
    diagnosis: "Acute bacterial sinusitis",
    medications: [
      {
        name: "Amoxicillin",
        dosage: "500 mg",
        frequency: "Twice daily",
        duration: "7 days",
        instructions: "After food",
      },
      {
        name: "Paracetamol",
        dosage: "500 mg",
        frequency: "As needed",
      },
    ],
    advice: "Hydration and rest.",
    followUpAt: "2026-09-17T08:00:00.000Z",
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

describe("PrescriptionService issuing", () => {
  it("issues a prescription for the operator's consultation with persisted context", async () => {
    const context = buildContext();
    const appointment = context.addAppointment({ status: "in_progress" });

    const prescription = await context.service.createForOperator(
      context.operatorId,
      appointment.id,
      prescriptionPayload(),
    );
    expect(prescription).toMatchObject({
      appointmentId: appointment.id,
      patientId: context.patientId,
      operatorId: context.operatorId,
      clinicId: appointment.clinicId,
      departmentId: appointment.departmentId,
      diagnosis: "Acute bacterial sinusitis",
      advice: "Hydration and rest.",
      followUpAt: "2026-09-17T08:00:00.000Z",
      issuedAt: NOW.toISOString(),
    });
    expect(prescription.medications).toEqual([
      {
        name: "Amoxicillin",
        dosage: "500 mg",
        frequency: "Twice daily",
        duration: "7 days",
        instructions: "After food",
      },
      {
        name: "Paracetamol",
        dosage: "500 mg",
        frequency: "As needed",
      },
    ]);
    expect(context.prescriptions.audits.at(-1)).toMatchObject({
      actorId: context.operatorId,
      actorRole: "operator",
      action: "prescription.issued",
      entityType: "Prescription",
    });
    // Medication names never appear in audit summaries.
    expect(JSON.stringify(context.prescriptions.audits)).not.toContain(
      "Amoxicillin",
    );
    expect(JSON.stringify(context.prescriptions.audits)).not.toContain(
      "sinusitis",
    );
  });

  it("rejects appointments that are not in consultation, not owned, or missing", async () => {
    const context = buildContext();
    for (const status of [
      "pending",
      "confirmed",
      "cancelled",
    ] as const) {
      const appointment = context.addAppointment({ status });
      const error = await captureAppError(
        context.service.createForOperator(
          context.operatorId,
          appointment.id,
          prescriptionPayload(),
        ),
      );
      expect(error).toMatchObject({
        statusCode: 409,
        code: "PRESCRIPTION_NOT_ALLOWED",
      });
    }

    const foreignAppointment = context.addAppointment({
      operatorId: context.otherOperatorId,
      status: "in_progress",
    });
    for (const appointmentId of [
      foreignAppointment.id,
      newId(),
      "not-an-id",
    ]) {
      const error = await captureAppError(
        context.service.createForOperator(
          context.operatorId,
          appointmentId,
          prescriptionPayload(),
        ),
      );
      expect([400, 404]).toContain(error.statusCode);
    }
    expect(context.prescriptions.records).toHaveLength(0);
  });

  it("allows issuing after the consultation is completed", async () => {
    const context = buildContext();
    const appointment = context.addAppointment({ status: "completed" });
    await expect(
      context.service.createForOperator(
        context.operatorId,
        appointment.id,
        prescriptionPayload(),
      ),
    ).resolves.toMatchObject({ appointmentId: appointment.id });
  });

  it("validates prescription payloads strictly", async () => {
    const context = buildContext();
    const appointment = context.addAppointment({ status: "in_progress" });
    for (const payload of [
      {},
      prescriptionPayload({ medications: [] }),
      prescriptionPayload({
        medications: [{ name: "Amoxicillin" }],
      }),
      prescriptionPayload({
        medications: Array.from({ length: 31 }, (_, index) => ({
          name: `Medication ${index}`,
          dosage: "1",
          frequency: "daily",
        })),
      }),
      prescriptionPayload({ followUpAt: "2026-09-17" }),
      prescriptionPayload({ patientId: context.otherPatientId }),
      prescriptionPayload({ operatorId: context.otherOperatorId }),
      prescriptionPayload({ appointmentId: appointment.id }),
      prescriptionPayload({ medications: [{ ...prescriptionPayload().medications[0], extra: true }] }),
    ]) {
      const error = await captureAppError(
        context.service.createForOperator(
          context.operatorId,
          appointment.id,
          payload,
        ),
      );
      expect(error).toMatchObject({
        statusCode: 400,
        code: "VALIDATION_ERROR",
      });
    }
    expect(context.prescriptions.records).toHaveLength(0);
  });
});

describe("PrescriptionService retrieval", () => {
  it("scopes patient retrieval to the recorded patient", async () => {
    const context = buildContext();
    const appointment = context.addAppointment({ status: "in_progress" });
    const prescription = await context.service.createForOperator(
      context.operatorId,
      appointment.id,
      prescriptionPayload(),
    );

    const list = await context.service.listForPatient(context.patientId, {});
    expect(list.items.map((item) => item.id)).toEqual([prescription.id]);
    expect(
      (await context.service.getForPatient(context.patientId, prescription.id))
        .id,
    ).toBe(prescription.id);

    const otherList = await context.service.listForPatient(
      context.otherPatientId,
      {},
    );
    expect(otherList.items).toEqual([]);
    const foreign = await captureAppError(
      context.service.getForPatient(context.otherPatientId, prescription.id),
    );
    expect(foreign).toMatchObject({ statusCode: 404 });
  });

  it("scopes operator retrieval to issued prescriptions and supports appointment filtering", async () => {
    const context = buildContext();
    const firstAppointment = context.addAppointment({ status: "in_progress" });
    const secondAppointment = context.addAppointment({ status: "completed" });
    const first = await context.service.createForOperator(
      context.operatorId,
      firstAppointment.id,
      prescriptionPayload(),
    );
    const second = await context.service.createForOperator(
      context.operatorId,
      secondAppointment.id,
      prescriptionPayload(),
    );

    const all = await context.service.listForOperator(context.operatorId, {});
    expect(all.items.map((item) => item.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    const filtered = await context.service.listForOperator(
      context.operatorId,
      { appointmentId: firstAppointment.id },
    );
    expect(filtered.items.map((item) => item.id)).toEqual([first.id]);

    expect(
      (
        await context.service.getForOperator(
          context.operatorId,
          second.id,
        )
      ).id,
    ).toBe(second.id);
    const foreign = await captureAppError(
      context.service.getForOperator(context.otherOperatorId, first.id),
    );
    expect(foreign).toMatchObject({ statusCode: 404 });
    expect(
      await context.service.listForOperator(context.otherOperatorId, {}),
    ).toMatchObject({ items: [] });
  });
});
