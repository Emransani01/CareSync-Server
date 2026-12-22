import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { AppointmentRepository } from "../appointments/appointmentRepository.js";
import type { AppointmentStatus } from "../models/shared/enums.js";
import {
  buildPaginationMetadata,
  computeSkip,
} from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  clinicalPatientParamSchema,
  clinicalRecordCreateSchema,
  clinicalRecordIdParamSchema,
  clinicalRecordListQuerySchema,
  type ClinicalRecordCreateInput,
} from "../validation/clinicalRecord.schemas.js";
import {
  toClinicalRecordDto,
  type ClinicalRecordDto,
} from "./clinicalRecordDtos.js";
import { clinicalRecordAccessDenied } from "./clinicalRecordErrors.js";
import type { ClinicalRecordRepository } from "./clinicalRecordRepository.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";

export interface ClinicalRecordServiceDependencies {
  repository: ClinicalRecordRepository;
  appointments: Pick<
    AppointmentRepository,
    "findAppointmentById" | "listAppointments"
  >;
  now?: () => Date;
}

export interface ClinicalRecordListResult {
  items: ClinicalRecordDto[];
  pagination: PaginationMetadata;
}

/**
 * A treatment relationship exists when the operator has any non-cancelled
 * appointment (including completed history) with the patient.
 */
const TREATMENT_RELATIONSHIP_STATUSES: readonly AppointmentStatus[] = [
  "pending",
  "confirmed",
  "in_progress",
  "completed",
];

export class ClinicalRecordService {
  private readonly repository: ClinicalRecordRepository;
  private readonly appointments: ClinicalRecordServiceDependencies["appointments"];
  private readonly now: () => Date;

  constructor(dependencies: ClinicalRecordServiceDependencies) {
    this.repository = dependencies.repository;
    this.appointments = dependencies.appointments;
    this.now = dependencies.now ?? (() => new Date());
  }

  private async assertOperatorPatientAccess(
    operatorId: string,
    patientId: string,
  ): Promise<void> {
    const result = await this.appointments.listAppointments({
      operatorId,
      patientId,
      statuses: TREATMENT_RELATIONSHIP_STATUSES,
      skip: 0,
      limit: 1,
    });
    if (result.items.length === 0) {
      throw clinicalRecordAccessDenied();
    }
  }

  /**
   * Validates that an optional appointment belongs to the patient (and, for
   * operator-authored records, to the acting operator). Returns the normalized
   * id or undefined.
   */
  private async validateAppointmentAssociation(input: {
    appointmentId?: string;
    patientId: string;
    operatorId?: string;
  }): Promise<string | undefined> {
    if (input.appointmentId === undefined) {
      return undefined;
    }
    const appointmentId = input.appointmentId.toLowerCase();
    const appointment =
      await this.appointments.findAppointmentById(appointmentId);
    if (
      !appointment ||
      appointment.patientId !== input.patientId ||
      (input.operatorId !== undefined &&
        appointment.operatorId !== input.operatorId)
    ) {
      throw clinicalRecordAccessDenied();
    }
    return appointmentId;
  }

  private async persist(input: {
    patientId: string;
    recordedBy: string;
    recordedByRole: "patient" | "operator";
    values: ClinicalRecordCreateInput;
  }): Promise<ClinicalRecordDto> {
    const appointmentId = await this.validateAppointmentAssociation({
      ...(input.values.appointmentId !== undefined
        ? { appointmentId: input.values.appointmentId }
        : {}),
      patientId: input.patientId,
      ...(input.recordedByRole === "operator"
        ? { operatorId: input.recordedBy }
        : {}),
    });
    const record = await this.repository.createRecord({
      patientId: input.patientId,
      ...(appointmentId !== undefined ? { appointmentId } : {}),
      recordedBy: input.recordedBy,
      recordedByRole: input.recordedByRole,
      recordType: input.values.recordType,
      title: input.values.title,
      ...(input.values.description !== undefined
        ? { description: input.values.description }
        : {}),
      symptoms: [...input.values.symptoms],
      ...(input.values.severity !== undefined
        ? { severity: input.values.severity }
        : {}),
      ...(input.values.onsetAt !== undefined
        ? { onsetAt: input.values.onsetAt }
        : {}),
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: input.recordedBy,
        actorRole: input.recordedByRole,
        action: "clinical_record.created",
        entityType: "ClinicalRecord",
        redactedSummary: buildAuditSummary("Clinical record created", {
          recordType: input.values.recordType,
          recordedByRole: input.recordedByRole,
          symptomCount: input.values.symptoms.length,
          hasAppointment: appointmentId !== undefined,
        }),
      },
    });
    return toClinicalRecordDto(record);
  }

  async createForPatient(
    patientId: string,
    rawInput: unknown,
  ): Promise<ClinicalRecordDto> {
    const values = parseWithZod(clinicalRecordCreateSchema, rawInput);
    return this.persist({
      patientId,
      recordedBy: patientId,
      recordedByRole: "patient",
      values,
    });
  }

  private async list(
    patientId: string,
    rawQuery: unknown,
  ): Promise<ClinicalRecordListResult> {
    const query = parseWithZod(clinicalRecordListQuerySchema, rawQuery ?? {});
    const result = await this.repository.listRecordsByPatient({
      patientId,
      ...(query.recordType !== undefined
        ? { recordType: query.recordType }
        : {}),
      skip: computeSkip(query.page, query.limit),
      limit: query.limit,
    });
    return {
      items: result.items.map(toClinicalRecordDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async listForPatient(
    patientId: string,
    rawQuery: unknown,
  ): Promise<ClinicalRecordListResult> {
    return this.list(patientId, rawQuery);
  }

  async getForPatient(
    patientId: string,
    rawRecordId: unknown,
  ): Promise<ClinicalRecordDto> {
    const recordId = parseWithZod(
      clinicalRecordIdParamSchema,
      rawRecordId,
    ).toLowerCase();
    const record = await this.repository.findRecordById(recordId);
    if (!record || record.patientId !== patientId) {
      throw clinicalRecordAccessDenied();
    }
    return toClinicalRecordDto(record);
  }

  async createForOperator(
    operatorId: string,
    rawPatientId: unknown,
    rawInput: unknown,
  ): Promise<ClinicalRecordDto> {
    const patientId = parseWithZod(
      clinicalPatientParamSchema,
      rawPatientId,
    ).toLowerCase();
    await this.assertOperatorPatientAccess(operatorId, patientId);
    const values = parseWithZod(clinicalRecordCreateSchema, rawInput);
    return this.persist({
      patientId,
      recordedBy: operatorId,
      recordedByRole: "operator",
      values,
    });
  }

  async listForOperator(
    operatorId: string,
    rawPatientId: unknown,
    rawQuery: unknown,
  ): Promise<ClinicalRecordListResult> {
    const patientId = parseWithZod(
      clinicalPatientParamSchema,
      rawPatientId,
    ).toLowerCase();
    await this.assertOperatorPatientAccess(operatorId, patientId);
    return this.list(patientId, rawQuery);
  }

  async getForOperator(
    operatorId: string,
    rawRecordId: unknown,
  ): Promise<ClinicalRecordDto> {
    const recordId = parseWithZod(
      clinicalRecordIdParamSchema,
      rawRecordId,
    ).toLowerCase();
    const record = await this.repository.findRecordById(recordId);
    if (!record) {
      throw clinicalRecordAccessDenied();
    }
    await this.assertOperatorPatientAccess(operatorId, record.patientId);
    return toClinicalRecordDto(record);
  }
}
