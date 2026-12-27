import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type {
  AvailabilityRuleRecord,
  CreateAvailabilityRuleCommand,
  CreateSlotCommand,
  CreateSlotResult,
  DeleteSlotCommand,
  DeleteSlotResult,
  ListSlotsQuery,
  PaginatedSlotRecords,
  ScheduleLockRecord,
  SchedulingAccountRecord,
  SchedulingClinicRecord,
  SchedulingDepartmentRecord,
  SchedulingOperatorContext,
  SchedulingProfileRecord,
  SchedulingRepository,
  SlotRecord,
  UpdateAvailabilityRuleCommand,
  UpdateSlotCommand,
  UpdateSlotResult,
} from "../../src/scheduling/schedulingRepository.js";
import type { SlotStatus } from "../../src/models/shared/enums.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneRule(rule: AvailabilityRuleRecord): AvailabilityRuleRecord {
  return {
    ...rule,
    ...(rule.effectiveFrom ? { effectiveFrom: new Date(rule.effectiveFrom) } : {}),
    ...(rule.effectiveTo ? { effectiveTo: new Date(rule.effectiveTo) } : {}),
    createdAt: new Date(rule.createdAt),
    updatedAt: new Date(rule.updatedAt),
  };
}

function cloneSlot(slot: SlotRecord): SlotRecord {
  return {
    ...slot,
    startsAt: new Date(slot.startsAt),
    endsAt: new Date(slot.endsAt),
    ...(slot.heldUntil ? { heldUntil: new Date(slot.heldUntil) } : {}),
    createdAt: new Date(slot.createdAt),
    updatedAt: new Date(slot.updatedAt),
  };
}

/**
 * In-memory scheduling persistence boundary mirroring the Mongoose adapter's
 * observable semantics (overlap queries, ownership scoping, retained lease
 * records, audit pairing). Used by unit and HTTP tests without MongoDB.
 */
export class InMemorySchedulingRepository implements SchedulingRepository {
  public readonly accounts = new Map<string, SchedulingAccountRecord>();
  public readonly profiles = new Map<string, SchedulingProfileRecord>();
  public readonly clinics = new Map<string, SchedulingClinicRecord>();
  public readonly departments = new Map<string, SchedulingDepartmentRecord>();
  public readonly rules: AvailabilityRuleRecord[] = [];
  public readonly slots: SlotRecord[] = [];
  public readonly locks = new Map<string, ScheduleLockRecord>();
  public readonly audits: AuditLogInput[] = [];
  public failNextAuditAppend = false;

  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  addDepartment(
    input: Omit<SchedulingDepartmentRecord, "id"> & { id?: string },
  ): string {
    const id = input.id ?? newId();
    this.departments.set(id, {
      id,
      name: input.name,
      slug: input.slug,
    });
    return id;
  }

  addClinic(
    input: Omit<SchedulingClinicRecord, "id"> & { id?: string },
  ): string {
    const id = input.id ?? newId();
    this.clinics.set(id, {
      id,
      name: input.name,
      city: input.city,
      address: input.address,
      verificationStatus: input.verificationStatus,
    });
    return id;
  }

  addAccount(account: SchedulingAccountRecord): void {
    this.accounts.set(account.id, { ...account });
  }

  addProfile(
    profile: Omit<SchedulingProfileRecord, "id"> & { id?: string },
  ): SchedulingProfileRecord {
    const record: SchedulingProfileRecord = {
      id: profile.id ?? newId(),
      userId: profile.userId,
      departmentId: profile.departmentId,
      clinicIds: [...profile.clinicIds],
      verificationStatus: profile.verificationStatus,
      ...(profile.directoryRecordType !== undefined
        ? { directoryRecordType: profile.directoryRecordType }
        : {}),
      ...(profile.directoryReviewStatus !== undefined
        ? { directoryReviewStatus: profile.directoryReviewStatus }
        : {}),
      ...(profile.directoryApprovalExpiresAt !== undefined
        ? {
            directoryApprovalExpiresAt: new Date(
              profile.directoryApprovalExpiresAt,
            ),
          }
        : {}),
    };
    this.profiles.set(record.userId, record);
    return { ...record, clinicIds: [...record.clinicIds] };
  }

  private appendAudit(_audit: AuditLogInput): void {
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic audit append failure.");
    }
    this.audits.push({ ..._audit });
  }

  async findOperatorContext(
    userId: string,
  ): Promise<SchedulingOperatorContext | null> {
    const account = this.accounts.get(userId);
    if (!account) {
      return null;
    }
    const profile = this.profiles.get(userId);
    return {
      account: { ...account },
      profile: profile
        ? { ...profile, clinicIds: [...profile.clinicIds] }
        : null,
    };
  }

  async findClinicById(
    clinicId: string,
  ): Promise<SchedulingClinicRecord | null> {
    const clinic = this.clinics.get(clinicId);
    return clinic ? { ...clinic } : null;
  }

  async findDepartmentById(
    departmentId: string,
  ): Promise<SchedulingDepartmentRecord | null> {
    const department = this.departments.get(departmentId);
    return department ? { ...department } : null;
  }

  async acquireScheduleLock(command: {
    operatorId: string;
    ownerToken: string;
    now: Date;
    expiresAt: Date;
  }): Promise<ScheduleLockRecord | null> {
    const existing = this.locks.get(command.operatorId);
    if (
      existing &&
      existing.active &&
      existing.expiresAt.getTime() > command.now.getTime()
    ) {
      return null;
    }
    const record: ScheduleLockRecord = {
      operatorId: command.operatorId,
      ownerToken: command.ownerToken,
      active: true,
      acquiredAt: new Date(command.now),
      expiresAt: new Date(command.expiresAt),
    };
    this.locks.set(command.operatorId, record);
    return { ...record, acquiredAt: new Date(record.acquiredAt), expiresAt: new Date(record.expiresAt) };
  }

  async renewScheduleLock(command: {
    operatorId: string;
    ownerToken: string;
    now: Date;
    expiresAt: Date;
  }): Promise<ScheduleLockRecord | null> {
    const existing = this.locks.get(command.operatorId);
    if (
      !existing ||
      !existing.active ||
      existing.ownerToken !== command.ownerToken ||
      existing.expiresAt.getTime() <= command.now.getTime()
    ) {
      return null;
    }
    existing.expiresAt = new Date(command.expiresAt);
    return { ...existing, acquiredAt: new Date(existing.acquiredAt), expiresAt: new Date(existing.expiresAt) };
  }

  async releaseScheduleLock(command: {
    operatorId: string;
    ownerToken: string;
    now: Date;
  }): Promise<boolean> {
    const existing = this.locks.get(command.operatorId);
    if (!existing || !existing.active || existing.ownerToken !== command.ownerToken) {
      return false;
    }
    existing.active = false;
    existing.releasedAt = new Date(command.now);
    return true;
  }

  async findScheduleLock(
    operatorId: string,
  ): Promise<ScheduleLockRecord | null> {
    const existing = this.locks.get(operatorId);
    return existing
      ? {
          ...existing,
          acquiredAt: new Date(existing.acquiredAt),
          expiresAt: new Date(existing.expiresAt),
          ...(existing.releasedAt
            ? { releasedAt: new Date(existing.releasedAt) }
            : {}),
        }
      : null;
  }

  async createAvailabilityRule(
    command: CreateAvailabilityRuleCommand,
  ): Promise<AvailabilityRuleRecord> {
    const timestamp = this.now();
    const record: AvailabilityRuleRecord = {
      id: newId(),
      operatorId: command.operatorId,
      clinicId: command.clinicId,
      departmentId: command.departmentId,
      dayOfWeek: command.dayOfWeek,
      startMinute: command.startMinute,
      endMinute: command.endMinute,
      timezone: command.timezone,
      slotDurationMinutes: command.slotDurationMinutes,
      mode: command.mode,
      ...(command.effectiveFrom
        ? { effectiveFrom: new Date(command.effectiveFrom) }
        : {}),
      ...(command.effectiveTo
        ? { effectiveTo: new Date(command.effectiveTo) }
        : {}),
      active: command.active,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.appendAudit({ ...command.audit, entityId: record.id });
    this.rules.push(record);
    return cloneRule(record);
  }

  async findAvailabilityRuleById(
    ruleId: string,
  ): Promise<AvailabilityRuleRecord | null> {
    const rule = this.rules.find((entry) => entry.id === ruleId);
    return rule ? cloneRule(rule) : null;
  }

  async listAvailabilityRulesByOperator(
    operatorId: string,
    includeInactive: boolean,
  ): Promise<AvailabilityRuleRecord[]> {
    return this.rules
      .filter(
        (rule) =>
          rule.operatorId === operatorId &&
          (includeInactive || rule.active),
      )
      .sort(
        (left, right) =>
          left.dayOfWeek - right.dayOfWeek ||
          left.startMinute - right.startMinute ||
          left.id.localeCompare(right.id),
      )
      .map(cloneRule);
  }

  async findOverlappingActiveRules(input: {
    operatorId: string;
    dayOfWeek: number;
    mode: AvailabilityRuleRecord["mode"];
    startMinute: number;
    endMinute: number;
    excludeRuleId?: string;
  }): Promise<AvailabilityRuleRecord[]> {
    return this.rules
      .filter(
        (rule) =>
          rule.operatorId === input.operatorId &&
          rule.dayOfWeek === input.dayOfWeek &&
          rule.mode === input.mode &&
          rule.active &&
          rule.startMinute < input.endMinute &&
          rule.endMinute > input.startMinute &&
          rule.id !== input.excludeRuleId,
      )
      .map(cloneRule);
  }

  async updateAvailabilityRule(
    command: UpdateAvailabilityRuleCommand,
  ): Promise<AvailabilityRuleRecord | null> {
    const index = this.rules.findIndex(
      (rule) =>
        rule.id === command.ruleId && rule.operatorId === command.operatorId,
    );
    const existing = this.rules[index];
    if (index < 0 || !existing) {
      return null;
    }
    const patch = command.patch;
    const updated: AvailabilityRuleRecord = {
      ...existing,
      ...(patch.clinicId !== undefined ? { clinicId: patch.clinicId } : {}),
      ...(patch.dayOfWeek !== undefined ? { dayOfWeek: patch.dayOfWeek } : {}),
      ...(patch.startMinute !== undefined
        ? { startMinute: patch.startMinute }
        : {}),
      ...(patch.endMinute !== undefined ? { endMinute: patch.endMinute } : {}),
      ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
      ...(patch.slotDurationMinutes !== undefined
        ? { slotDurationMinutes: patch.slotDurationMinutes }
        : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.active !== undefined ? { active: patch.active } : {}),
      updatedAt: this.now(),
    };
    if (patch.effectiveFrom === null) {
      delete updated.effectiveFrom;
    } else if (patch.effectiveFrom !== undefined) {
      updated.effectiveFrom = new Date(patch.effectiveFrom);
    }
    if (patch.effectiveTo === null) {
      delete updated.effectiveTo;
    } else if (patch.effectiveTo !== undefined) {
      updated.effectiveTo = new Date(patch.effectiveTo);
    }
    this.appendAudit(command.audit);
    this.rules[index] = updated;
    return cloneRule(updated);
  }

  private hasOverlap(input: {
    operatorId: string;
    startsAt: Date;
    endsAt: Date;
    excludeSlotId?: string;
  }): SlotRecord | undefined {
    return this.slots.find(
      (slot) =>
        slot.operatorId === input.operatorId &&
        slot.status !== "cancelled" &&
        slot.id !== input.excludeSlotId &&
        slot.startsAt.getTime() < input.endsAt.getTime() &&
        input.startsAt.getTime() < slot.endsAt.getTime(),
    );
  }

  async createSlot(command: CreateSlotCommand): Promise<CreateSlotResult> {
    const conflict = this.hasOverlap({
      operatorId: command.operatorId,
      startsAt: command.startsAt,
      endsAt: command.endsAt,
    });
    if (conflict) {
      return { status: "overlap", conflictingSlotId: conflict.id };
    }
    const timestamp = this.now();
    const record: SlotRecord = {
      id: newId(),
      operatorId: command.operatorId,
      clinicId: command.clinicId,
      departmentId: command.departmentId,
      availabilityRuleId: command.availabilityRuleId,
      startsAt: new Date(command.startsAt),
      endsAt: new Date(command.endsAt),
      mode: command.mode,
      feePoisha: command.feePoisha,
      status: "available",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.appendAudit({ ...command.audit, entityId: record.id });
    this.slots.push(record);
    return { status: "created", slot: cloneSlot(record) };
  }

  async findSlotById(slotId: string): Promise<SlotRecord | null> {
    const slot = this.slots.find((entry) => entry.id === slotId);
    return slot ? cloneSlot(slot) : null;
  }

  private matchesVisibility(slot: SlotRecord, now: Date): boolean {
    if (slot.status !== "available" || slot.startsAt.getTime() <= now.getTime()) {
      return false;
    }
    const account = this.accounts.get(slot.operatorId);
    const profile = this.profiles.get(slot.operatorId);
    const clinic = this.clinics.get(slot.clinicId);
    return (
      account?.role === "operator" &&
      account.status === "active" &&
      profile?.verificationStatus === "verified" &&
      clinic?.verificationStatus === "verified"
    );
  }

  async findPublicVisibleSlotById(
    slotId: string,
    now: Date,
  ): Promise<SlotRecord | null> {
    const slot = this.slots.find((entry) => entry.id === slotId);
    if (!slot || !this.matchesVisibility(slot, now)) {
      return null;
    }
    return cloneSlot(slot);
  }

  private query(query: ListSlotsQuery): PaginatedSlotRecords {
    const filtered = this.slots.filter((slot) => {
      if (query.operatorId && slot.operatorId !== query.operatorId) return false;
      if (query.clinicId && slot.clinicId !== query.clinicId) return false;
      if (query.departmentId && slot.departmentId !== query.departmentId) return false;
      if (
        query.availabilityRuleId &&
        slot.availabilityRuleId !== query.availabilityRuleId
      ) {
        return false;
      }
      if (query.mode && slot.mode !== query.mode) return false;
      if (query.statuses && !query.statuses.includes(slot.status)) return false;
      if (query.startsAfter && !(slot.startsAt.getTime() > query.startsAfter.getTime())) {
        return false;
      }
      if (query.startsBefore && !(slot.startsAt.getTime() < query.startsBefore.getTime())) {
        return false;
      }
      if (query.endsAfter && !(slot.endsAt.getTime() > query.endsAfter.getTime())) {
        return false;
      }
      if (query.endsBefore && !(slot.endsAt.getTime() < query.endsBefore.getTime())) {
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
      items: filtered.slice(query.skip, query.skip + query.limit).map(cloneSlot),
      totalItems: filtered.length,
    };
  }

  async listSlots(query: ListSlotsQuery): Promise<PaginatedSlotRecords> {
    return this.query(query);
  }

  async listPublicVisibleSlots(
    query: ListSlotsQuery,
    now: Date,
  ): Promise<PaginatedSlotRecords> {
    const visibleIds = new Set(
      this.slots
        .filter((slot) => this.matchesVisibility(slot, now))
        .map((slot) => slot.id),
    );
    const effectiveQuery: ListSlotsQuery = {
      ...query,
      statuses: ["available"],
      startsAfter:
        query.startsAfter && query.startsAfter.getTime() > now.getTime()
          ? query.startsAfter
          : now,
    };
    // Re-apply pagination after visibility filtering to mirror the indexed
    // Mongoose query over verified operator/clinic ids.
    const all = this.query({
      ...effectiveQuery,
      skip: 0,
      limit: Number.MAX_SAFE_INTEGER,
    });
    const visible = all.items.filter((slot) => visibleIds.has(slot.id));
    return {
      items: visible.slice(query.skip, query.skip + query.limit),
      totalItems: visible.length,
    };
  }

  async findConflictingSlots(input: {
    operatorId: string;
    startsAt: Date;
    endsAt: Date;
    excludeSlotId?: string;
  }): Promise<SlotRecord[]> {
    return this.slots
      .filter(
        (slot) =>
          slot.operatorId === input.operatorId &&
          slot.status !== "cancelled" &&
          slot.id !== input.excludeSlotId &&
          slot.startsAt.getTime() < input.endsAt.getTime() &&
          input.startsAt.getTime() < slot.endsAt.getTime(),
      )
      .map(cloneSlot);
  }

  async updateSlot(command: UpdateSlotCommand): Promise<UpdateSlotResult> {
    const index = this.slots.findIndex(
      (slot) =>
        slot.id === command.slotId && slot.operatorId === command.operatorId,
    );
    const existing = this.slots[index];
    if (index < 0 || !existing) {
      return { status: "not-found" };
    }
    const current = cloneSlot(existing);
    if (current.status !== "available" && current.status !== "cancelled") {
      return { status: "invalid-status", currentStatus: current.status };
    }
    const nextStatus: SlotStatus = command.status ?? current.status;
    const nextFee = command.feePoisha ?? current.feePoisha;
    const nextStartsAt = command.startsAt ?? current.startsAt;
    const nextEndsAt = command.endsAt ?? current.endsAt;
    const nextMode = command.mode ?? current.mode;
    const nextClinicId = command.clinicId ?? current.clinicId;
    const statusChanged = nextStatus !== current.status;
    const feeChanged = nextFee !== current.feePoisha;
    const intervalChanged =
      nextStartsAt.getTime() !== current.startsAt.getTime() ||
      nextEndsAt.getTime() !== current.endsAt.getTime();
    const modeChanged = nextMode !== current.mode;
    const clinicChanged = nextClinicId !== current.clinicId;
    const hasDetailChange =
      intervalChanged || modeChanged || clinicChanged || feeChanged;

    if (
      current.status === "cancelled" &&
      hasDetailChange &&
      !(statusChanged && nextStatus === "available")
    ) {
      return { status: "invalid-status", currentStatus: current.status };
    }
    if (nextStatus === "available" && current.status === "cancelled") {
      if (current.startsAt.getTime() <= command.now.getTime()) {
        return { status: "past" };
      }
    }
    if (
      nextStatus !== "cancelled" &&
      (intervalChanged || (statusChanged && nextStatus === "available"))
    ) {
      const conflict = this.hasOverlap({
        operatorId: current.operatorId,
        startsAt: nextStartsAt,
        endsAt: nextEndsAt,
        excludeSlotId: current.id,
      });
      if (conflict) {
        return { status: "overlap", conflictingSlotId: conflict.id };
      }
    }
    if (!statusChanged && !hasDetailChange) {
      return { status: "updated", slot: current };
    }
    const updated: SlotRecord = {
      ...existing,
      ...(statusChanged ? { status: nextStatus } : {}),
      ...(feeChanged ? { feePoisha: nextFee } : {}),
      ...(intervalChanged
        ? { startsAt: new Date(nextStartsAt), endsAt: new Date(nextEndsAt) }
        : {}),
      ...(modeChanged ? { mode: nextMode } : {}),
      ...(clinicChanged ? { clinicId: nextClinicId } : {}),
      updatedAt: this.now(),
    };
    this.appendAudit(command.audit);
    this.slots[index] = updated;
    return { status: "updated", slot: cloneSlot(updated) };
  }

  async deleteSlot(command: DeleteSlotCommand): Promise<DeleteSlotResult> {
    const index = this.slots.findIndex(
      (slot) =>
        slot.id === command.slotId && slot.operatorId === command.operatorId,
    );
    const existing = this.slots[index];
    if (index < 0 || !existing) {
      return { status: "not-found" };
    }
    if (existing.status !== "available" && existing.status !== "cancelled") {
      return { status: "invalid-status", currentStatus: existing.status };
    }
    this.slots.splice(index, 1);
    this.appendAudit(command.audit);
    return { status: "deleted", slot: cloneSlot(existing) };
  }
}
