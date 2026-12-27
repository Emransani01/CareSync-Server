import type { AuditLogInput } from "../operators/operatorRepository.js";
import type {
  AccountStatus,
  AppointmentStatus,
  AttendanceStatus,
  ConsultationMode,
  PaymentMethod,
  SlotStatus,
  UserRole,
  VerificationStatus,
} from "../models/shared/enums.js";

export const ONLINE_HOLD_DURATION_MS = 10 * 60 * 1000;
export const HOLD_EXPIRED_CANCELLATION_REASON =
  "Online booking hold expired";
export const RESCHEDULED_CANCELLATION_REASON = "Rescheduled to another slot";
export const HOLD_CANCELLED_BY_SYSTEM = false;

export type PendingAppointmentAudit = Omit<AuditLogInput, "entityId">;

export interface AppointmentRecord {
  id: string;
  patientId: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  slotId: string;
  mode: ConsultationMode;
  status: AppointmentStatus;
  /** Persisted operator-marked attendance; independent of `status`. */
  attendance: AttendanceStatus;
  attendanceMarkedAt?: Date;
  attendanceMarkedBy?: string;
  startsAt: Date;
  endsAt: Date;
  consultationFeePoisha: number;
  holdExpiresAt?: Date;
  confirmedAt?: Date;
  startedAt?: Date;
  completedAt?: Date;
  cancelledAt?: Date;
  cancelledBy?: string;
  cancellationReason?: string;
  rescheduledFromAppointmentId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AppointmentSlotRecord {
  id: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  startsAt: Date;
  endsAt: Date;
  mode: ConsultationMode;
  feePoisha: number;
  status: SlotStatus;
  heldUntil?: Date;
}

export interface AppointmentBookingContext {
  slot: AppointmentSlotRecord;
  operatorAccount: {
    id: string;
    role: UserRole;
    status: AccountStatus;
  } | null;
  operatorProfile: {
    userId: string;
    departmentId: string;
    clinicIds: string[];
    verificationStatus: VerificationStatus;
    directoryRecordType: "demo" | "real";
    directoryReviewStatus: "not_required" | "pending" | "approved" | "rejected";
    directoryApprovalExpiresAt?: Date;
  } | null;
  clinic: {
    id: string;
    verificationStatus: VerificationStatus;
  } | null;
}

export interface AppointmentIdempotency {
  key: string;
  requestHash: string;
}

export interface CreateAppointmentCommand {
  patientId: string;
  slotId: string;
  paymentMethod: PaymentMethod;
  now: Date;
  /** Present only for online bookings (exactly now + 10 minutes). */
  holdExpiresAt?: Date;
  idempotency?: AppointmentIdempotency;
  audit: PendingAppointmentAudit;
  holdExpiredAudit: PendingAppointmentAudit;
}

export type CreateAppointmentResult =
  | { status: "created"; appointment: AppointmentRecord }
  | { status: "idempotent-replay"; appointment: AppointmentRecord }
  | { status: "idempotency-conflict" }
  | { status: "slot-not-found" }
  | { status: "slot-unavailable" }
  | { status: "slot-in-past" };

export interface CancelAppointmentCommand {
  appointmentId: string;
  actorId: string;
  actorRole: "patient" | "operator";
  reason?: string;
  now: Date;
  audit: AuditLogInput;
  holdExpiredAudit: PendingAppointmentAudit;
}

export type CancelAppointmentResult =
  | { status: "cancelled"; appointment: AppointmentRecord }
  | { status: "not-found" }
  | { status: "invalid-state"; currentStatus: AppointmentStatus }
  | { status: "hold-expired"; appointment: AppointmentRecord };

export interface StartAppointmentCommand {
  appointmentId: string;
  operatorId: string;
  now: Date;
  audit: AuditLogInput;
  holdExpiredAudit: PendingAppointmentAudit;
}

export type StartAppointmentResult =
  | { status: "started"; appointment: AppointmentRecord }
  | { status: "not-found" }
  | { status: "invalid-state"; currentStatus: AppointmentStatus }
  | { status: "hold-expired"; appointment: AppointmentRecord };

export interface CompleteAppointmentCommand {
  appointmentId: string;
  operatorId: string;
  now: Date;
  audit: AuditLogInput;
}

export type CompleteAppointmentResult =
  | { status: "completed"; appointment: AppointmentRecord }
  | { status: "not-found" }
  | { status: "invalid-state"; currentStatus: AppointmentStatus };

export interface MarkAttendanceCommand {
  appointmentId: string;
  operatorId: string;
  attendance: "present" | "absent";
  now: Date;
  audit: AuditLogInput;
}

export type MarkAttendanceResult =
  | { status: "marked"; appointment: AppointmentRecord }
  | { status: "not-found" }
  | { status: "invalid-state"; currentStatus: AppointmentStatus };

export interface RescheduleAppointmentCommand {
  appointmentId: string;
  patientId: string;
  targetSlotId: string;
  now: Date;
  idempotency?: AppointmentIdempotency;
  auditOld: AuditLogInput;
  auditNew: PendingAppointmentAudit;
  holdExpiredAudit: PendingAppointmentAudit;
}

export type RescheduleAppointmentResult =
  | { status: "rescheduled"; appointment: AppointmentRecord }
  | { status: "idempotent-replay"; appointment: AppointmentRecord }
  | { status: "idempotency-conflict" }
  | { status: "not-found" }
  | { status: "invalid-state"; currentStatus: AppointmentStatus }
  | { status: "hold-expired"; appointment: AppointmentRecord }
  | { status: "target-unavailable" }
  | { status: "target-in-past" };

export interface ConfirmAfterPaymentCommand {
  appointmentId: string;
  now: Date;
  audit: PendingAppointmentAudit;
  holdExpiredAudit: PendingAppointmentAudit;
}

export type ConfirmAfterPaymentResult =
  | { status: "confirmed"; appointment: AppointmentRecord }
  | { status: "already-confirmed"; appointment: AppointmentRecord }
  | { status: "not-found" }
  | { status: "not-pending"; currentStatus: AppointmentStatus; appointment: AppointmentRecord }
  | { status: "hold-expired"; appointment: AppointmentRecord };

export interface ExpireHoldCommand {
  appointmentId: string;
  operatorId: string;
  now: Date;
  audit: AuditLogInput;
}

export type ExpireHoldResult =
  | { status: "expired"; appointment: AppointmentRecord }
  | { status: "not-found" }
  | { status: "not-expired" };

export interface ListAppointmentsQuery {
  patientId?: string;
  operatorId?: string;
  clinicId?: string;
  departmentId?: string;
  statuses?: readonly AppointmentStatus[];
  startsAtFrom?: Date;
  startsAtTo?: Date;
  skip: number;
  limit: number;
  sortDirection?: "asc" | "desc";
}

export interface PaginatedAppointmentRecords {
  items: AppointmentRecord[];
  totalItems: number;
}

export interface AppointmentRepository {
  findBookingContext(slotId: string): Promise<AppointmentBookingContext | null>;
  createAppointment(
    command: CreateAppointmentCommand,
  ): Promise<CreateAppointmentResult>;
  findAppointmentById(
    appointmentId: string,
  ): Promise<AppointmentRecord | null>;
  listAppointments(
    query: ListAppointmentsQuery,
  ): Promise<PaginatedAppointmentRecords>;
  cancelAppointment(
    command: CancelAppointmentCommand,
  ): Promise<CancelAppointmentResult>;
  startAppointment(
    command: StartAppointmentCommand,
  ): Promise<StartAppointmentResult>;
  completeAppointment(
    command: CompleteAppointmentCommand,
  ): Promise<CompleteAppointmentResult>;
  markAttendance(
    command: MarkAttendanceCommand,
  ): Promise<MarkAttendanceResult>;
  rescheduleAppointment(
    command: RescheduleAppointmentCommand,
  ): Promise<RescheduleAppointmentResult>;
  confirmAfterPayment(
    command: ConfirmAfterPaymentCommand,
  ): Promise<ConfirmAfterPaymentResult>;
  findExpiredHoldAppointments(
    now: Date,
    limit: number,
  ): Promise<Array<{ appointmentId: string; operatorId: string }>>;
  expireHold(command: ExpireHoldCommand): Promise<ExpireHoldResult>;
}
