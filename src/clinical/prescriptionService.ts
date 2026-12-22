import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { AppointmentRepository } from "../appointments/appointmentRepository.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import {
  buildPaginationMetadata,
  computeSkip,
} from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import { objectIdSchema } from "../validation/auth.schemas.js";
import {
  operatorPrescriptionListQuerySchema,
  prescriptionCreateSchema,
  prescriptionIdParamSchema,
  prescriptionListQuerySchema,
} from "../validation/prescription.schemas.js";
import {
  toPrescriptionDto,
  type PrescriptionDto,
} from "./prescriptionDtos.js";
import {
  prescriptionAccessDenied,
  prescriptionNotAllowed,
} from "./prescriptionErrors.js";
import type { PrescriptionRepository } from "./prescriptionRepository.js";

export interface PrescriptionServiceDependencies {
  repository: PrescriptionRepository;
  appointments: Pick<AppointmentRepository, "findAppointmentById">;
  now?: () => Date;
}

export interface PrescriptionListResult {
  items: PrescriptionDto[];
  pagination: PaginationMetadata;
}

export class PrescriptionService {
  private readonly repository: PrescriptionRepository;
  private readonly appointments: PrescriptionServiceDependencies["appointments"];
  private readonly now: () => Date;

  constructor(dependencies: PrescriptionServiceDependencies) {
    this.repository = dependencies.repository;
    this.appointments = dependencies.appointments;
    this.now = dependencies.now ?? (() => new Date());
  }

  /**
   * Issues a prescription for the operator's own consultation. Patient,
   * operator, clinic, and department context are copied from the persisted
   * appointment, never from the request body.
   */
  async createForOperator(
    operatorId: string,
    rawAppointmentId: unknown,
    rawInput: unknown,
  ): Promise<PrescriptionDto> {
    const appointmentId = parseWithZod(
      objectIdSchema,
      rawAppointmentId,
    ).toLowerCase();
    const input = parseWithZod(prescriptionCreateSchema, rawInput);
    const appointment =
      await this.appointments.findAppointmentById(appointmentId);
    if (!appointment || appointment.operatorId !== operatorId) {
      throw prescriptionAccessDenied();
    }
    if (
      appointment.status !== "in_progress" &&
      appointment.status !== "completed"
    ) {
      throw prescriptionNotAllowed();
    }

    const record = await this.repository.createPrescription({
      appointmentId,
      patientId: appointment.patientId,
      operatorId,
      clinicId: appointment.clinicId,
      departmentId: appointment.departmentId,
      ...(input.diagnosis !== undefined
        ? { diagnosis: input.diagnosis }
        : {}),
      medications: input.medications.map((medication) => ({
        name: medication.name,
        dosage: medication.dosage,
        frequency: medication.frequency,
        ...(medication.duration !== undefined
          ? { duration: medication.duration }
          : {}),
        ...(medication.instructions !== undefined
          ? { instructions: medication.instructions }
          : {}),
      })),
      ...(input.advice !== undefined ? { advice: input.advice } : {}),
      ...(input.followUpAt !== undefined
        ? { followUpAt: input.followUpAt }
        : {}),
      issuedAt: this.now(),
      audit: {
        actorType: "user",
        actorId: operatorId,
        actorRole: "operator",
        action: "prescription.issued",
        entityType: "Prescription",
        redactedSummary: buildAuditSummary("Prescription issued", {
          appointmentId,
          medicationCount: input.medications.length,
          hasDiagnosis: input.diagnosis !== undefined,
          hasFollowUp: input.followUpAt !== undefined,
        }),
      },
    });
    return toPrescriptionDto(record);
  }

  async listForOperator(
    operatorId: string,
    rawQuery: unknown,
  ): Promise<PrescriptionListResult> {
    const query = parseWithZod(
      operatorPrescriptionListQuerySchema,
      rawQuery ?? {},
    );
    const result = await this.repository.listPrescriptionsByOperator({
      operatorId,
      ...(query.appointmentId !== undefined
        ? { appointmentId: query.appointmentId.toLowerCase() }
        : {}),
      skip: computeSkip(query.page, query.limit),
      limit: query.limit,
    });
    return {
      items: result.items.map(toPrescriptionDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async getForOperator(
    operatorId: string,
    rawPrescriptionId: unknown,
  ): Promise<PrescriptionDto> {
    const prescriptionId = parseWithZod(
      prescriptionIdParamSchema,
      rawPrescriptionId,
    ).toLowerCase();
    const record = await this.repository.findPrescriptionById(prescriptionId);
    if (!record || record.operatorId !== operatorId) {
      throw prescriptionAccessDenied();
    }
    return toPrescriptionDto(record);
  }

  async listForPatient(
    patientId: string,
    rawQuery: unknown,
  ): Promise<PrescriptionListResult> {
    const query = parseWithZod(
      prescriptionListQuerySchema,
      rawQuery ?? {},
    );
    const result = await this.repository.listPrescriptionsByPatient({
      patientId,
      skip: computeSkip(query.page, query.limit),
      limit: query.limit,
    });
    return {
      items: result.items.map(toPrescriptionDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async getForPatient(
    patientId: string,
    rawPrescriptionId: unknown,
  ): Promise<PrescriptionDto> {
    const prescriptionId = parseWithZod(
      prescriptionIdParamSchema,
      rawPrescriptionId,
    ).toLowerCase();
    const record = await this.repository.findPrescriptionById(prescriptionId);
    if (!record || record.patientId !== patientId) {
      throw prescriptionAccessDenied();
    }
    return toPrescriptionDto(record);
  }
}
