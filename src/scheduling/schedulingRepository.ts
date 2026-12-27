import type { AuditLogInput } from "../operators/operatorRepository.js";
import type {
  AccountStatus,
  ConsultationMode,
  SlotStatus,
  UserRole,
} from "../models/shared/enums.js";

export interface SchedulingAccountRecord {
  id: string;
  name: string;
  role: UserRole;
  status: AccountStatus;
}

export interface SchedulingProfileRecord {
  id: string;
  userId: string;
  departmentId: string;
  clinicIds: string[];
  verificationStatus: "pending" | "verified" | "rejected";
  /** Test-fixture mirror of directory approval fields used by booking eligibility. */
  directoryRecordType?: "demo" | "real";
  directoryReviewStatus?: "not_required" | "pending" | "approved" | "rejected";
  directoryApprovalExpiresAt?: Date;
}

export interface SchedulingOperatorContext {
  account: SchedulingAccountRecord;
  profile: SchedulingProfileRecord | null;
}

export interface SchedulingClinicRecord {
  id: string;
  name: string;
  city: string;
  address: string;
  verificationStatus: "pending" | "verified" | "rejected";
}

export interface SchedulingDepartmentRecord {
  id: string;
  name: string;
  slug: string;
}

export interface AvailabilityRuleRecord {
  id: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  timezone: string;
  slotDurationMinutes: number;
  mode: ConsultationMode;
  effectiveFrom?: Date;
  effectiveTo?: Date;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type PendingAuditLogInput = Omit<AuditLogInput, "entityId">;

export interface CreateAvailabilityRuleCommand {
  operatorId: string;
  clinicId: string;
  departmentId: string;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  timezone: string;
  slotDurationMinutes: number;
  mode: ConsultationMode;
  effectiveFrom?: Date;
  effectiveTo?: Date;
  active: boolean;
  audit: PendingAuditLogInput;
}

export interface UpdateAvailabilityRulePatch {
  clinicId?: string;
  dayOfWeek?: number;
  startMinute?: number;
  endMinute?: number;
  timezone?: string;
  slotDurationMinutes?: number;
  mode?: ConsultationMode;
  effectiveFrom?: Date | null;
  effectiveTo?: Date | null;
  active?: boolean;
}

export interface UpdateAvailabilityRuleCommand {
  ruleId: string;
  operatorId: string;
  patch: UpdateAvailabilityRulePatch;
  audit: AuditLogInput;
}

export interface SlotRecord {
  id: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  availabilityRuleId: string;
  startsAt: Date;
  endsAt: Date;
  mode: ConsultationMode;
  feePoisha: number;
  status: SlotStatus;
  heldUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateSlotCommand {
  operatorId: string;
  clinicId: string;
  departmentId: string;
  availabilityRuleId: string;
  startsAt: Date;
  endsAt: Date;
  mode: ConsultationMode;
  feePoisha: number;
  audit: PendingAuditLogInput;
}

export type CreateSlotResult =
  | { status: "created"; slot: SlotRecord }
  | { status: "overlap"; conflictingSlotId: string };

export interface UpdateSlotCommand {
  slotId: string;
  operatorId: string;
  startsAt?: Date;
  endsAt?: Date;
  mode?: ConsultationMode;
  clinicId?: string;
  feePoisha?: number;
  status?: "available" | "cancelled";
  now: Date;
  audit: AuditLogInput;
}

export type UpdateSlotResult =
  | { status: "updated"; slot: SlotRecord }
  | { status: "not-found" }
  | { status: "invalid-status"; currentStatus: SlotStatus }
  | { status: "past" }
  | { status: "overlap"; conflictingSlotId: string };

export interface DeleteSlotCommand {
  slotId: string;
  operatorId: string;
  now: Date;
  audit: AuditLogInput;
}

export type DeleteSlotResult =
  | { status: "deleted"; slot: SlotRecord }
  | { status: "not-found" }
  | { status: "invalid-status"; currentStatus: SlotStatus };

export interface ListSlotsQuery {
  operatorId?: string;
  clinicId?: string;
  departmentId?: string;
  availabilityRuleId?: string;
  mode?: ConsultationMode;
  statuses?: readonly SlotStatus[];
  startsAfter?: Date;
  startsBefore?: Date;
  endsAfter?: Date;
  endsBefore?: Date;
  skip: number;
  limit: number;
  sortDirection?: "asc" | "desc";
}

export interface PaginatedSlotRecords {
  items: SlotRecord[];
  totalItems: number;
}

export interface ScheduleLockRecord {
  operatorId: string;
  ownerToken: string;
  active: boolean;
  acquiredAt: Date;
  expiresAt: Date;
  releasedAt?: Date;
}

export interface AcquireScheduleLockCommand {
  operatorId: string;
  ownerToken: string;
  now: Date;
  expiresAt: Date;
}

export interface SchedulingRepository {
  findOperatorContext(userId: string): Promise<SchedulingOperatorContext | null>;
  findClinicById(clinicId: string): Promise<SchedulingClinicRecord | null>;
  findDepartmentById(
    departmentId: string,
  ): Promise<SchedulingDepartmentRecord | null>;

  acquireScheduleLock(
    command: AcquireScheduleLockCommand,
  ): Promise<ScheduleLockRecord | null>;
  renewScheduleLock(command: {
    operatorId: string;
    ownerToken: string;
    now: Date;
    expiresAt: Date;
  }): Promise<ScheduleLockRecord | null>;
  releaseScheduleLock(command: {
    operatorId: string;
    ownerToken: string;
    now: Date;
  }): Promise<boolean>;
  findScheduleLock(operatorId: string): Promise<ScheduleLockRecord | null>;

  createAvailabilityRule(
    command: CreateAvailabilityRuleCommand,
  ): Promise<AvailabilityRuleRecord>;
  findAvailabilityRuleById(
    ruleId: string,
  ): Promise<AvailabilityRuleRecord | null>;
  listAvailabilityRulesByOperator(
    operatorId: string,
    includeInactive: boolean,
  ): Promise<AvailabilityRuleRecord[]>;
  findOverlappingActiveRules(input: {
    operatorId: string;
    dayOfWeek: number;
    mode: ConsultationMode;
    startMinute: number;
    endMinute: number;
    excludeRuleId?: string;
  }): Promise<AvailabilityRuleRecord[]>;
  updateAvailabilityRule(
    command: UpdateAvailabilityRuleCommand,
  ): Promise<AvailabilityRuleRecord | null>;

  createSlot(command: CreateSlotCommand): Promise<CreateSlotResult>;
  findSlotById(slotId: string): Promise<SlotRecord | null>;
  findPublicVisibleSlotById(
    slotId: string,
    now: Date,
  ): Promise<SlotRecord | null>;
  listSlots(query: ListSlotsQuery): Promise<PaginatedSlotRecords>;
  listPublicVisibleSlots(
    query: ListSlotsQuery,
    now: Date,
  ): Promise<PaginatedSlotRecords>;
  findConflictingSlots(input: {
    operatorId: string;
    startsAt: Date;
    endsAt: Date;
    excludeSlotId?: string;
  }): Promise<SlotRecord[]>;
  updateSlot(command: UpdateSlotCommand): Promise<UpdateSlotResult>;
  deleteSlot(command: DeleteSlotCommand): Promise<DeleteSlotResult>;
}
