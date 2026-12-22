import type {
  AppointmentStatus,
  AttendanceStatus,
  ConsultationMode,
} from "../models/shared/enums.js";
import type { PaginationDto } from "../scheduling/schedulingDtos.js";
import { toMoneyDto, type MoneyPresentationDto } from "../scheduling/schedulingDtos.js";
import {
  DEFAULT_SCHEDULING_TIMEZONE,
  dhakaDateKey,
  formatZonedDateTime,
} from "../scheduling/time.js";
import type { AppointmentRecord } from "./appointmentRepository.js";

export type AppointmentBookingType = "online" | "pay_at_clinic";

export interface AppointmentDto {
  id: string;
  patientId: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  slotId: string;
  mode: ConsultationMode;
  status: AppointmentStatus;
  /** Persisted operator-marked attendance; never derived from `status`. */
  attendance: AttendanceStatus;
  attendanceMarkedAt?: string;
  attendanceMarkedBy?: string;
  bookingType: AppointmentBookingType;
  /** UTC instant snapshot copied from the Slot at booking time. */
  startsAt: string;
  /** UTC instant snapshot copied from the Slot at booking time. */
  endsAt: string;
  /** Asia/Dhaka presentation of `startsAt`. */
  startsAtDhaka: string;
  /** Asia/Dhaka presentation of `endsAt`. */
  endsAtDhaka: string;
  dateDhaka: string;
  timezone: typeof DEFAULT_SCHEDULING_TIMEZONE;
  /** Persisted booking-time snapshot of the Slot fee, in integer poisha. */
  consultationFeePoisha: number;
  consultationFee: MoneyPresentationDto;
  holdExpiresAt?: string;
  holdExpiresAtDhaka?: string;
  confirmedAt?: string;
  startedAt?: string;
  completedAt?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  cancellationReason?: string;
  rescheduledFromAppointmentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QueueAppointmentDto extends AppointmentDto {
  queuePosition: number;
}

export function toAppointmentDto(record: AppointmentRecord): AppointmentDto {
  return {
    id: record.id,
    patientId: record.patientId,
    operatorId: record.operatorId,
    clinicId: record.clinicId,
    departmentId: record.departmentId,
    slotId: record.slotId,
    mode: record.mode,
    status: record.status,
    attendance: record.attendance ?? "not_marked",
    ...(record.attendanceMarkedAt
      ? { attendanceMarkedAt: record.attendanceMarkedAt.toISOString() }
      : {}),
    ...(record.attendanceMarkedBy
      ? { attendanceMarkedBy: record.attendanceMarkedBy }
      : {}),
    bookingType: record.holdExpiresAt ? "online" : "pay_at_clinic",
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(),
    startsAtDhaka: formatZonedDateTime(record.startsAt),
    endsAtDhaka: formatZonedDateTime(record.endsAt),
    dateDhaka: dhakaDateKey(record.startsAt),
    timezone: DEFAULT_SCHEDULING_TIMEZONE,
    consultationFeePoisha: record.consultationFeePoisha,
    consultationFee: toMoneyDto(record.consultationFeePoisha),
    ...(record.holdExpiresAt
      ? {
          holdExpiresAt: record.holdExpiresAt.toISOString(),
          holdExpiresAtDhaka: formatZonedDateTime(record.holdExpiresAt),
        }
      : {}),
    ...(record.confirmedAt
      ? { confirmedAt: record.confirmedAt.toISOString() }
      : {}),
    ...(record.startedAt ? { startedAt: record.startedAt.toISOString() } : {}),
    ...(record.completedAt
      ? { completedAt: record.completedAt.toISOString() }
      : {}),
    ...(record.cancelledAt
      ? { cancelledAt: record.cancelledAt.toISOString() }
      : {}),
    ...(record.cancelledBy ? { cancelledBy: record.cancelledBy } : {}),
    ...(record.cancellationReason
      ? { cancellationReason: record.cancellationReason }
      : {}),
    ...(record.rescheduledFromAppointmentId
      ? { rescheduledFromAppointmentId: record.rescheduledFromAppointmentId }
      : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export interface PaginatedAppointmentsDto {
  items: AppointmentDto[];
  pagination: PaginationDto;
}
