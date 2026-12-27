import { buildAuditSummary, hashRequestPayload } from "../audit/auditRedaction.js";
import type { AuditLogRepository } from "../audit/auditRepository.js";
import {
  isOnlinePaymentMethod,
  type AppointmentStatus,
} from "../models/shared/enums.js";
import {
  notifySafely,
  type NotificationSink,
} from "../notifications/notificationSink.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";
import type { PaymentRepository } from "../payments/paymentRepository.js";
import { hasOutstandingCapturedBalance } from "../payments/paymentStates.js";
import type { ScheduleLockService } from "../scheduling/scheduleLockService.js";
import { buildPagination } from "../scheduling/schedulingDtos.js";
import {
  DEFAULT_SCHEDULING_TIMEZONE,
  dhakaDateKey,
  dhakaDayRange,
} from "../scheduling/time.js";
import { AppError } from "../utils/appError.js";
import { logger } from "../utils/logger.js";
import { computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  adminAppointmentListQuerySchema,
  appointmentAttendanceSchema,
  appointmentCancelSchema,
  appointmentCreateSchema,
  appointmentListQuerySchema,
  appointmentRescheduleSchema,
  operatorAppointmentListQuerySchema,
  operatorQueueQuerySchema,
} from "../validation/appointment.schemas.js";
import { objectIdSchema } from "../validation/auth.schemas.js";
import {
  appointmentHoldExpired,
  appointmentIdempotencyConflict,
  appointmentInvalidState,
  appointmentNotCancellable,
  appointmentNotConfirmable,
  appointmentNotFound,
  appointmentNotReschedulable,
  appointmentRefundRequired,
  slotInPast,
  slotNotFound,
  slotUnavailable,
} from "./appointmentErrors.js";
import {
  toAppointmentDto,
  type AppointmentDto,
  type PaginatedAppointmentsDto,
  type QueueAppointmentDto,
} from "./appointmentDtos.js";
import {
  HOLD_EXPIRED_CANCELLATION_REASON,
  ONLINE_HOLD_DURATION_MS,
  RESCHEDULED_CANCELLATION_REASON,
  type AppointmentBookingContext,
  type AppointmentRecord,
  type AppointmentRepository,
  type PendingAppointmentAudit,
} from "./appointmentRepository.js";

export interface AppointmentServiceDependencies {
  repository: AppointmentRepository;
  lockService: Pick<ScheduleLockService, "acquireLease" | "releaseLease">;
  /**
   * Payment lookup used to prevent cancelling an appointment that still holds
   * an unrefunded captured balance. Production always wires this dependency.
   */
  payments?: Pick<PaymentRepository, "findPaymentsByAppointmentId">;
  /**
   * Append-only audit sink for admin oversight reads. Production always wires
   * this dependency; admin reads fail closed if the audit write fails.
   */
  audit?: Pick<AuditLogRepository, "append">;
  notifier?: NotificationSink;
  now?: () => Date;
}

export type AppointmentActorRole = "patient" | "operator";

function normalizeId(value: string): string {
  return value.toLowerCase();
}

export class AppointmentService {
  private readonly repository: AppointmentRepository;
  private readonly lockService: Pick<
    ScheduleLockService,
    "acquireLease" | "releaseLease"
  >;
  private readonly payments:
    | Pick<PaymentRepository, "findPaymentsByAppointmentId">
    | undefined;
  private readonly audit: Pick<AuditLogRepository, "append"> | undefined;
  private readonly notifier: NotificationSink | undefined;
  private readonly now: () => Date;

  constructor(dependencies: AppointmentServiceDependencies) {
    this.repository = dependencies.repository;
    this.lockService = dependencies.lockService;
    this.payments = dependencies.payments;
    this.audit = dependencies.audit;
    this.notifier = dependencies.notifier;
    this.now = dependencies.now ?? (() => new Date());
  }

  private async notifyAppointment(
    record: AppointmentRecord,
    title: string,
    message: string,
  ): Promise<void> {
    const base = {
      type: "appointment" as const,
      title,
      relatedEntityType: "Appointment",
      relatedEntityId: record.id,
    };
    await Promise.all([
      notifySafely(this.notifier, {
        ...base,
        userId: record.patientId,
        message,
      }),
      notifySafely(this.notifier, {
        ...base,
        userId: record.operatorId,
        message,
      }),
    ]);
  }

  private async withOperatorLocks<T>(
    operatorIds: readonly string[],
    operation: () => Promise<T>,
  ): Promise<T> {
    const uniqueSorted = [...new Set(operatorIds)].sort();
    const acquired: Array<{ operatorId: string; ownerToken: string }> = [];
    try {
      for (const operatorId of uniqueSorted) {
        const lease = await this.lockService.acquireLease(operatorId);
        acquired.push({ operatorId, ownerToken: lease.ownerToken });
      }
      return await operation();
    } finally {
      for (const lease of acquired.reverse()) {
        try {
          await this.lockService.releaseLease(lease.operatorId, lease.ownerToken);
        } catch (error) {
          logger.warn("Failed to release operator schedule lock", {
            operatorId: lease.operatorId,
            errorName: error instanceof Error ? error.name : "UnknownError",
          });
        }
      }
    }
  }

  private holdExpiredAudit(slotId: string): PendingAppointmentAudit {
    return {
      actorType: "system",
      action: "appointment.hold_expired",
      entityType: "Appointment",
      redactedSummary: buildAuditSummary("Online booking hold expired", {
        slotId,
      }),
    };
  }

  private assertBookingEligible(
    context: AppointmentBookingContext,
    now: Date,
  ): void {
    const { slot, operatorAccount, operatorProfile, clinic } = context;
    // Matches public discovery and getPublicProfile: real directory records
    // require an unexpired admin approval, while demo records are unaffected.
    const directoryApprovalValid =
      operatorProfile !== null &&
      (operatorProfile.directoryRecordType !== "real" ||
        (operatorProfile.directoryReviewStatus === "approved" &&
          operatorProfile.directoryApprovalExpiresAt !== undefined &&
          operatorProfile.directoryApprovalExpiresAt.getTime() > now.getTime()));
    const eligible =
      operatorAccount !== null &&
      operatorAccount.role === "operator" &&
      operatorAccount.status === "active" &&
      operatorProfile !== null &&
      operatorProfile.verificationStatus === "verified" &&
      directoryApprovalValid &&
      operatorProfile.clinicIds.includes(slot.clinicId) &&
      clinic !== null &&
      clinic.verificationStatus === "verified";
    if (!eligible) {
      throw slotUnavailable();
    }
  }

  private assertSlotLooksAvailable(
    context: AppointmentBookingContext,
    now: Date,
  ): void {
    const { slot } = context;
    if (slot.startsAt.getTime() <= now.getTime()) {
      throw slotUnavailable();
    }
    if (slot.status === "available") {
      return;
    }
    if (
      slot.status === "held" &&
      slot.heldUntil !== undefined &&
      slot.heldUntil.getTime() <= now.getTime()
    ) {
      // Stale hold: the repository releases it atomically under the lock.
      return;
    }
    throw slotUnavailable();
  }

  private assertOwnership(
    record: AppointmentRecord,
    actorId: string,
    role: AppointmentActorRole,
  ): void {
    const owns =
      role === "patient"
        ? record.patientId === actorId
        : record.operatorId === actorId;
    if (!owns) {
      throw appointmentNotFound();
    }
  }

  private resolveRange(query: {
    date?: string;
    from?: Date;
    to?: Date;
  }): { startsAtFrom?: Date; startsAtTo?: Date } {
    if (query.date) {
      const range = dhakaDayRange(query.date);
      return { startsAtFrom: range.start, startsAtTo: range.end };
    }
    return {
      ...(query.from ? { startsAtFrom: query.from } : {}),
      ...(query.to ? { startsAtTo: query.to } : {}),
    };
  }

  async createAppointment(
    patientId: string,
    rawInput: unknown,
  ): Promise<AppointmentDto> {
    const input = parseWithZod(appointmentCreateSchema, rawInput);
    const preContext = await this.repository.findBookingContext(input.slotId);
    if (!preContext) {
      throw slotNotFound();
    }
    const preNow = this.now();
    this.assertBookingEligible(preContext, preNow);
    // With an idempotency key the repository resolves replay/conflict before
    // slot availability checks so a retry of a successful booking still
    // returns the original appointment.
    if (input.idempotencyKey === undefined) {
      this.assertSlotLooksAvailable(preContext, preNow);
    }

    const operatorId = preContext.slot.operatorId;
    return this.withOperatorLocks([operatorId], async () => {
      const now = this.now();
      const onlinePayment = isOnlinePaymentMethod(input.paymentMethod);
      const holdExpiresAt = onlinePayment
        ? new Date(now.getTime() + ONLINE_HOLD_DURATION_MS)
        : undefined;
      const bookingType = onlinePayment ? "online" : "pay_at_clinic";
      const idempotency = input.idempotencyKey
        ? {
            key: input.idempotencyKey,
            requestHash: hashRequestPayload({
              slotId: normalizeId(input.slotId),
              paymentMethod: input.paymentMethod,
            }),
          }
        : undefined;

      const result = await this.repository.createAppointment({
        patientId,
        slotId: input.slotId,
        paymentMethod: input.paymentMethod,
        now,
        ...(holdExpiresAt ? { holdExpiresAt } : {}),
        ...(idempotency ? { idempotency } : {}),
        audit: {
          actorType: "user",
          actorId: patientId,
          actorRole: "patient",
          action: "appointment.created",
          entityType: "Appointment",
          redactedSummary: buildAuditSummary("Appointment created", {
            slotId: input.slotId,
            bookingType,
            ...(holdExpiresAt
              ? { holdExpiresAt: holdExpiresAt.toISOString() }
              : {}),
          }),
        },
        holdExpiredAudit: this.holdExpiredAudit(input.slotId),
      });

      switch (result.status) {
        case "created":
          await this.notifyAppointment(
            result.appointment,
            "Appointment booked",
            `Appointment ${result.appointment.id} has been created.`,
          );
          return toAppointmentDto(result.appointment);
        case "idempotent-replay":
          return toAppointmentDto(result.appointment);
        case "idempotency-conflict":
          throw appointmentIdempotencyConflict();
        case "slot-not-found":
          throw slotNotFound();
        case "slot-unavailable":
          throw slotUnavailable();
        case "slot-in-past":
          throw slotInPast();
      }
    });
  }

  async getAppointmentForActor(
    actorId: string,
    role: AppointmentActorRole,
    appointmentId: string,
  ): Promise<AppointmentDto> {
    const id = parseWithZod(objectIdSchema, appointmentId);
    const record = await this.repository.findAppointmentById(id);
    if (!record) {
      throw appointmentNotFound();
    }
    this.assertOwnership(record, actorId, role);
    return toAppointmentDto(record);
  }

  async listPatientAppointments(
    patientId: string,
    rawQuery: unknown,
  ): Promise<PaginatedAppointmentsDto> {
    const query = parseWithZod(appointmentListQuerySchema, rawQuery);
    const range = this.resolveRange(query);
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listAppointments({
      patientId,
      ...(query.status ? { statuses: [query.status] } : {}),
      ...range,
      skip,
      limit: query.limit,
      sortDirection: query.sort,
    });
    return {
      items: result.items.map(toAppointmentDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async listOperatorAppointments(
    operatorId: string,
    rawQuery: unknown,
  ): Promise<PaginatedAppointmentsDto> {
    const query = parseWithZod(operatorAppointmentListQuerySchema, rawQuery);
    const range = this.resolveRange(query);
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listAppointments({
      operatorId,
      ...(query.patientId ? { patientId: query.patientId } : {}),
      ...(query.status ? { statuses: [query.status] } : {}),
      ...range,
      skip,
      limit: query.limit,
      sortDirection: query.sort,
    });
    return {
      items: result.items.map(toAppointmentDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  /**
   * Admin-only platform-wide appointment oversight list. The audit record is
   * metadata-only (filters and counts) and never includes patient-entered text.
   */
  async listAdminAppointments(
    adminId: string,
    rawQuery: unknown,
  ): Promise<PaginatedAppointmentsDto> {
    const query = parseWithZod(adminAppointmentListQuerySchema, rawQuery ?? {});
    const range = this.resolveRange(query);
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listAppointments({
      ...(query.patientId ? { patientId: query.patientId } : {}),
      ...(query.operatorId ? { operatorId: query.operatorId } : {}),
      ...(query.clinicId ? { clinicId: query.clinicId } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.status ? { statuses: [query.status] } : {}),
      ...range,
      skip,
      limit: query.limit,
      sortDirection: query.sort,
    });
    if (this.audit) {
      await this.audit.append({
        actorType: "user",
        actorId: adminId,
        actorRole: "admin",
        action: "admin.appointments_listed",
        entityType: "User",
        entityId: adminId,
        redactedSummary: buildAuditSummary("Admin viewed appointment list", {
          ...(query.status ? { status: query.status } : {}),
          ...(query.patientId ? { patientId: query.patientId } : {}),
          ...(query.operatorId ? { operatorId: query.operatorId } : {}),
          ...(query.clinicId ? { clinicId: query.clinicId } : {}),
          ...(query.departmentId ? { departmentId: query.departmentId } : {}),
          ...(query.date ? { date: query.date } : {}),
          ...(query.from ? { from: query.from.toISOString() } : {}),
          ...(query.to ? { to: query.to.toISOString() } : {}),
          page: query.page,
          limit: query.limit,
          totalItems: result.totalItems,
        }),
      });
    }
    return {
      items: result.items.map(toAppointmentDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  /**
   * Admin-only appointment detail lookup across all patients and operators.
   * Access is recorded as a metadata-only audit event before data is returned.
   */
  async getAdminAppointment(
    adminId: string,
    rawAppointmentId: unknown,
  ): Promise<AppointmentDto> {
    const id = parseWithZod(objectIdSchema, rawAppointmentId);
    const record = await this.repository.findAppointmentById(id);
    if (!record) {
      throw appointmentNotFound();
    }
    if (this.audit) {
      await this.audit.append({
        actorType: "user",
        actorId: adminId,
        actorRole: "admin",
        action: "admin.appointment_viewed",
        entityType: "Appointment",
        entityId: record.id,
        redactedSummary: buildAuditSummary("Admin viewed appointment details", {
          appointmentId: record.id,
          status: record.status,
        }),
      });
    }
    return toAppointmentDto(record);
  }

  async getOperatorQueue(
    operatorId: string,
    rawQuery: unknown,
  ): Promise<{
    date: string;
    timezone: typeof DEFAULT_SCHEDULING_TIMEZONE;
    items: QueueAppointmentDto[];
    totalItems: number;
  }> {
    const query = parseWithZod(operatorQueueQuerySchema, rawQuery);
    const now = this.now();
    const date = query.date ?? dhakaDateKey(now);
    const range = dhakaDayRange(date);
    const activeStatuses: readonly AppointmentStatus[] = [
      "pending",
      "confirmed",
      "in_progress",
    ];
    const result = await this.repository.listAppointments({
      operatorId,
      statuses: activeStatuses,
      startsAtFrom: range.start,
      startsAtTo: range.end,
      skip: 0,
      limit: 200,
      sortDirection: "asc",
    });
    return {
      date,
      timezone: DEFAULT_SCHEDULING_TIMEZONE,
      items: result.items.map((record, index) => ({
        ...toAppointmentDto(record),
        queuePosition: index + 1,
      })),
      // True number of matching appointments, independent of the page cap.
      totalItems: result.totalItems,
    };
  }

  async cancelAppointment(
    actorId: string,
    role: AppointmentActorRole,
    appointmentId: string,
    rawInput: unknown,
  ): Promise<AppointmentDto> {
    const id = parseWithZod(objectIdSchema, appointmentId);
    const input = parseWithZod(appointmentCancelSchema, rawInput ?? {});
    const existing = await this.repository.findAppointmentById(id);
    if (!existing) {
      throw appointmentNotFound();
    }
    this.assertOwnership(existing, actorId, role);

    return this.withOperatorLocks([existing.operatorId], async () => {
      // Cancellation must never strand captured money. Block while any settled
      // payment still has an unrefunded balance; refunds remain explicit,
      // administrator-driven ledger operations (no automatic provider calls).
      if (
        this.payments &&
        (existing.status === "pending" || existing.status === "confirmed")
      ) {
        const payments = await this.payments.findPaymentsByAppointmentId(id);
        if (payments.some(hasOutstandingCapturedBalance)) {
          throw appointmentRefundRequired();
        }
      }
      const now = this.now();
      const audit: AuditLogInput = {
        actorType: "user",
        actorId,
        actorRole: role,
        action: "appointment.cancelled",
        entityType: "Appointment",
        entityId: id,
        redactedSummary: buildAuditSummary("Appointment cancelled", {
          slotId: existing.slotId,
          actorRole: role,
          ...(input.reason ? { reason: input.reason } : {}),
        }),
      };
      const result = await this.repository.cancelAppointment({
        appointmentId: id,
        actorId,
        actorRole: role,
        ...(input.reason ? { reason: input.reason } : {}),
        now,
        audit,
        holdExpiredAudit: this.holdExpiredAudit(existing.slotId),
      });
      switch (result.status) {
        case "cancelled":
          await this.notifyAppointment(
            result.appointment,
            "Appointment cancelled",
            `Appointment ${result.appointment.id} has been cancelled.`,
          );
          return toAppointmentDto(result.appointment);
        case "not-found":
          throw appointmentNotFound();
        case "invalid-state":
          throw appointmentNotCancellable();
        case "hold-expired":
          throw appointmentHoldExpired();
      }
    });
  }

  async startAppointment(
    operatorId: string,
    appointmentId: string,
  ): Promise<AppointmentDto> {
    const id = parseWithZod(objectIdSchema, appointmentId);
    const existing = await this.repository.findAppointmentById(id);
    if (!existing) {
      throw appointmentNotFound();
    }
    this.assertOwnership(existing, operatorId, "operator");

    return this.withOperatorLocks([existing.operatorId], async () => {
      const now = this.now();
      const result = await this.repository.startAppointment({
        appointmentId: id,
        operatorId,
        now,
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action: "appointment.started",
          entityType: "Appointment",
          entityId: id,
          redactedSummary: buildAuditSummary("Appointment started", {
            slotId: existing.slotId,
          }),
        },
        holdExpiredAudit: this.holdExpiredAudit(existing.slotId),
      });
      switch (result.status) {
        case "started":
          await this.notifyAppointment(
            result.appointment,
            "Appointment started",
            `Appointment ${result.appointment.id} is now in progress.`,
          );
          return toAppointmentDto(result.appointment);
        case "not-found":
          throw appointmentNotFound();
        case "invalid-state":
          throw appointmentInvalidState(
            result.currentStatus === "pending"
              ? "Online appointments must be confirmed by payment before starting."
              : "Only confirmed or Pay-at-Clinic pending appointments can be started.",
          );
        case "hold-expired":
          throw appointmentHoldExpired();
      }
    });
  }

  async completeAppointment(
    operatorId: string,
    appointmentId: string,
  ): Promise<AppointmentDto> {    const id = parseWithZod(objectIdSchema, appointmentId);
    const existing = await this.repository.findAppointmentById(id);
    if (!existing) {
      throw appointmentNotFound();
    }
    this.assertOwnership(existing, operatorId, "operator");

    return this.withOperatorLocks([existing.operatorId], async () => {
      const now = this.now();
      const result = await this.repository.completeAppointment({
        appointmentId: id,
        operatorId,
        now,
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action: "appointment.completed",
          entityType: "Appointment",
          entityId: id,
          redactedSummary: buildAuditSummary("Appointment completed", {
            slotId: existing.slotId,
          }),
        },
      });
      switch (result.status) {
        case "completed":
          await this.notifyAppointment(
            result.appointment,
            "Appointment completed",
            `Appointment ${result.appointment.id} has been completed.`,
          );
          return toAppointmentDto(result.appointment);
        case "not-found":
          throw appointmentNotFound();
        case "invalid-state":
          throw appointmentInvalidState(
            "Only in-progress appointments can be completed.",
          );
      }
    });
  }

  /**
   * Records explicit patient attendance for the operator's own appointment.
   * The persisted value is authoritative and independent of progress status.
   */
  async markAttendance(
    operatorId: string,
    appointmentId: string,
    rawInput: unknown,
  ): Promise<AppointmentDto> {
    const id = parseWithZod(objectIdSchema, appointmentId);
    const input = parseWithZod(appointmentAttendanceSchema, rawInput);
    const existing = await this.repository.findAppointmentById(id);
    if (!existing) {
      throw appointmentNotFound();
    }
    this.assertOwnership(existing, operatorId, "operator");

    return this.withOperatorLocks([existing.operatorId], async () => {
      const result = await this.repository.markAttendance({
        appointmentId: id,
        operatorId,
        attendance: input.attendance,
        now: this.now(),
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action: "appointment.attendance_marked",
          entityType: "Appointment",
          entityId: id,
          redactedSummary: buildAuditSummary("Appointment attendance marked", {
            attendance: input.attendance,
            slotId: existing.slotId,
          }),
        },
      });
      switch (result.status) {
        case "marked":
          return toAppointmentDto(result.appointment);
        case "not-found":
          throw appointmentNotFound();
        case "invalid-state":
          throw appointmentInvalidState(
            "Attendance cannot be marked after the appointment is cancelled.",
          );
      }
    });
  }

  async rescheduleAppointment(
    patientId: string,
    appointmentId: string,
    rawInput: unknown,
  ): Promise<AppointmentDto> {
    const id = parseWithZod(objectIdSchema, appointmentId);
    const input = parseWithZod(appointmentRescheduleSchema, rawInput);
    const existing = await this.repository.findAppointmentById(id);
    if (!existing) {
      throw appointmentNotFound();
    }
    this.assertOwnership(existing, patientId, "patient");
    if (existing.slotId === input.targetSlotId) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Request validation failed.",
        [
          {
            path: "targetSlotId",
            code: "custom",
            message: "targetSlotId must differ from the current slot.",
          },
        ],
      );
    }
    // With an idempotency key, the repository replays the original result or
    // rejects key reuse before applying state/availability guards, so retries
    // after a successful reschedule remain idempotent.
    const hasIdempotencyKey = input.idempotencyKey !== undefined;
    if (!hasIdempotencyKey && existing.status !== "pending") {
      throw appointmentNotReschedulable(
        "Only pending appointments can be rescheduled. Cancel and book a new slot instead.",
      );
    }
    const preNow = this.now();
    if (
      !hasIdempotencyKey &&
      existing.holdExpiresAt &&
      existing.holdExpiresAt.getTime() <= preNow.getTime()
    ) {
      throw appointmentHoldExpired();
    }

    const targetContext = await this.repository.findBookingContext(
      input.targetSlotId,
    );
    if (!targetContext) {
      throw slotNotFound();
    }
    this.assertBookingEligible(targetContext, preNow);
    if (!hasIdempotencyKey) {
      this.assertSlotLooksAvailable(targetContext, preNow);
    }

    const operatorIds = [existing.operatorId, targetContext.slot.operatorId];
    return this.withOperatorLocks(operatorIds, async () => {
      const now = this.now();
      const idempotency = input.idempotencyKey
        ? {
            key: input.idempotencyKey,
            requestHash: hashRequestPayload({
              appointmentId: normalizeId(id),
              targetSlotId: normalizeId(input.targetSlotId),
            }),
          }
        : undefined;
      const result = await this.repository.rescheduleAppointment({
        appointmentId: id,
        patientId,
        targetSlotId: input.targetSlotId,
        now,
        ...(idempotency ? { idempotency } : {}),
        auditOld: {
          actorType: "user",
          actorId: patientId,
          actorRole: "patient",
          action: "appointment.rescheduled",
          entityType: "Appointment",
          entityId: id,
          redactedSummary: buildAuditSummary("Appointment rescheduled", {
            fromSlotId: existing.slotId,
            toSlotId: input.targetSlotId,
            reason: RESCHEDULED_CANCELLATION_REASON,
          }),
        },
        auditNew: {
          actorType: "user",
          actorId: patientId,
          actorRole: "patient",
          action: "appointment.created",
          entityType: "Appointment",
          redactedSummary: buildAuditSummary(
            "Appointment created from reschedule",
            {
              slotId: input.targetSlotId,
              rescheduledFromAppointmentId: id,
              ...(existing.holdExpiresAt
                ? { holdExpiresAt: existing.holdExpiresAt.toISOString() }
                : {}),
            },
          ),
        },
        holdExpiredAudit: this.holdExpiredAudit(input.targetSlotId),
      });
      switch (result.status) {
        case "rescheduled":
          await this.notifyAppointment(
            result.appointment,
            "Appointment rescheduled",
            `Appointment ${result.appointment.id} has been rescheduled.`,
          );
          return toAppointmentDto(result.appointment);
        case "idempotent-replay":
          return toAppointmentDto(result.appointment);
        case "idempotency-conflict":
          throw appointmentIdempotencyConflict();
        case "not-found":
          throw appointmentNotFound();
        case "invalid-state":
          throw appointmentNotReschedulable(
            result.currentStatus === "pending"
              ? "The appointment is no longer reschedulable."
              : "Only pending appointments can be rescheduled. Cancel and book a new slot instead.",
          );
        case "hold-expired":
          throw appointmentHoldExpired();
        case "target-unavailable":
          throw slotUnavailable();
        case "target-in-past":
          throw slotInPast();
      }
    });
  }

  async expireStaleHolds(
    options: { limit?: number } = {},
  ): Promise<{ checked: number; expired: number; skipped: number }> {
    const now = this.now();
    const candidates = await this.repository.findExpiredHoldAppointments(
      now,
      options.limit ?? 100,
    );
    let expired = 0;
    let skipped = 0;
    for (const candidate of candidates) {
      let lease: { operatorId: string; ownerToken: string } | undefined;
      try {
        lease = await this.lockService.acquireLease(candidate.operatorId);
      } catch (error) {
        if (error instanceof AppError && error.code === "SCHEDULE_LOCK_BUSY") {
          skipped += 1;
          continue;
        }
        throw error;
      }
      try {
        const result = await this.repository.expireHold({
          appointmentId: candidate.appointmentId,
          operatorId: candidate.operatorId,
          now,
          audit: {
            actorType: "system",
            action: "appointment.hold_expired",
            entityType: "Appointment",
            entityId: candidate.appointmentId,
            redactedSummary: buildAuditSummary("Online booking hold expired", {
              appointmentId: candidate.appointmentId,
              reason: HOLD_EXPIRED_CANCELLATION_REASON,
            }),
          },
        });
        if (result.status === "expired") {
          expired += 1;
        } else {
          skipped += 1;
        }
      } catch (error) {
        skipped += 1;
        logger.warn("Failed to expire appointment hold", {
          appointmentId: candidate.appointmentId,
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      } finally {
        try {
          await this.lockService.releaseLease(
            candidate.operatorId,
            lease.ownerToken,
          );
        } catch (error) {
          logger.warn("Failed to release operator schedule lock", {
            operatorId: candidate.operatorId,
            errorName: error instanceof Error ? error.name : "UnknownError",
          });
        }
      }
    }
    return { checked: candidates.length, expired, skipped };
  }

  /**
   * Confirms an online appointment after a verified payment. If the 10-minute
   * hold has already expired the appointment is cancelled and its slot is
   * released instead; a late payment can never revive an expired booking.
   */
  async confirmAfterPayment(appointmentId: string): Promise<AppointmentDto> {
    const id = parseWithZod(objectIdSchema, appointmentId);
    const record = await this.repository.findAppointmentById(id);
    if (!record) {
      throw appointmentNotFound();
    }
    const now = this.now();
    const result = await this.repository.confirmAfterPayment({
      appointmentId: id,
      now,
      audit: {
        actorType: "system",
        action: "appointment.confirmed",
        entityType: "Appointment",
        redactedSummary: buildAuditSummary(
          "Appointment confirmed after verified payment",
          { slotId: record.slotId },
        ),
      },
      holdExpiredAudit: this.holdExpiredAudit(record.slotId),
    });
    switch (result.status) {
      case "confirmed":
        await this.notifyAppointment(
          result.appointment,
          "Appointment confirmed",
          `Appointment ${result.appointment.id} has been confirmed.`,
        );
        return toAppointmentDto(result.appointment);
      case "already-confirmed":
        return toAppointmentDto(result.appointment);
      case "not-found":
        throw appointmentNotFound();
      case "hold-expired":
        throw appointmentHoldExpired();
      case "not-pending":
        if (result.currentStatus === "cancelled") {
          throw appointmentHoldExpired();
        }
        throw appointmentNotConfirmable();
    }
  }
}
