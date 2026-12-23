import { buildAuditSummary } from "../audit/auditRedaction.js";
import { AppError } from "../utils/appError.js";
import { logger } from "../utils/logger.js";
import { computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import { objectIdSchema } from "../validation/auth.schemas.js";
import {
  availabilityRuleCreateSchema,
  availabilityRuleListQuerySchema,
  availabilityRuleUpdateSchema,
  operatorSlotListQuerySchema,
  publicSlotListQuerySchema,
  slotCreateSchema,
  slotStatusUpdateSchema,
  slotUpdateSchema,
  type AvailabilityRuleCreateInput,
  type AvailabilityRuleUpdateInput,
  type OperatorSlotListQuery,
  type PublicSlotListQuery,
  type SlotCreateInput,
  type SlotUpdateInput,
} from "../validation/scheduling.schemas.js";
import {
  buildPagination,
  toAvailabilityRuleDto,
  toPublicSlotDto,
  toSlotDto,
  type AvailabilityRuleDto,
  type PaginationDto,
  type PublicSlotDto,
  type SlotDto,
} from "./schedulingDtos.js";
import {
  availabilityRuleInactive,
  availabilityRuleOverlap,
  invalidReference,
  operatorNotVerified,
  operatorProfileNotFound,
  resourceNotFound,
  slotInPast,
  slotNotModifiable,
  slotOverlap,
} from "./schedulingErrors.js";
import type { ScheduleLockService } from "./scheduleLockService.js";
import type {
  AvailabilityRuleRecord,
  SchedulingOperatorContext,
  SchedulingRepository,
} from "./schedulingRepository.js";
import {
  DEFAULT_SCHEDULING_TIMEZONE,
  dhakaDayRange,
  getZonedMinuteOfDay,
  getZonedWeekday,
} from "./time.js";

export interface SchedulingServiceDependencies {
  repository: SchedulingRepository;
  lockService: Pick<ScheduleLockService, "acquireLease" | "releaseLease">;
  now?: () => Date;
}

export interface PaginatedResult<T> {
  items: T[];
  pagination: PaginationDto;
}

function normalizeId(value: string): string {
  return value.toLowerCase();
}

export class SchedulingService {
  private readonly repository: SchedulingRepository;
  private readonly lockService: Pick<
    ScheduleLockService,
    "acquireLease" | "releaseLease"
  >;
  private readonly now: () => Date;

  constructor(dependencies: SchedulingServiceDependencies) {
    this.repository = dependencies.repository;
    this.lockService = dependencies.lockService;
    this.now = dependencies.now ?? (() => new Date());
  }

  private async loadVerifiedOperator(
    operatorId: string,
  ): Promise<
    SchedulingOperatorContext & {
      profile: NonNullable<SchedulingOperatorContext["profile"]>;
    }
  > {
    const context = await this.repository.findOperatorContext(operatorId);
    if (!context || context.account.role !== "operator" || !context.profile) {
      throw operatorProfileNotFound();
    }
    if (context.account.status !== "active") {
      throw operatorNotVerified();
    }
    if (context.profile.verificationStatus !== "verified") {
      throw operatorNotVerified();
    }
    return context as SchedulingOperatorContext & {
      profile: NonNullable<SchedulingOperatorContext["profile"]>;
    };
  }

  private async withOperatorLock<T>(
    operatorId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const lease = await this.lockService.acquireLease(operatorId);
    try {
      return await operation();
    } finally {
      try {
        await this.lockService.releaseLease(operatorId, lease.ownerToken);
      } catch (error) {
        logger.warn("Failed to release operator schedule lock", {
          operatorId,
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      }
    }
  }

  private async assertClinicAssociated(
    profileClinicIds: readonly string[],
    clinicId: string,
  ): Promise<void> {
    if (!profileClinicIds.includes(clinicId)) {
      throw invalidReference(
        "clinicId",
        "The referenced clinic must be associated with the operator.",
      );
    }
    const clinic = await this.repository.findClinicById(clinicId);
    if (!clinic) {
      throw invalidReference("clinicId", "The referenced clinic does not exist.");
    }
    // Slots and rules may only be created or moved to a clinic that passed
    // Admin verification; association alone is not sufficient.
    if (clinic.verificationStatus !== "verified") {
      throw invalidReference(
        "clinicId",
        "The referenced clinic must be verified.",
      );
    }
  }

  private validateRuleConfiguration(rule: {
    startMinute: number;
    endMinute: number;
    slotDurationMinutes: number;
    effectiveFrom?: Date;
    effectiveTo?: Date;
  }): void {
    if (rule.endMinute <= rule.startMinute) {
      throw invalidReference(
        "endMinute",
        "endMinute must be later than startMinute.",
      );
    }
    if (rule.slotDurationMinutes > rule.endMinute - rule.startMinute) {
      throw invalidReference(
        "slotDurationMinutes",
        "slotDurationMinutes must fit within the availability window.",
      );
    }
    if (
      rule.effectiveFrom &&
      rule.effectiveTo &&
      rule.effectiveTo.getTime() <= rule.effectiveFrom.getTime()
    ) {
      throw invalidReference(
        "effectiveTo",
        "effectiveTo must be later than effectiveFrom.",
      );
    }
  }

  private async assertNoRuleOverlap(input: {
    operatorId: string;
    dayOfWeek: number;
    mode: AvailabilityRuleRecord["mode"];
    startMinute: number;
    endMinute: number;
    excludeRuleId?: string;
  }): Promise<void> {
    const overlaps = await this.repository.findOverlappingActiveRules(input);
    if (overlaps.length > 0) {
      throw availabilityRuleOverlap();
    }
  }

  async createAvailabilityRule(
    operatorId: string,
    rawInput: unknown,
  ): Promise<AvailabilityRuleDto> {
    const input: AvailabilityRuleCreateInput = parseWithZod(
      availabilityRuleCreateSchema,
      rawInput,
    );
    const context = await this.loadVerifiedOperator(operatorId);
    const clinicId = normalizeId(input.clinicId);
    await this.assertClinicAssociated(context.profile.clinicIds, clinicId);
    if (input.departmentId !== undefined) {
      if (normalizeId(input.departmentId) !== context.profile.departmentId) {
        throw invalidReference(
          "departmentId",
          "The department must match the operator's department.",
        );
      }
    }
    const department = await this.repository.findDepartmentById(
      context.profile.departmentId,
    );
    if (!department) {
      throw invalidReference(
        "departmentId",
        "The operator's department does not exist.",
      );
    }

    return this.withOperatorLock(operatorId, async () => {
      await this.assertNoRuleOverlap({
        operatorId,
        dayOfWeek: input.dayOfWeek,
        mode: input.mode,
        startMinute: input.startMinute,
        endMinute: input.endMinute,
      });
      const created = await this.repository.createAvailabilityRule({
        operatorId,
        clinicId,
        departmentId: context.profile.departmentId,
        dayOfWeek: input.dayOfWeek,
        startMinute: input.startMinute,
        endMinute: input.endMinute,
        timezone: input.timezone,
        slotDurationMinutes: input.slotDurationMinutes,
        mode: input.mode,
        ...(input.effectiveFrom ? { effectiveFrom: input.effectiveFrom } : {}),
        ...(input.effectiveTo ? { effectiveTo: input.effectiveTo } : {}),
        active: true,
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action: "availability_rule.created",
          entityType: "AvailabilityRule",
          redactedSummary: buildAuditSummary("Availability rule created", {
            dayOfWeek: input.dayOfWeek,
            startMinute: input.startMinute,
            endMinute: input.endMinute,
            mode: input.mode,
          }),
        },
      });
      return toAvailabilityRuleDto(created);
    });
  }

  async updateAvailabilityRule(
    operatorId: string,
    rawRuleId: unknown,
    rawInput: unknown,
  ): Promise<AvailabilityRuleDto> {
    const ruleId = normalizeId(parseWithZod(objectIdSchema, rawRuleId));
    const input: AvailabilityRuleUpdateInput = parseWithZod(
      availabilityRuleUpdateSchema,
      rawInput,
    );
    const context = await this.loadVerifiedOperator(operatorId);

    return this.withOperatorLock(operatorId, async () => {
      const existing = await this.repository.findAvailabilityRuleById(ruleId);
      if (!existing || existing.operatorId !== operatorId) {
        throw resourceNotFound();
      }
      if (input.clinicId !== undefined) {
        const clinicId = normalizeId(input.clinicId);
        await this.assertClinicAssociated(context.profile.clinicIds, clinicId);
      }
      const merged = {
        dayOfWeek: input.dayOfWeek ?? existing.dayOfWeek,
        startMinute: input.startMinute ?? existing.startMinute,
        endMinute: input.endMinute ?? existing.endMinute,
        slotDurationMinutes:
          input.slotDurationMinutes ?? existing.slotDurationMinutes,
        mode: input.mode ?? existing.mode,
        active: input.active ?? existing.active,
        effectiveFrom:
          input.effectiveFrom === null
            ? undefined
            : (input.effectiveFrom ?? existing.effectiveFrom),
        effectiveTo:
          input.effectiveTo === null
            ? undefined
            : (input.effectiveTo ?? existing.effectiveTo),
      };
      this.validateRuleConfiguration(merged);
      if (merged.active) {
        await this.assertNoRuleOverlap({
          operatorId,
          dayOfWeek: merged.dayOfWeek,
          mode: merged.mode,
          startMinute: merged.startMinute,
          endMinute: merged.endMinute,
          excludeRuleId: ruleId,
        });
      }
      const updated = await this.repository.updateAvailabilityRule({
        ruleId,
        operatorId,
        patch: {
          ...(input.clinicId !== undefined
            ? { clinicId: normalizeId(input.clinicId) }
            : {}),
          ...(input.dayOfWeek !== undefined
            ? { dayOfWeek: input.dayOfWeek }
            : {}),
          ...(input.startMinute !== undefined
            ? { startMinute: input.startMinute }
            : {}),
          ...(input.endMinute !== undefined
            ? { endMinute: input.endMinute }
            : {}),
          ...(input.slotDurationMinutes !== undefined
            ? { slotDurationMinutes: input.slotDurationMinutes }
            : {}),
          ...(input.timezone !== undefined
            ? { timezone: input.timezone }
            : {}),
          ...(input.mode !== undefined ? { mode: input.mode } : {}),
          ...(input.effectiveFrom !== undefined
            ? { effectiveFrom: input.effectiveFrom }
            : {}),
          ...(input.effectiveTo !== undefined
            ? { effectiveTo: input.effectiveTo }
            : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
        },
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action:
            input.active === false && existing.active
              ? "availability_rule.deactivated"
              : "availability_rule.updated",
          entityType: "AvailabilityRule",
          entityId: ruleId,
          redactedSummary: buildAuditSummary("Availability rule updated", {
            fields: Object.keys(input).sort().join(","),
            active: merged.active,
          }),
        },
      });
      if (!updated) {
        throw resourceNotFound();
      }
      return toAvailabilityRuleDto(updated);
    });
  }

  async deactivateAvailabilityRule(
    operatorId: string,
    rawRuleId: unknown,
  ): Promise<AvailabilityRuleDto> {
    return this.updateAvailabilityRule(operatorId, rawRuleId, {
      active: false,
    });
  }

  async listAvailabilityRules(
    operatorId: string,
    rawQuery: unknown,
  ): Promise<AvailabilityRuleDto[]> {
    const query = parseWithZod(availabilityRuleListQuerySchema, rawQuery);
    const context = await this.repository.findOperatorContext(operatorId);
    if (!context || context.account.role !== "operator" || !context.profile) {
      throw operatorProfileNotFound();
    }
    const records = await this.repository.listAvailabilityRulesByOperator(
      operatorId,
      query.includeInactive === "true",
    );
    return records.map(toAvailabilityRuleDto);
  }

  private validateSlotAgainstRule(
    input: SlotCreateInput,
    rule: AvailabilityRuleRecord,
    now: Date,
  ): void {
    if (!rule.active) {
      throw availabilityRuleInactive();
    }
    const expectedDurationMs = rule.slotDurationMinutes * 60_000;
    const actualDurationMs = input.endsAt.getTime() - input.startsAt.getTime();
    if (actualDurationMs !== expectedDurationMs) {
      throw invalidReference(
        "endsAt",
        "Slot duration must match the availability rule's slotDurationMinutes.",
      );
    }
    if (input.startsAt.getTime() <= now.getTime()) {
      throw slotInPast();
    }
    const timezone = rule.timezone || DEFAULT_SCHEDULING_TIMEZONE;
    const localWeekday = getZonedWeekday(input.startsAt, timezone);
    if (localWeekday !== rule.dayOfWeek) {
      throw invalidReference(
        "startsAt",
        "Slot must start on the availability rule's local day of week.",
      );
    }
    const localStartMinute = getZonedMinuteOfDay(input.startsAt, timezone);
    const localEndMinute = localStartMinute + rule.slotDurationMinutes;
    if (
      localStartMinute < rule.startMinute ||
      localEndMinute > rule.endMinute ||
      (localStartMinute - rule.startMinute) % rule.slotDurationMinutes !== 0
    ) {
      throw invalidReference(
        "startsAt",
        "Slot must align with the availability rule's local time window and slot grid.",
      );
    }
    if (
      rule.effectiveFrom &&
      input.startsAt.getTime() < rule.effectiveFrom.getTime()
    ) {
      throw invalidReference(
        "startsAt",
        "Slot starts before the availability rule's effectiveFrom.",
      );
    }
    if (rule.effectiveTo && input.endsAt.getTime() > rule.effectiveTo.getTime()) {
      throw invalidReference(
        "endsAt",
        "Slot ends after the availability rule's effectiveTo.",
      );
    }
  }

  async createSlot(operatorId: string, rawInput: unknown): Promise<SlotDto> {
    const input: SlotCreateInput = parseWithZod(slotCreateSchema, rawInput);
    const context = await this.loadVerifiedOperator(operatorId);
    return this.withOperatorLock(operatorId, async () => {
      const ruleId = normalizeId(input.availabilityRuleId);
      const rule = await this.repository.findAvailabilityRuleById(ruleId);
      if (!rule || rule.operatorId !== operatorId) {
        throw invalidReference(
          "availabilityRuleId",
          "The availability rule was not found for this operator.",
        );
      }
      await this.assertClinicAssociated(context.profile.clinicIds, rule.clinicId);
      this.validateSlotAgainstRule(input, rule, this.now());
      const result = await this.repository.createSlot({
        operatorId,
        clinicId: rule.clinicId,
        departmentId: rule.departmentId,
        availabilityRuleId: rule.id,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        mode: rule.mode,
        feePoisha: input.feePoisha,
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action: "slot.created",
          entityType: "Slot",
          redactedSummary: buildAuditSummary("Slot created", {
            startsAt: input.startsAt.toISOString(),
            endsAt: input.endsAt.toISOString(),
            feePoisha: input.feePoisha,
          }),
        },
      });
      if (result.status === "overlap") {
        throw slotOverlap();
      }
      return toSlotDto(result.slot);
    });
  }

  private async updateSlotInternal(
    operatorId: string,
    rawSlotId: unknown,
    rawInput: unknown,
  ): Promise<SlotDto> {
    const slotId = normalizeId(parseWithZod(objectIdSchema, rawSlotId));
    const input: SlotUpdateInput = parseWithZod(slotUpdateSchema, rawInput);
    const context = await this.loadVerifiedOperator(operatorId);
    return this.withOperatorLock(operatorId, async () => {
      const existing = await this.repository.findSlotById(slotId);
      if (!existing || existing.operatorId !== operatorId) {
        throw resourceNotFound();
      }
      if (existing.status !== "available" && existing.status !== "cancelled") {
        throw slotNotModifiable();
      }
      const reopening =
        existing.status === "cancelled" && input.status === "available";
      const hasDetailChange =
        input.startsAt !== undefined ||
        input.endsAt !== undefined ||
        input.mode !== undefined ||
        input.clinicId !== undefined ||
        input.feePoisha !== undefined;
      // A cancelled slot must be reopened before changing details; this keeps
      // the reopen path's past/overlap checks authoritative.
      if (existing.status === "cancelled" && hasDetailChange && !reopening) {
        throw slotNotModifiable();
      }

      const nextStartsAt = input.startsAt ?? existing.startsAt;
      const nextEndsAt = input.endsAt ?? existing.endsAt;
      const intervalChanged =
        nextStartsAt.getTime() !== existing.startsAt.getTime() ||
        nextEndsAt.getTime() !== existing.endsAt.getTime();

      if (intervalChanged) {
        const rule = await this.repository.findAvailabilityRuleById(
          existing.availabilityRuleId,
        );
        if (!rule || rule.operatorId !== operatorId) {
          throw invalidReference(
            "startsAt",
            "The slot's availability rule was not found.",
          );
        }
        this.validateSlotAgainstRule(
          {
            availabilityRuleId: existing.availabilityRuleId,
            startsAt: nextStartsAt,
            endsAt: nextEndsAt,
            feePoisha: input.feePoisha ?? existing.feePoisha,
          },
          rule,
          this.now(),
        );
      }

      if (input.clinicId !== undefined) {
        await this.assertClinicAssociated(
          context.profile.clinicIds,
          normalizeId(input.clinicId),
        );
      }

      const action =
        input.status !== undefined && input.status !== existing.status
          ? "slot.status_changed"
          : intervalChanged
            ? "slot.rescheduled"
            : input.mode !== undefined
              ? "slot.mode_updated"
              : input.clinicId !== undefined
                ? "slot.clinic_changed"
                : input.feePoisha !== undefined
                  ? "slot.fee_updated"
                  : "slot.updated";
      const result = await this.repository.updateSlot({
        slotId,
        operatorId,
        ...(input.startsAt !== undefined ? { startsAt: input.startsAt } : {}),
        ...(input.endsAt !== undefined ? { endsAt: input.endsAt } : {}),
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.clinicId !== undefined
          ? { clinicId: normalizeId(input.clinicId) }
          : {}),
        ...(input.feePoisha !== undefined
          ? { feePoisha: input.feePoisha }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        now: this.now(),
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action,
          entityType: "Slot",
          entityId: slotId,
          redactedSummary: buildAuditSummary("Slot updated", {
            fields: Object.keys(input).sort().join(","),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.feePoisha !== undefined
              ? { feePoisha: input.feePoisha }
              : {}),
            ...(intervalChanged
              ? {
                  startsAt: nextStartsAt.toISOString(),
                  endsAt: nextEndsAt.toISOString(),
                }
              : {}),
          }),
        },
      });
      if (result.status === "not-found") {
        throw resourceNotFound();
      }
      if (result.status === "invalid-status") {
        throw slotNotModifiable();
      }
      if (result.status === "past") {
        throw slotInPast();
      }
      if (result.status === "overlap") {
        throw slotOverlap();
      }
      return toSlotDto(result.slot);
    });
  }

  async updateSlot(
    operatorId: string,
    rawSlotId: unknown,
    rawInput: unknown,
  ): Promise<SlotDto> {
    return this.updateSlotInternal(operatorId, rawSlotId, rawInput);
  }

  async updateSlotStatus(
    operatorId: string,
    rawSlotId: unknown,
    rawInput: unknown,
  ): Promise<SlotDto> {
    const input = parseWithZod(slotStatusUpdateSchema, rawInput);
    return this.updateSlotInternal(operatorId, rawSlotId, {
      status: input.status,
    });
  }

  /**
   * Removes an unbooked slot. Held, booked, completed, and no-show slots are
   * protected because they may be referenced by an appointment.
   */
  async deleteSlot(operatorId: string, rawSlotId: unknown): Promise<SlotDto> {
    const slotId = normalizeId(parseWithZod(objectIdSchema, rawSlotId));
    await this.loadVerifiedOperator(operatorId);
    return this.withOperatorLock(operatorId, async () => {
      const existing = await this.repository.findSlotById(slotId);
      if (!existing || existing.operatorId !== operatorId) {
        throw resourceNotFound();
      }
      if (existing.status !== "available" && existing.status !== "cancelled") {
        throw slotNotModifiable();
      }
      const result = await this.repository.deleteSlot({
        slotId,
        operatorId,
        now: this.now(),
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action: "slot.deleted",
          entityType: "Slot",
          entityId: slotId,
          redactedSummary: buildAuditSummary("Slot removed", {
            startsAt: existing.startsAt.toISOString(),
            endsAt: existing.endsAt.toISOString(),
            status: existing.status,
          }),
        },
      });
      if (result.status === "not-found") {
        throw resourceNotFound();
      }
      if (result.status === "invalid-status") {
        throw slotNotModifiable();
      }
      return toSlotDto(result.slot);
    });
  }

  async listOwnSlots(
    operatorId: string,
    rawQuery: unknown,
  ): Promise<PaginatedResult<SlotDto>> {
    const query: OperatorSlotListQuery = parseWithZod(
      operatorSlotListQuerySchema,
      rawQuery,
    );
    await this.loadVerifiedOperator(operatorId);
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listSlots({
      operatorId,
      ...(query.status ? { statuses: [query.status] } : {}),
      ...(query.availabilityRuleId
        ? { availabilityRuleId: normalizeId(query.availabilityRuleId) }
        : {}),
      ...(query.clinicId ? { clinicId: normalizeId(query.clinicId) } : {}),
      ...(query.mode ? { mode: query.mode } : {}),
      ...(query.from
        ? { startsAfter: new Date(query.from.getTime() - 1) }
        : {}),
      ...(query.to ? { startsBefore: query.to } : {}),
      skip,
      limit: query.limit,
      sortDirection: "asc",
    });
    return {
      items: result.items.map((slot) => toSlotDto(slot)),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async listPublicSlots(
    rawQuery: unknown,
  ): Promise<PaginatedResult<PublicSlotDto>> {
    const query: PublicSlotListQuery = parseWithZod(
      publicSlotListQuerySchema,
      rawQuery,
    );
    const skip = computeSkip(query.page, query.limit);
    let startsAfter: Date | undefined;
    let startsBefore: Date | undefined;
    if (query.date) {
      const day = dhakaDayRange(query.date);
      startsAfter = new Date(day.start.getTime() - 1);
      startsBefore = day.end;
    } else {
      if (query.from) {
        startsAfter = new Date(query.from.getTime() - 1);
      }
      if (query.to) {
        startsBefore = query.to;
      }
    }
    const result = await this.repository.listPublicVisibleSlots(
      {
        ...(query.operatorId
          ? { operatorId: normalizeId(query.operatorId) }
          : {}),
        ...(query.clinicId ? { clinicId: normalizeId(query.clinicId) } : {}),
        ...(query.departmentId
          ? { departmentId: normalizeId(query.departmentId) }
          : {}),
        ...(query.mode ? { mode: query.mode } : {}),
        ...(startsAfter ? { startsAfter } : {}),
        ...(startsBefore ? { startsBefore } : {}),
        skip,
        limit: query.limit,
        sortDirection: "asc",
      },
      this.now(),
    );
    return {
      items: result.items.map((slot) => toPublicSlotDto(slot)),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async getPublicSlot(rawSlotId: unknown): Promise<PublicSlotDto> {
    const slotId = normalizeId(parseWithZod(objectIdSchema, rawSlotId));
    const slot = await this.repository.findPublicVisibleSlotById(
      slotId,
      this.now(),
    );
    if (!slot) {
      throw resourceNotFound();
    }
    return toPublicSlotDto(slot);
  }
}

export function requireOperatorAuth(auth: { userId: string; role: string }): string {
  if (auth.role !== "operator") {
    throw new AppError(
      403,
      "AUTH_FORBIDDEN",
      "You do not have permission to access this resource.",
    );
  }
  return auth.userId;
}
