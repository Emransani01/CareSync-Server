import { Types } from "mongoose";

import type {
  AppointmentBookingContext,
  AppointmentRecord,
  AppointmentRepository,
  CancelAppointmentCommand,
  CancelAppointmentResult,
  CompleteAppointmentCommand,
  CompleteAppointmentResult,
  ConfirmAfterPaymentCommand,
  ConfirmAfterPaymentResult,
  CreateAppointmentCommand,
  CreateAppointmentResult,
  ExpireHoldCommand,
  ExpireHoldResult,
  ListAppointmentsQuery,
  MarkAttendanceCommand,
  MarkAttendanceResult,
  PaginatedAppointmentRecords,
  PendingAppointmentAudit,
  RescheduleAppointmentCommand,
  RescheduleAppointmentResult,
  StartAppointmentCommand,
  StartAppointmentResult,
} from "../../src/appointments/appointmentRepository.js";
import {
  HOLD_EXPIRED_CANCELLATION_REASON,
  RESCHEDULED_CANCELLATION_REASON,
} from "../../src/appointments/appointmentRepository.js";
import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type { InMemorySchedulingRepository } from "./inMemorySchedulingRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneAppointment(record: AppointmentRecord): AppointmentRecord {
  return {
    ...record,
    startsAt: new Date(record.startsAt),
    endsAt: new Date(record.endsAt),
    ...(record.holdExpiresAt
      ? { holdExpiresAt: new Date(record.holdExpiresAt) }
      : {}),
    ...(record.confirmedAt ? { confirmedAt: new Date(record.confirmedAt) } : {}),
    ...(record.startedAt ? { startedAt: new Date(record.startedAt) } : {}),
    ...(record.completedAt ? { completedAt: new Date(record.completedAt) } : {}),
    ...(record.attendanceMarkedAt
      ? { attendanceMarkedAt: new Date(record.attendanceMarkedAt) }
      : {}),
    ...(record.cancelledAt ? { cancelledAt: new Date(record.cancelledAt) } : {}),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

interface StoredIdempotency {
  scope: string;
  userId: string;
  key: string;
  requestHash: string;
  resourceType: string;
  resourceId: string;
}

/**
 * In-memory appointment persistence boundary mirroring the Mongoose adapter's
 * observable semantics. Slot and audit state is shared with the in-memory
 * scheduling repository so booking and scheduling tests see one coherent world.
 */
export class InMemoryAppointmentRepository implements AppointmentRepository {
  public readonly appointments: AppointmentRecord[] = [];
  private readonly idempotency = new Map<string, StoredIdempotency>();
  public failNextAuditAppend = false;

  private readonly scheduling: InMemorySchedulingRepository;
  private readonly now: () => Date;

  constructor(
    scheduling: InMemorySchedulingRepository,
    now: () => Date = () => new Date(),
  ) {
    this.scheduling = scheduling;
    this.now = now;
  }

  private appendAudit(audit: AuditLogInput): void {
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic audit append failure.");
    }
    this.scheduling.audits.push({ ...audit });
  }

  private idempotencyId(scope: string, userId: string, key: string): string {
    return `${scope}:${userId}:${key}`;
  }

  private lookupIdempotency(input: {
    scope: string;
    userId: string;
    key: string;
    requestHash: string;
  }):
    | { status: "none" }
    | { status: "conflict" }
    | { status: "replay"; resourceId: string } {
    const existing = this.idempotency.get(
      this.idempotencyId(input.scope, input.userId, input.key),
    );
    if (!existing) {
      return { status: "none" };
    }
    if (existing.requestHash !== input.requestHash) {
      return { status: "conflict" };
    }
    return { status: "replay", resourceId: existing.resourceId };
  }

  private saveIdempotency(input: StoredIdempotency): void {
    this.idempotency.set(
      this.idempotencyId(input.scope, input.userId, input.key),
      { ...input },
    );
  }

  private expirePendingHold(
    appointment: AppointmentRecord,
    now: Date,
    holdExpiredAudit: PendingAppointmentAudit,
  ): void {
    appointment.status = "cancelled";
    appointment.cancelledAt = new Date(now);
    appointment.cancellationReason = HOLD_EXPIRED_CANCELLATION_REASON;
    appointment.updatedAt = new Date(now);
    const slot = this.scheduling.slots.find(
      (entry) => entry.id === appointment.slotId,
    );
    if (
      slot &&
      slot.status === "held" &&
      slot.heldUntil !== undefined &&
      slot.heldUntil.getTime() <= now.getTime()
    ) {
      slot.status = "available";
      delete slot.heldUntil;
      slot.updatedAt = new Date(now);
    }
    this.appendAudit({ ...holdExpiredAudit, entityId: appointment.id });
  }

  async findBookingContext(
    slotId: string,
  ): Promise<AppointmentBookingContext | null> {
    const slot = this.scheduling.slots.find((entry) => entry.id === slotId);
    if (!slot) {
      return null;
    }
    const operatorAccount = this.scheduling.accounts.get(slot.operatorId);
    const operatorProfile = this.scheduling.profiles.get(slot.operatorId);
    const clinic = this.scheduling.clinics.get(slot.clinicId);
    return {
      slot: {
        id: slot.id,
        operatorId: slot.operatorId,
        clinicId: slot.clinicId,
        departmentId: slot.departmentId,
        startsAt: new Date(slot.startsAt),
        endsAt: new Date(slot.endsAt),
        mode: slot.mode,
        feePoisha: slot.feePoisha,
        status: slot.status,
        ...(slot.heldUntil ? { heldUntil: new Date(slot.heldUntil) } : {}),
      },
      operatorAccount: operatorAccount
        ? {
            id: operatorAccount.id,
            role: operatorAccount.role,
            status: operatorAccount.status,
          }
        : null,
      operatorProfile: operatorProfile
        ? {
            userId: operatorProfile.userId,
            departmentId: operatorProfile.departmentId,
            clinicIds: [...operatorProfile.clinicIds],
            verificationStatus: operatorProfile.verificationStatus,
            directoryRecordType: operatorProfile.directoryRecordType ?? "demo",
            directoryReviewStatus:
              operatorProfile.directoryReviewStatus ?? "not_required",
            ...(operatorProfile.directoryApprovalExpiresAt !== undefined
              ? {
                  directoryApprovalExpiresAt: new Date(
                    operatorProfile.directoryApprovalExpiresAt,
                  ),
                }
              : {}),
          }
        : null,
      clinic: clinic
        ? { id: clinic.id, verificationStatus: clinic.verificationStatus }
        : null,
    };
  }

  async createAppointment(
    command: CreateAppointmentCommand,
  ): Promise<CreateAppointmentResult> {
    if (command.idempotency) {
      const existing = this.lookupIdempotency({
        scope: "appointment.create",
        userId: command.patientId,
        key: command.idempotency.key,
        requestHash: command.idempotency.requestHash,
      });
      if (existing.status === "conflict") {
        return { status: "idempotency-conflict" };
      }
      if (existing.status === "replay") {
        const replay = this.appointments.find(
          (entry) => entry.id === existing.resourceId,
        );
        if (replay) {
          return {
            status: "idempotent-replay",
            appointment: cloneAppointment(replay),
          };
        }
        return { status: "idempotency-conflict" };
      }
    }

    const slot = this.scheduling.slots.find(
      (entry) => entry.id === command.slotId,
    );
    if (!slot) {
      return { status: "slot-not-found" };
    }
    let eligible = slot.status === "available";
    if (
      slot.status === "held" &&
      slot.heldUntil !== undefined &&
      slot.heldUntil.getTime() <= command.now.getTime()
    ) {
      const stale = this.appointments.find(
        (entry) =>
          entry.slotId === slot.id &&
          entry.status === "pending" &&
          entry.holdExpiresAt !== undefined &&
          entry.holdExpiresAt.getTime() <= command.now.getTime(),
      );
      if (stale) {
        this.expirePendingHold(stale, command.now, command.holdExpiredAudit);
      }
      eligible = true;
    }
    if (!eligible) {
      return { status: "slot-unavailable" };
    }
    if (slot.startsAt.getTime() <= command.now.getTime()) {
      return { status: "slot-in-past" };
    }

    if (command.holdExpiresAt !== undefined) {
      slot.status = "held";
      slot.heldUntil = new Date(command.holdExpiresAt);
    } else {
      slot.status = "booked";
      delete slot.heldUntil;
    }
    slot.updatedAt = new Date(command.now);

    const timestamp = this.now();
    const record: AppointmentRecord = {
      id: newId(),
      patientId: command.patientId,
      operatorId: slot.operatorId,
      clinicId: slot.clinicId,
      departmentId: slot.departmentId,
      slotId: slot.id,
      mode: slot.mode,
      status: "pending",
      attendance: "not_marked",
      startsAt: new Date(slot.startsAt),
      endsAt: new Date(slot.endsAt),
      consultationFeePoisha: slot.feePoisha,
      ...(command.holdExpiresAt !== undefined
        ? { holdExpiresAt: new Date(command.holdExpiresAt) }
        : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.appendAudit({ ...command.audit, entityId: record.id });
    this.appointments.push(record);
    if (command.idempotency) {
      this.saveIdempotency({
        scope: "appointment.create",
        userId: command.patientId,
        key: command.idempotency.key,
        requestHash: command.idempotency.requestHash,
        resourceType: "Appointment",
        resourceId: record.id,
      });
    }
    return { status: "created", appointment: cloneAppointment(record) };
  }

  async findAppointmentById(
    appointmentId: string,
  ): Promise<AppointmentRecord | null> {
    const record = this.appointments.find(
      (entry) => entry.id === appointmentId,
    );
    return record ? cloneAppointment(record) : null;
  }

  async listAppointments(
    query: ListAppointmentsQuery,
  ): Promise<PaginatedAppointmentRecords> {
    const filtered = this.appointments.filter((record) => {
      if (query.patientId && record.patientId !== query.patientId) return false;
      if (query.operatorId && record.operatorId !== query.operatorId) return false;
      if (query.clinicId && record.clinicId !== query.clinicId) return false;
      if (query.departmentId && record.departmentId !== query.departmentId) {
        return false;
      }
      if (query.statuses && !query.statuses.includes(record.status)) return false;
      if (
        query.startsAtFrom &&
        !(record.startsAt.getTime() >= query.startsAtFrom.getTime())
      ) {
        return false;
      }
      if (
        query.startsAtTo &&
        !(record.startsAt.getTime() < query.startsAtTo.getTime())
      ) {
        return false;
      }
      return true;
    });
    const direction = query.sortDirection === "desc" ? -1 : 1;
    filtered.sort(
      (left, right) =>
        direction * (left.startsAt.getTime() - right.startsAt.getTime()) ||
        direction * left.id.localeCompare(right.id),
    );
    return {
      items: filtered
        .slice(query.skip, query.skip + query.limit)
        .map(cloneAppointment),
      totalItems: filtered.length,
    };
  }

  async cancelAppointment(
    command: CancelAppointmentCommand,
  ): Promise<CancelAppointmentResult> {
    const appointment = this.appointments.find(
      (entry) => entry.id === command.appointmentId,
    );
    if (!appointment) {
      return { status: "not-found" };
    }
    const owns =
      command.actorRole === "patient"
        ? appointment.patientId === command.actorId
        : appointment.operatorId === command.actorId;
    if (!owns) {
      return { status: "not-found" };
    }
    if (
      appointment.status !== "pending" &&
      appointment.status !== "confirmed"
    ) {
      return { status: "invalid-state", currentStatus: appointment.status };
    }
    if (
      appointment.status === "pending" &&
      appointment.holdExpiresAt !== undefined &&
      appointment.holdExpiresAt.getTime() <= command.now.getTime()
    ) {
      this.expirePendingHold(
        appointment,
        command.now,
        command.holdExpiredAudit,
      );
      return {
        status: "hold-expired",
        appointment: cloneAppointment(appointment),
      };
    }
    appointment.status = "cancelled";
    appointment.cancelledAt = new Date(command.now);
    appointment.cancelledBy = command.actorId;
    if (command.reason !== undefined) {
      appointment.cancellationReason = command.reason;
    }
    appointment.updatedAt = new Date(command.now);
    const slot = this.scheduling.slots.find(
      (entry) => entry.id === appointment.slotId,
    );
    if (slot && (slot.status === "held" || slot.status === "booked")) {
      slot.status = "available";
      delete slot.heldUntil;
      slot.updatedAt = new Date(command.now);
    }
    this.appendAudit(command.audit);
    return { status: "cancelled", appointment: cloneAppointment(appointment) };
  }

  async startAppointment(
    command: StartAppointmentCommand,
  ): Promise<StartAppointmentResult> {
    const appointment = this.appointments.find(
      (entry) => entry.id === command.appointmentId,
    );
    if (!appointment || appointment.operatorId !== command.operatorId) {
      return { status: "not-found" };
    }
    if (
      appointment.status === "pending" &&
      appointment.holdExpiresAt !== undefined &&
      appointment.holdExpiresAt.getTime() <= command.now.getTime()
    ) {
      this.expirePendingHold(
        appointment,
        command.now,
        command.holdExpiredAudit,
      );
      return {
        status: "hold-expired",
        appointment: cloneAppointment(appointment),
      };
    }
    const startable =
      appointment.status === "confirmed" ||
      (appointment.status === "pending" &&
        appointment.holdExpiresAt === undefined);
    if (!startable) {
      return { status: "invalid-state", currentStatus: appointment.status };
    }
    appointment.status = "in_progress";
    appointment.startedAt = new Date(command.now);
    appointment.updatedAt = new Date(command.now);
    const slot = this.scheduling.slots.find(
      (entry) => entry.id === appointment.slotId,
    );
    if (slot && slot.status === "held") {
      slot.status = "booked";
      delete slot.heldUntil;
      slot.updatedAt = new Date(command.now);
    }
    this.appendAudit(command.audit);
    return { status: "started", appointment: cloneAppointment(appointment) };
  }

  async completeAppointment(
    command: CompleteAppointmentCommand,
  ): Promise<CompleteAppointmentResult> {
    const appointment = this.appointments.find(
      (entry) => entry.id === command.appointmentId,
    );
    if (!appointment || appointment.operatorId !== command.operatorId) {
      return { status: "not-found" };
    }
    if (appointment.status !== "in_progress") {
      return { status: "invalid-state", currentStatus: appointment.status };
    }
    appointment.status = "completed";
    appointment.completedAt = new Date(command.now);
    appointment.updatedAt = new Date(command.now);
    this.appendAudit(command.audit);
    return { status: "completed", appointment: cloneAppointment(appointment) };
  }

  async markAttendance(
    command: MarkAttendanceCommand,
  ): Promise<MarkAttendanceResult> {
    const appointment = this.appointments.find(
      (entry) => entry.id === command.appointmentId,
    );
    if (!appointment || appointment.operatorId !== command.operatorId) {
      return { status: "not-found" };
    }
    if (appointment.status === "cancelled") {
      return { status: "invalid-state", currentStatus: appointment.status };
    }
    appointment.attendance = command.attendance;
    appointment.attendanceMarkedAt = new Date(command.now);
    appointment.attendanceMarkedBy = command.operatorId;
    appointment.updatedAt = new Date(command.now);
    this.appendAudit(command.audit);
    return { status: "marked", appointment: cloneAppointment(appointment) };
  }

  async rescheduleAppointment(
    command: RescheduleAppointmentCommand,
  ): Promise<RescheduleAppointmentResult> {
    if (command.idempotency) {
      const existing = this.lookupIdempotency({
        scope: "appointment.reschedule",
        userId: command.patientId,
        key: command.idempotency.key,
        requestHash: command.idempotency.requestHash,
      });
      if (existing.status === "conflict") {
        return { status: "idempotency-conflict" };
      }
      if (existing.status === "replay") {
        const replay = this.appointments.find(
          (entry) => entry.id === existing.resourceId,
        );
        if (replay) {
          return {
            status: "idempotent-replay",
            appointment: cloneAppointment(replay),
          };
        }
        return { status: "idempotency-conflict" };
      }
    }

    const oldAppointment = this.appointments.find(
      (entry) => entry.id === command.appointmentId,
    );
    if (
      !oldAppointment ||
      oldAppointment.patientId !== command.patientId
    ) {
      return { status: "not-found" };
    }
    if (oldAppointment.status !== "pending") {
      return {
        status: "invalid-state",
        currentStatus: oldAppointment.status,
      };
    }
    if (
      oldAppointment.holdExpiresAt !== undefined &&
      oldAppointment.holdExpiresAt.getTime() <= command.now.getTime()
    ) {
      this.expirePendingHold(
        oldAppointment,
        command.now,
        command.holdExpiredAudit,
      );
      return {
        status: "hold-expired",
        appointment: cloneAppointment(oldAppointment),
      };
    }
    const targetSlot = this.scheduling.slots.find(
      (entry) => entry.id === command.targetSlotId,
    );
    if (!targetSlot) {
      return { status: "target-unavailable" };
    }
    if (
      targetSlot.status === "held" &&
      targetSlot.heldUntil !== undefined &&
      targetSlot.heldUntil.getTime() <= command.now.getTime()
    ) {
      const stale = this.appointments.find(
        (entry) =>
          entry.slotId === targetSlot.id &&
          entry.status === "pending" &&
          entry.holdExpiresAt !== undefined &&
          entry.holdExpiresAt.getTime() <= command.now.getTime(),
      );
      if (stale) {
        this.expirePendingHold(stale, command.now, command.holdExpiredAudit);
      }
      targetSlot.status = "available";
      delete targetSlot.heldUntil;
    }
    if (targetSlot.status !== "available") {
      return { status: "target-unavailable" };
    }
    if (targetSlot.startsAt.getTime() <= command.now.getTime()) {
      return { status: "target-in-past" };
    }

    const keepHoldUntil = oldAppointment.holdExpiresAt;
    if (keepHoldUntil !== undefined) {
      targetSlot.status = "held";
      targetSlot.heldUntil = new Date(keepHoldUntil);
    } else {
      targetSlot.status = "booked";
      delete targetSlot.heldUntil;
    }
    targetSlot.updatedAt = new Date(command.now);

    const oldSlot = this.scheduling.slots.find(
      (entry) => entry.id === oldAppointment.slotId,
    );
    if (oldSlot && (oldSlot.status === "held" || oldSlot.status === "booked")) {
      oldSlot.status = "available";
      delete oldSlot.heldUntil;
      oldSlot.updatedAt = new Date(command.now);
    }
    oldAppointment.status = "cancelled";
    oldAppointment.cancelledAt = new Date(command.now);
    oldAppointment.cancelledBy = command.patientId;
    oldAppointment.cancellationReason = RESCHEDULED_CANCELLATION_REASON;
    oldAppointment.updatedAt = new Date(command.now);

    const timestamp = this.now();
    const newAppointment: AppointmentRecord = {
      id: newId(),
      patientId: command.patientId,
      operatorId: targetSlot.operatorId,
      clinicId: targetSlot.clinicId,
      departmentId: targetSlot.departmentId,
      slotId: targetSlot.id,
      mode: targetSlot.mode,
      status: "pending",
      attendance: "not_marked",
      startsAt: new Date(targetSlot.startsAt),
      endsAt: new Date(targetSlot.endsAt),
      consultationFeePoisha: targetSlot.feePoisha,
      ...(keepHoldUntil !== undefined
        ? { holdExpiresAt: new Date(keepHoldUntil) }
        : {}),
      rescheduledFromAppointmentId: oldAppointment.id,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.appendAudit(command.auditOld);
    this.appendAudit({ ...command.auditNew, entityId: newAppointment.id });
    this.appointments.push(newAppointment);
    if (command.idempotency) {
      this.saveIdempotency({
        scope: "appointment.reschedule",
        userId: command.patientId,
        key: command.idempotency.key,
        requestHash: command.idempotency.requestHash,
        resourceType: "Appointment",
        resourceId: newAppointment.id,
      });
    }
    return {
      status: "rescheduled",
      appointment: cloneAppointment(newAppointment),
    };
  }

  async confirmAfterPayment(
    command: ConfirmAfterPaymentCommand,
  ): Promise<ConfirmAfterPaymentResult> {
    const appointment = this.appointments.find(
      (entry) => entry.id === command.appointmentId,
    );
    if (!appointment) {
      return { status: "not-found" };
    }
    if (
      appointment.status === "confirmed" ||
      appointment.status === "in_progress" ||
      appointment.status === "completed"
    ) {
      return {
        status: "already-confirmed",
        appointment: cloneAppointment(appointment),
      };
    }
    if (appointment.status === "cancelled") {
      return {
        status: "not-pending",
        currentStatus: appointment.status,
        appointment: cloneAppointment(appointment),
      };
    }
    if (appointment.holdExpiresAt === undefined) {
      return {
        status: "not-pending",
        currentStatus: appointment.status,
        appointment: cloneAppointment(appointment),
      };
    }
    if (appointment.holdExpiresAt.getTime() <= command.now.getTime()) {
      this.expirePendingHold(
        appointment,
        command.now,
        command.holdExpiredAudit,
      );
      return {
        status: "hold-expired",
        appointment: cloneAppointment(appointment),
      };
    }
    const slot = this.scheduling.slots.find(
      (entry) => entry.id === appointment.slotId,
    );
    if (!slot || (slot.status !== "held" && slot.status !== "booked")) {
      return {
        status: "not-pending",
        currentStatus: appointment.status,
        appointment: cloneAppointment(appointment),
      };
    }
    slot.status = "booked";
    delete slot.heldUntil;
    slot.updatedAt = new Date(command.now);
    appointment.status = "confirmed";
    appointment.confirmedAt = new Date(command.now);
    appointment.updatedAt = new Date(command.now);
    this.appendAudit({ ...command.audit, entityId: appointment.id });
    return { status: "confirmed", appointment: cloneAppointment(appointment) };
  }

  async findExpiredHoldAppointments(
    now: Date,
    limit: number,
  ): Promise<Array<{ appointmentId: string; operatorId: string }>> {
    return this.appointments
      .filter(
        (entry) =>
          entry.status === "pending" &&
          entry.holdExpiresAt !== undefined &&
          entry.holdExpiresAt.getTime() <= now.getTime(),
      )
      .sort(
        (left, right) =>
          left.holdExpiresAt!.getTime() - right.holdExpiresAt!.getTime(),
      )
      .slice(0, limit)
      .map((entry) => ({
        appointmentId: entry.id,
        operatorId: entry.operatorId,
      }));
  }

  async expireHold(command: ExpireHoldCommand): Promise<ExpireHoldResult> {
    const appointment = this.appointments.find(
      (entry) => entry.id === command.appointmentId,
    );
    if (!appointment) {
      return { status: "not-found" };
    }
    if (
      appointment.operatorId !== command.operatorId ||
      appointment.status !== "pending" ||
      appointment.holdExpiresAt === undefined ||
      appointment.holdExpiresAt.getTime() > command.now.getTime()
    ) {
      return { status: "not-expired" };
    }
    appointment.status = "cancelled";
    appointment.cancelledAt = new Date(command.now);
    appointment.cancellationReason = HOLD_EXPIRED_CANCELLATION_REASON;
    appointment.updatedAt = new Date(command.now);
    const slot = this.scheduling.slots.find(
      (entry) => entry.id === appointment.slotId,
    );
    if (slot && slot.status === "held") {
      slot.status = "available";
      delete slot.heldUntil;
      slot.updatedAt = new Date(command.now);
    }
    this.appendAudit(command.audit);
    return { status: "expired", appointment: cloneAppointment(appointment) };
  }
}
