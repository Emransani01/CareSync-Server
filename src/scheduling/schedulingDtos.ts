import {
  CURRENCY_CODE,
  formatBdt,
  formatPoishaAsTaka,
} from "../models/shared/money.js";
import type { ConsultationMode, SlotStatus } from "../models/shared/enums.js";
import {
  DEFAULT_SCHEDULING_TIMEZONE,
  dhakaDateKey,
  formatZonedDateTime,
} from "./time.js";
import type {
  AvailabilityRuleRecord,
  SlotRecord,
} from "./schedulingRepository.js";

export interface PaginationDto {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export function buildPagination(
  page: number,
  limit: number,
  totalItems: number,
): PaginationDto {
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

export interface MoneyPresentationDto {
  poisha: number;
  currency: typeof CURRENCY_CODE;
  amount: string;
  display: string;
}

export function toMoneyDto(poisha: number): MoneyPresentationDto {
  return {
    poisha,
    currency: CURRENCY_CODE,
    amount: formatPoishaAsTaka(poisha),
    display: formatBdt(poisha),
  };
}

export interface AvailabilityRuleDto {
  id: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  startTime: string;
  endTime: string;
  timezone: string;
  slotDurationMinutes: number;
  mode: ConsultationMode;
  effectiveFrom?: string;
  effectiveTo?: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

function formatMinuteOfDay(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export function toAvailabilityRuleDto(
  record: AvailabilityRuleRecord,
): AvailabilityRuleDto {
  return {
    id: record.id,
    operatorId: record.operatorId,
    clinicId: record.clinicId,
    departmentId: record.departmentId,
    dayOfWeek: record.dayOfWeek,
    startMinute: record.startMinute,
    endMinute: record.endMinute,
    startTime: formatMinuteOfDay(record.startMinute),
    endTime: formatMinuteOfDay(record.endMinute),
    timezone: record.timezone,
    slotDurationMinutes: record.slotDurationMinutes,
    mode: record.mode,
    ...(record.effectiveFrom
      ? { effectiveFrom: record.effectiveFrom.toISOString() }
      : {}),
    ...(record.effectiveTo
      ? { effectiveTo: record.effectiveTo.toISOString() }
      : {}),
    active: record.active,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export interface SlotDto {
  id: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  availabilityRuleId: string;
  mode: ConsultationMode;
  status: SlotStatus;
  /** UTC instant persisted in MongoDB. */
  startsAt: string;
  /** UTC instant persisted in MongoDB. */
  endsAt: string;
  /** Local presentation in the scheduling timezone (Asia/Dhaka). */
  startsAtDhaka: string;
  endsAtDhaka: string;
  dateDhaka: string;
  timezone: string;
  feePoisha: number;
  fee: MoneyPresentationDto;
  heldUntil?: string;
  createdAt: string;
  updatedAt: string;
}

export function toSlotDto(
  record: SlotRecord,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): SlotDto {
  return {
    id: record.id,
    operatorId: record.operatorId,
    clinicId: record.clinicId,
    departmentId: record.departmentId,
    availabilityRuleId: record.availabilityRuleId,
    mode: record.mode,
    status: record.status,
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(),
    startsAtDhaka: formatZonedDateTime(record.startsAt, timeZone),
    endsAtDhaka: formatZonedDateTime(record.endsAt, timeZone),
    dateDhaka: dhakaDateKey(record.startsAt),
    timezone: timeZone,
    feePoisha: record.feePoisha,
    fee: toMoneyDto(record.feePoisha),
    ...(record.heldUntil
      ? { heldUntil: record.heldUntil.toISOString() }
      : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/**
 * Public slot DTO excludes internal rule/audit metadata and never exposes
 * patient or booking information. It still exposes the persisted fee so the
 * Slot remains the source of truth for consultation pricing.
 */
export interface PublicSlotDto {
  id: string;
  operatorId: string;
  clinicId: string;
  departmentId: string;
  mode: ConsultationMode;
  status: "available";
  startsAt: string;
  endsAt: string;
  startsAtDhaka: string;
  endsAtDhaka: string;
  dateDhaka: string;
  timezone: string;
  feePoisha: number;
  fee: MoneyPresentationDto;
}

export function toPublicSlotDto(
  record: SlotRecord,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): PublicSlotDto {
  return {
    id: record.id,
    operatorId: record.operatorId,
    clinicId: record.clinicId,
    departmentId: record.departmentId,
    mode: record.mode,
    status: "available",
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(),
    startsAtDhaka: formatZonedDateTime(record.startsAt, timeZone),
    endsAtDhaka: formatZonedDateTime(record.endsAt, timeZone),
    dateDhaka: dhakaDateKey(record.startsAt),
    timezone: timeZone,
    feePoisha: record.feePoisha,
    fee: toMoneyDto(record.feePoisha),
  };
}
