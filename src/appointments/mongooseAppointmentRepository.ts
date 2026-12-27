import { Types, type ClientSession, type QueryFilter } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import {
  Appointment,
  type AppointmentDocument,
  type AppointmentFields,
} from "../models/Appointment.model.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { Clinic } from "../models/Clinic.model.js";
import { IdempotencyRecord } from "../models/IdempotencyRecord.model.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import { Slot } from "../models/Slot.model.js";
import { User } from "../models/User.model.js";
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
  RescheduleAppointmentCommand,
  RescheduleAppointmentResult,
  StartAppointmentCommand,
  StartAppointmentResult,
} from "./appointmentRepository.js";
import {
  HOLD_EXPIRED_CANCELLATION_REASON,
  RESCHEDULED_CANCELLATION_REASON,
} from "./appointmentRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;
const APPOINTMENT_CREATE_SCOPE = "appointment.create";
const APPOINTMENT_RESCHEDULE_SCOPE = "appointment.reschedule";

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Internal control-flow signal used to roll back a transaction while
 * returning a typed repository result to the caller.
 */
class TransactionRollback<T> {
  constructor(public readonly result: T) {}
}

function toAppointmentRecord(
  document: AppointmentDocument | Pick<AppointmentFields, keyof AppointmentFields> & { _id: Types.ObjectId },
): AppointmentRecord {
  return {
    id: document._id.toString(),
    patientId: document.patientId.toString(),
    operatorId: document.operatorId.toString(),
    clinicId: document.clinicId.toString(),
    departmentId: document.departmentId.toString(),
    slotId: document.slotId.toString(),
    mode: document.mode,
    status: document.status,
    attendance: document.attendance ?? "not_marked",
    ...(document.attendanceMarkedAt !== undefined
      ? { attendanceMarkedAt: document.attendanceMarkedAt }
      : {}),
    ...(document.attendanceMarkedBy !== undefined
      ? { attendanceMarkedBy: document.attendanceMarkedBy.toString() }
      : {}),
    startsAt: document.startsAt,
    endsAt: document.endsAt,
    consultationFeePoisha: document.consultationFeePoisha,
    ...(document.holdExpiresAt !== undefined
      ? { holdExpiresAt: document.holdExpiresAt }
      : {}),
    ...(document.confirmedAt !== undefined
      ? { confirmedAt: document.confirmedAt }
      : {}),
    ...(document.startedAt !== undefined
      ? { startedAt: document.startedAt }
      : {}),
    ...(document.completedAt !== undefined
      ? { completedAt: document.completedAt }
      : {}),
    ...(document.cancelledAt !== undefined
      ? { cancelledAt: document.cancelledAt }
      : {}),
    ...(document.cancelledBy !== undefined
      ? { cancelledBy: document.cancelledBy.toString() }
      : {}),
    ...(document.cancellationReason !== undefined
      ? { cancellationReason: document.cancellationReason }
      : {}),
    ...(document.rescheduledFromAppointmentId !== undefined
      ? {
          rescheduledFromAppointmentId:
            document.rescheduledFromAppointmentId.toString(),
        }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

async function expirePendingHoldDocument(input: {
  appointment: AppointmentDocument;
  now: Date;
  session: ClientSession;
  holdExpiredAudit: Omit<
    import("../operators/operatorRepository.js").AuditLogInput,
    "entityId"
  >;
}): Promise<void> {
  const { appointment, now, session, holdExpiredAudit } = input;
  appointment.status = "cancelled";
  appointment.cancelledAt = now;
  appointment.cancellationReason = HOLD_EXPIRED_CANCELLATION_REASON;
  await appointment.save({ session });
  await Slot.updateOne(
    {
      _id: appointment.slotId,
      status: "held",
      heldUntil: { $lte: now },
    },
    { $set: { status: "available" }, $unset: { heldUntil: 1 } },
    { session },
  ).exec();
  await AuditLog.create(
    [
      toAuditLogDocument({
        ...holdExpiredAudit,
        entityId: appointment._id.toString(),
      }),
    ],
    { session },
  );
}

async function lookupIdempotency(
  input: {
    scope: string;
    userId: string;
    key: string;
    requestHash: string;
  },
  session?: ClientSession,
): Promise<
  | { status: "none" }
  | { status: "conflict" }
  | { status: "replay"; resourceId: string }
> {
  const query = IdempotencyRecord.findOne({
    scope: input.scope,
    userId: toObjectId(input.userId),
    key: input.key,
  });
  if (session) {
    query.session(session);
  }
  const existing = await query.exec();
  if (!existing) {
    return { status: "none" };
  }
  if (existing.requestHash !== input.requestHash) {
    return { status: "conflict" };
  }
  return { status: "replay", resourceId: existing.resourceId.toString() };
}

function buildAppointmentFilter(
  query: ListAppointmentsQuery,
): QueryFilter<AppointmentFields> {
  const filter: Record<string, unknown> = {};
  if (query.patientId) {
    filter.patientId = toObjectId(query.patientId);
  }
  if (query.operatorId) {
    filter.operatorId = toObjectId(query.operatorId);
  }
  if (query.clinicId) {
    filter.clinicId = toObjectId(query.clinicId);
  }
  if (query.departmentId) {
    filter.departmentId = toObjectId(query.departmentId);
  }
  if (query.statuses && query.statuses.length > 0) {
    filter.status = { $in: [...query.statuses] };
  }
  const startsAt: Record<string, Date> = {};
  if (query.startsAtFrom) {
    startsAt.$gte = query.startsAtFrom;
  }
  if (query.startsAtTo) {
    startsAt.$lt = query.startsAtTo;
  }
  if (Object.keys(startsAt).length > 0) {
    filter.startsAt = startsAt;
  }
  return filter as QueryFilter<AppointmentFields>;
}

export function createMongooseAppointmentRepository(): AppointmentRepository {
  const repository: AppointmentRepository = {
    async findBookingContext(slotId) {
      if (!isObjectIdHex(slotId)) {
        return null;
      }
      const slot = await Slot.findById(slotId)
        .select({
          operatorId: 1,
          clinicId: 1,
          departmentId: 1,
          startsAt: 1,
          endsAt: 1,
          mode: 1,
          feePoisha: 1,
          status: 1,
          heldUntil: 1,
        })
        .lean()
        .exec();
      if (!slot) {
        return null;
      }
      const [operatorAccount, operatorProfile, clinic] = await Promise.all([
        User.findById(slot.operatorId)
          .select({ role: 1, status: 1 })
          .lean()
          .exec(),
        OperatorProfile.findOne({ userId: slot.operatorId })
          .select({
            userId: 1,
            departmentId: 1,
            clinicIds: 1,
            verificationStatus: 1,
            directoryRecordType: 1,
            directoryReviewStatus: 1,
            directoryApprovalExpiresAt: 1,
          })
          .lean()
          .exec(),
        Clinic.findById(slot.clinicId)
          .select({ verificationStatus: 1 })
          .lean()
          .exec(),
      ]);
      const context: AppointmentBookingContext = {
        slot: {
          id: slot._id.toString(),
          operatorId: slot.operatorId.toString(),
          clinicId: slot.clinicId.toString(),
          departmentId: slot.departmentId.toString(),
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          mode: slot.mode,
          feePoisha: slot.feePoisha,
          status: slot.status,
          ...(slot.heldUntil !== undefined
            ? { heldUntil: slot.heldUntil }
            : {}),
        },
        operatorAccount: operatorAccount
          ? {
              id: operatorAccount._id.toString(),
              role: operatorAccount.role,
              status: operatorAccount.status,
            }
          : null,
        operatorProfile: operatorProfile
          ? {
              userId: operatorProfile.userId.toString(),
              departmentId: operatorProfile.departmentId.toString(),
              clinicIds: (operatorProfile.clinicIds ?? []).map((id) =>
                id.toString(),
              ),
              verificationStatus: operatorProfile.verificationStatus,
              directoryRecordType:
                operatorProfile.directoryRecordType === "real"
                  ? "real"
                  : "demo",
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
          ? {
              id: clinic._id.toString(),
              verificationStatus: clinic.verificationStatus,
            }
          : null,
      };
      return context;
    },

    async createAppointment(
      command: CreateAppointmentCommand,
    ): Promise<CreateAppointmentResult> {
      if (
        !isObjectIdHex(command.patientId) ||
        !isObjectIdHex(command.slotId)
      ) {
        throw new Error("createAppointment received an invalid ObjectId.");
      }
      try {
        return await withTransaction(async (session) => {
          if (command.idempotency) {
            const existing = await lookupIdempotency(
              {
                scope: APPOINTMENT_CREATE_SCOPE,
                userId: command.patientId,
                key: command.idempotency.key,
                requestHash: command.idempotency.requestHash,
              },
              session,
            );
            if (existing.status === "conflict") {
              return { status: "idempotency-conflict" };
            }
            if (existing.status === "replay") {
              const appointment = await Appointment.findById(
                existing.resourceId,
              )
                .session(session)
                .exec();
              if (appointment) {
                return {
                  status: "idempotent-replay",
                  appointment: toAppointmentRecord(appointment),
                };
              }
              return { status: "idempotency-conflict" };
            }
          }

          const slot = await Slot.findById(command.slotId)
            .session(session)
            .exec();
          if (!slot) {
            return { status: "slot-not-found" };
          }

          let eligible = slot.status === "available";
          if (
            slot.status === "held" &&
            slot.heldUntil !== undefined &&
            slot.heldUntil.getTime() <= command.now.getTime()
          ) {
            const staleAppointment = await Appointment.findOne({
              slotId: slot._id,
              status: "pending",
              holdExpiresAt: { $lte: command.now },
            })
              .session(session)
              .exec();
            if (staleAppointment) {
              await expirePendingHoldDocument({
                appointment: staleAppointment,
                now: command.now,
                session,
                holdExpiredAudit: command.holdExpiredAudit,
              });
            }
            eligible = true;
          }
          if (!eligible) {
            return { status: "slot-unavailable" };
          }
          if (slot.startsAt.getTime() <= command.now.getTime()) {
            return { status: "slot-in-past" };
          }

          // Revalidate and write to the operator profile inside this transaction.
          const eligibleProfile = await OperatorProfile.findOneAndUpdate(
            {
              userId: slot.operatorId,
              verificationStatus: "verified",
              clinicIds: slot.clinicId,
              $or: [
                { directoryRecordType: { $ne: "real" } },
                {
                  directoryRecordType: "real",
                  directoryReviewStatus: "approved",
                  directoryApprovalExpiresAt: { $gt: command.now },
                },
              ],
            },
            {
              $inc: { bookingEligibilityVersion: 1 },
            },
            {
              returnDocument: "after",
              runValidators: true,
              session,
            },
          ).exec();

          if (!eligibleProfile) {
            return { status: "slot-unavailable" };
          }

          const online = command.holdExpiresAt !== undefined;
          const updatedSlot = await Slot.findOneAndUpdate(
            {
              _id: slot._id,
              $or: [
                { status: "available" },
                {
                  status: "held",
                  heldUntil: { $lte: command.now },
                },
              ],
            },
            online
              ? {
                  $set: {
                    status: "held",
                    heldUntil: command.holdExpiresAt,
                  },
                }
              : {
                  $set: { status: "booked" },
                  $unset: { heldUntil: 1 },
                },
            {
              returnDocument: "after",
              runValidators: true,
              session,
            },
          ).exec();
          if (!updatedSlot) {
            return { status: "slot-unavailable" };
          }

          const [appointment] = await Appointment.create(
            [
              {
                patientId: toObjectId(command.patientId),
                operatorId: slot.operatorId,
                clinicId: slot.clinicId,
                departmentId: slot.departmentId,
                slotId: slot._id,
                mode: slot.mode,
                status: "pending",
                startsAt: slot.startsAt,
                endsAt: slot.endsAt,
                consultationFeePoisha: slot.feePoisha,
                ...(command.holdExpiresAt !== undefined
                  ? { holdExpiresAt: command.holdExpiresAt }
                  : {}),
              },
            ],
            { session },
          );
          if (!appointment) {
            throw new Error("Appointment creation returned no document.");
          }
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audit,
                entityId: appointment._id.toString(),
              }),
            ],
            { session },
          );
          if (command.idempotency) {
            await IdempotencyRecord.create(
              [
                {
                  scope: APPOINTMENT_CREATE_SCOPE,
                  userId: toObjectId(command.patientId),
                  key: command.idempotency.key,
                  requestHash: command.idempotency.requestHash,
                  resourceType: "Appointment",
                  resourceId: appointment._id,
                },
              ],
              { session },
            );
          }
          return {
            status: "created",
            appointment: toAppointmentRecord(appointment),
          };
        });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          if (command.idempotency) {
            const existing = await lookupIdempotency({
              scope: APPOINTMENT_CREATE_SCOPE,
              userId: command.patientId,
              key: command.idempotency.key,
              requestHash: command.idempotency.requestHash,
            });
            if (existing.status === "conflict") {
              return { status: "idempotency-conflict" };
            }
            if (existing.status === "replay") {
              const appointment = await Appointment.findById(
                existing.resourceId,
              ).exec();
              if (appointment) {
                return {
                  status: "idempotent-replay",
                  appointment: toAppointmentRecord(appointment),
                };
              }
            }
          }
          return { status: "slot-unavailable" };
        }
        throw error;
      }
    },

    async findAppointmentById(appointmentId) {
      if (!isObjectIdHex(appointmentId)) {
        return null;
      }
      const appointment = await Appointment.findById(appointmentId).exec();
      return appointment ? toAppointmentRecord(appointment) : null;
    },

    async listAppointments(
      query: ListAppointmentsQuery,
    ): Promise<PaginatedAppointmentRecords> {
      const filter = buildAppointmentFilter(query);
      const direction = query.sortDirection === "desc" ? -1 : 1;
      const [documents, totalItems] = await Promise.all([
        Appointment.find(filter)
          .sort({ startsAt: direction, _id: direction })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        Appointment.countDocuments(filter).exec(),
      ]);
      return {
        items: documents.map(toAppointmentRecord),
        totalItems,
      };
    },

    async cancelAppointment(
      command: CancelAppointmentCommand,
    ): Promise<CancelAppointmentResult> {
      if (!isObjectIdHex(command.appointmentId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const appointment = await Appointment.findById(command.appointmentId)
          .session(session)
          .exec();
        if (!appointment) {
          return { status: "not-found" };
        }
        const owns =
          command.actorRole === "patient"
            ? appointment.patientId.toString() === command.actorId
            : appointment.operatorId.toString() === command.actorId;
        if (!owns) {
          return { status: "not-found" };
        }
        if (
          appointment.status !== "pending" &&
          appointment.status !== "confirmed"
        ) {
          return {
            status: "invalid-state",
            currentStatus: appointment.status,
          };
        }
        if (
          appointment.status === "pending" &&
          appointment.holdExpiresAt !== undefined &&
          appointment.holdExpiresAt.getTime() <= command.now.getTime()
        ) {
          await expirePendingHoldDocument({
            appointment,
            now: command.now,
            session,
            holdExpiredAudit: command.holdExpiredAudit,
          });
          return {
            status: "hold-expired",
            appointment: toAppointmentRecord(appointment),
          };
        }

        appointment.status = "cancelled";
        appointment.cancelledAt = command.now;
        appointment.cancelledBy = toObjectId(command.actorId);
        if (command.reason !== undefined) {
          appointment.cancellationReason = command.reason;
        }
        await appointment.save({ session });
        await Slot.updateOne(
          {
            _id: appointment.slotId,
            status: { $in: ["held", "booked"] },
          },
          { $set: { status: "available" }, $unset: { heldUntil: 1 } },
          { session },
        ).exec();
        await AuditLog.create([toAuditLogDocument(command.audit)], { session });
        return {
          status: "cancelled",
          appointment: toAppointmentRecord(appointment),
        };
      });
    },

    async startAppointment(
      command: StartAppointmentCommand,
    ): Promise<StartAppointmentResult> {
      if (!isObjectIdHex(command.appointmentId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const appointment = await Appointment.findById(command.appointmentId)
          .session(session)
          .exec();
        if (
          !appointment ||
          appointment.operatorId.toString() !== command.operatorId
        ) {
          return { status: "not-found" };
        }
        if (
          appointment.status === "pending" &&
          appointment.holdExpiresAt !== undefined &&
          appointment.holdExpiresAt.getTime() <= command.now.getTime()
        ) {
          await expirePendingHoldDocument({
            appointment,
            now: command.now,
            session,
            holdExpiredAudit: command.holdExpiredAudit,
          });
          return {
            status: "hold-expired",
            appointment: toAppointmentRecord(appointment),
          };
        }
        const startable =
          appointment.status === "confirmed" ||
          (appointment.status === "pending" &&
            appointment.holdExpiresAt === undefined);
        if (!startable) {
          return {
            status: "invalid-state",
            currentStatus: appointment.status,
          };
        }
        appointment.status = "in_progress";
        appointment.startedAt = command.now;
        await appointment.save({ session });
        await Slot.updateOne(
          { _id: appointment.slotId, status: "held" },
          { $set: { status: "booked" }, $unset: { heldUntil: 1 } },
          { session },
        ).exec();
        await AuditLog.create([toAuditLogDocument(command.audit)], { session });
        return {
          status: "started",
          appointment: toAppointmentRecord(appointment),
        };
      });
    },

    async completeAppointment(
      command: CompleteAppointmentCommand,
    ): Promise<CompleteAppointmentResult> {
      if (!isObjectIdHex(command.appointmentId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const appointment = await Appointment.findById(command.appointmentId)
          .session(session)
          .exec();
        if (
          !appointment ||
          appointment.operatorId.toString() !== command.operatorId
        ) {
          return { status: "not-found" };
        }
        if (appointment.status !== "in_progress") {
          return {
            status: "invalid-state",
            currentStatus: appointment.status,
          };
        }
        appointment.status = "completed";
        appointment.completedAt = command.now;
        await appointment.save({ session });
        await AuditLog.create([toAuditLogDocument(command.audit)], { session });
        return {
          status: "completed",
          appointment: toAppointmentRecord(appointment),
        };
      });
    },

    async markAttendance(
      command: MarkAttendanceCommand,
    ): Promise<MarkAttendanceResult> {
      if (!isObjectIdHex(command.appointmentId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const appointment = await Appointment.findById(command.appointmentId)
          .session(session)
          .exec();
        if (
          !appointment ||
          appointment.operatorId.toString() !== command.operatorId
        ) {
          return { status: "not-found" };
        }
        if (appointment.status === "cancelled") {
          return {
            status: "invalid-state",
            currentStatus: appointment.status,
          };
        }
        appointment.attendance = command.attendance;
        appointment.attendanceMarkedAt = command.now;
        appointment.attendanceMarkedBy = toObjectId(command.operatorId);
        await appointment.save({ session });
        await AuditLog.create([toAuditLogDocument(command.audit)], { session });
        return {
          status: "marked",
          appointment: toAppointmentRecord(appointment),
        };
      });
    },

    async rescheduleAppointment(
      command: RescheduleAppointmentCommand,
    ): Promise<RescheduleAppointmentResult> {
      if (
        !isObjectIdHex(command.appointmentId) ||
        !isObjectIdHex(command.targetSlotId)
      ) {
        return { status: "not-found" };
      }
      try {
        return await withTransaction(async (session) => {
          if (command.idempotency) {
            const existing = await lookupIdempotency(
              {
                scope: APPOINTMENT_RESCHEDULE_SCOPE,
                userId: command.patientId,
                key: command.idempotency.key,
                requestHash: command.idempotency.requestHash,
              },
              session,
            );
            if (existing.status === "conflict") {
              return { status: "idempotency-conflict" };
            }
            if (existing.status === "replay") {
              const replay = await Appointment.findById(existing.resourceId)
                .session(session)
                .exec();
              if (replay) {
                return {
                  status: "idempotent-replay",
                  appointment: toAppointmentRecord(replay),
                };
              }
              return { status: "idempotency-conflict" };
            }
          }

          const oldAppointment = await Appointment.findById(
            command.appointmentId,
          )
            .session(session)
            .exec();
          if (
            !oldAppointment ||
            oldAppointment.patientId.toString() !== command.patientId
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
            await expirePendingHoldDocument({
              appointment: oldAppointment,
              now: command.now,
              session,
              holdExpiredAudit: command.holdExpiredAudit,
            });
            return {
              status: "hold-expired",
              appointment: toAppointmentRecord(oldAppointment),
            };
          }

          const targetSlot = await Slot.findById(command.targetSlotId)
            .session(session)
            .exec();
          if (!targetSlot) {
            return { status: "target-unavailable" };
          }
          if (
            targetSlot.status === "held" &&
            targetSlot.heldUntil !== undefined &&
            targetSlot.heldUntil.getTime() <= command.now.getTime()
          ) {
            const staleAppointment = await Appointment.findOne({
              slotId: targetSlot._id,
              status: "pending",
              holdExpiresAt: { $lte: command.now },
            })
              .session(session)
              .exec();
            if (staleAppointment) {
              await expirePendingHoldDocument({
                appointment: staleAppointment,
                now: command.now,
                session,
                holdExpiredAudit: command.holdExpiredAudit,
              });
            }
            targetSlot.status = "available";
            targetSlot.heldUntil = undefined;
            await targetSlot.save({ session });
          }
          if (targetSlot.status !== "available") {
            return { status: "target-unavailable" };
          }
          if (targetSlot.startsAt.getTime() <= command.now.getTime()) {
            return { status: "target-in-past" };
          }

          const keepHoldUntil = oldAppointment.holdExpiresAt;
          const claimedTarget = await Slot.findOneAndUpdate(
            {
              _id: targetSlot._id,
              status: "available",
              startsAt: { $gt: command.now },
            },
            keepHoldUntil !== undefined
              ? {
                  $set: { status: "held", heldUntil: keepHoldUntil },
                }
              : {
                  $set: { status: "booked" },
                  $unset: { heldUntil: 1 },
                },
            { returnDocument: "after", runValidators: true, session },
          ).exec();
          if (!claimedTarget) {
            throw new TransactionRollback<RescheduleAppointmentResult>({
              status: "target-unavailable",
            });
          }

          await Slot.updateOne(
            {
              _id: oldAppointment.slotId,
              status: { $in: ["held", "booked"] },
            },
            { $set: { status: "available" }, $unset: { heldUntil: 1 } },
            { session },
          ).exec();
          oldAppointment.status = "cancelled";
          oldAppointment.cancelledAt = command.now;
          oldAppointment.cancelledBy = toObjectId(command.patientId);
          oldAppointment.cancellationReason = RESCHEDULED_CANCELLATION_REASON;
          await oldAppointment.save({ session });

          const [newAppointment] = await Appointment.create(
            [
              {
                patientId: toObjectId(command.patientId),
                operatorId: targetSlot.operatorId,
                clinicId: targetSlot.clinicId,
                departmentId: targetSlot.departmentId,
                slotId: targetSlot._id,
                mode: targetSlot.mode,
                status: "pending",
                startsAt: targetSlot.startsAt,
                endsAt: targetSlot.endsAt,
                consultationFeePoisha: targetSlot.feePoisha,
                ...(keepHoldUntil !== undefined
                  ? { holdExpiresAt: keepHoldUntil }
                  : {}),
                rescheduledFromAppointmentId: oldAppointment._id,
              },
            ],
            { session },
          );
          if (!newAppointment) {
            throw new Error("Rescheduled appointment creation returned no document.");
          }
          await AuditLog.create(
            [
              toAuditLogDocument(command.auditOld),
              toAuditLogDocument({
                ...command.auditNew,
                entityId: newAppointment._id.toString(),
              }),
            ],
            { session, ordered: true },
          );
          if (command.idempotency) {
            await IdempotencyRecord.create(
              [
                {
                  scope: APPOINTMENT_RESCHEDULE_SCOPE,
                  userId: toObjectId(command.patientId),
                  key: command.idempotency.key,
                  requestHash: command.idempotency.requestHash,
                  resourceType: "Appointment",
                  resourceId: newAppointment._id,
                },
              ],
              { session },
            );
          }
          return {
            status: "rescheduled",
            appointment: toAppointmentRecord(newAppointment),
          };
        });
      } catch (error) {
        if (error instanceof TransactionRollback) {
          return error.result;
        }
        if (isDuplicateKeyError(error)) {
          if (command.idempotency) {
            const existing = await lookupIdempotency({
              scope: APPOINTMENT_RESCHEDULE_SCOPE,
              userId: command.patientId,
              key: command.idempotency.key,
              requestHash: command.idempotency.requestHash,
            });
            if (existing.status === "conflict") {
              return { status: "idempotency-conflict" };
            }
            if (existing.status === "replay") {
              const replay = await Appointment.findById(
                existing.resourceId,
              ).exec();
              if (replay) {
                return {
                  status: "idempotent-replay",
                  appointment: toAppointmentRecord(replay),
                };
              }
            }
          }
          return { status: "target-unavailable" };
        }
        throw error;
      }
    },

    async confirmAfterPayment(
      command: ConfirmAfterPaymentCommand,
    ): Promise<ConfirmAfterPaymentResult> {
      if (!isObjectIdHex(command.appointmentId)) {
        return { status: "not-found" };
      }
      try {
        return await withTransaction(async (session) => {
          const appointment = await Appointment.findById(command.appointmentId)
            .session(session)
            .exec();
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
              appointment: toAppointmentRecord(appointment),
            };
          }
          if (appointment.status === "cancelled") {
            return {
              status: "not-pending",
              currentStatus: appointment.status,
              appointment: toAppointmentRecord(appointment),
            };
          }
          if (appointment.holdExpiresAt === undefined) {
            return {
              status: "not-pending",
              currentStatus: appointment.status,
              appointment: toAppointmentRecord(appointment),
            };
          }
          if (appointment.holdExpiresAt.getTime() <= command.now.getTime()) {
            await expirePendingHoldDocument({
              appointment,
              now: command.now,
              session,
              holdExpiredAudit: command.holdExpiredAudit,
            });
            return {
              status: "hold-expired",
              appointment: toAppointmentRecord(appointment),
            };
          }
          const slotUpdate = await Slot.updateOne(
            {
              _id: appointment.slotId,
              status: { $in: ["held", "booked"] },
            },
            { $set: { status: "booked" }, $unset: { heldUntil: 1 } },
            { session },
          ).exec();
          if (slotUpdate.matchedCount !== 1) {
            throw new TransactionRollback<ConfirmAfterPaymentResult>({
              status: "not-pending",
              currentStatus: appointment.status,
              appointment: toAppointmentRecord(appointment),
            });
          }
          appointment.status = "confirmed";
          appointment.confirmedAt = command.now;
          await appointment.save({ session });
          await AuditLog.create(
            [
              toAuditLogDocument({
                ...command.audit,
                entityId: appointment._id.toString(),
              }),
            ],
            { session },
          );
          return {
            status: "confirmed",
            appointment: toAppointmentRecord(appointment),
          };
        });
      } catch (error) {
        if (error instanceof TransactionRollback) {
          return error.result;
        }
        throw error;
      }
    },

    async findExpiredHoldAppointments(now, limit) {
      const documents = await Appointment.find({
        status: "pending",
        holdExpiresAt: { $lte: now },
      })
        .select({ _id: 1, operatorId: 1 })
        .sort({ holdExpiresAt: 1, _id: 1 })
        .limit(limit)
        .lean()
        .exec();
      return documents.map((document) => ({
        appointmentId: document._id.toString(),
        operatorId: document.operatorId.toString(),
      }));
    },

    async expireHold(command: ExpireHoldCommand): Promise<ExpireHoldResult> {
      if (!isObjectIdHex(command.appointmentId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const appointment = await Appointment.findOneAndUpdate(
          {
            _id: toObjectId(command.appointmentId),
            operatorId: toObjectId(command.operatorId),
            status: "pending",
            holdExpiresAt: { $lte: command.now },
          },
          {
            $set: {
              status: "cancelled",
              cancelledAt: command.now,
              cancellationReason: HOLD_EXPIRED_CANCELLATION_REASON,
            },
          },
          { returnDocument: "after", runValidators: true, session },
        ).exec();
        if (!appointment) {
          const exists = await Appointment.exists({
            _id: toObjectId(command.appointmentId),
          }).session(session);
          return exists ? { status: "not-expired" } : { status: "not-found" };
        }
        await Slot.updateOne(
          { _id: appointment.slotId, status: "held" },
          { $set: { status: "available" }, $unset: { heldUntil: 1 } },
          { session },
        ).exec();
        await AuditLog.create([toAuditLogDocument(command.audit)], { session });
        return {
          status: "expired",
          appointment: toAppointmentRecord(appointment),
        };
      });
    },
  };
  return repository;
}
