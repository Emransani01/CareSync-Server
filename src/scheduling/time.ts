/**
 * Timezone helpers for CareSync scheduling and analytics.
 *
 * Timestamps are always stored as UTC `Date` values. Local calendar rules
 * (availability windows, Dhaka day/month boundaries, display strings) are
 * derived with the built-in `Intl` timezone database so no additional runtime
 * dependency is required.
 */
export const DEFAULT_SCHEDULING_TIMEZONE = "Asia/Dhaka" as const;
export const DAY_MINUTES = 24 * 60;
export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;

export interface ZonedDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday through 6 = Saturday for the local calendar date. */
  weekday: number;
}

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_KEY_PATTERN = /^(\d{4})-(\d{2})$/;

export function isValidTimeZone(timeZone: string): boolean {
  if (typeof timeZone !== "string" || timeZone.trim().length === 0) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function weekdayFromCivilDate(
  year: number,
  month: number,
  day: number,
): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function getZonedParts(
  date: Date,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): ZonedDateTimeParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") {
      parts[part.type] = part.value;
    }
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const second = Number(parts.second);
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday: weekdayFromCivilDate(year, month, day),
  };
}

/**
 * Offset of the local wall clock from UTC at the given instant, in minutes
 * (for example +360 for Asia/Dhaka).
 */
export function getTimeZoneOffsetMinutes(
  date: Date,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): number {
  const parts = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return Math.round((asUtc - date.getTime()) / MINUTE_MS);
}

/**
 * Converts a local wall-clock date/time in a timezone into its UTC instant.
 */
export function zonedDateTimeToUtc(
  input: {
    year: number;
    month: number;
    day: number;
    hour?: number;
    minute?: number;
    second?: number;
  },
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): Date {
  const utcGuess = Date.UTC(
    input.year,
    input.month - 1,
    input.day,
    input.hour ?? 0,
    input.minute ?? 0,
    input.second ?? 0,
  );
  let resultMs = utcGuess - getTimeZoneOffsetMinutes(new Date(utcGuess), timeZone) * MINUTE_MS;
  // Second pass improves accuracy around DST boundaries.
  resultMs = utcGuess - getTimeZoneOffsetMinutes(new Date(resultMs), timeZone) * MINUTE_MS;
  return new Date(resultMs);
}

export function isValidDateKey(value: string): boolean {
  const match = DATE_KEY_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function parseDateKey(value: string): { year: number; month: number; day: number } {
  const match = DATE_KEY_PATTERN.exec(value);
  if (!match) {
    throw new RangeError("Date key must use YYYY-MM-DD format.");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidDateKey(value)) {
    throw new RangeError("Date key is not a valid calendar date.");
  }
  return { year, month, day };
}

export function formatDateKey(
  date: Date,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): string {
  const parts = getZonedParts(date, timeZone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function formatMonthKey(
  date: Date,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): string {
  const parts = getZonedParts(date, timeZone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}`;
}

function formatOffset(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);
  const hours = Math.floor(absolute / 60);
  const minutes = absolute % 60;
  return `${sign}${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/**
 * Presentation helper: ISO-8601 local date-time with the explicit numeric
 * offset for the timezone (for example `2026-01-01T09:00:00+06:00`). The
 * underlying persisted value remains UTC.
 */
export function formatZonedDateTime(
  date: Date,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): string {
  const parts = getZonedParts(date, timeZone);
  const offset = getTimeZoneOffsetMinutes(date, timeZone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}T${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}:${String(parts.second).padStart(2, "0")}${formatOffset(offset)}`;
}

export function localMinuteOfDayToUtc(
  dateKey: string,
  minuteOfDay: number,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): Date {
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay >= DAY_MINUTES) {
    throw new RangeError("minuteOfDay must be an integer within [0, 1440).");
  }
  const { year, month, day } = parseDateKey(dateKey);
  return zonedDateTimeToUtc(
    {
      year,
      month,
      day,
      hour: Math.floor(minuteOfDay / 60),
      minute: minuteOfDay % 60,
    },
    timeZone,
  );
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  const { year, month, day } = parseDateKey(dateKey);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return `${String(shifted.getUTCFullYear()).padStart(4, "0")}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Half-open UTC interval `[start, end)` covering the local calendar day.
 */
export function zonedDayRange(
  dateKey: string,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): { start: Date; end: Date } {
  const start = localMinuteOfDayToUtc(dateKey, 0, timeZone);
  const nextKey = addDaysToDateKey(dateKey, 1);
  const end = localMinuteOfDayToUtc(nextKey, 0, timeZone);
  return { start, end };
}

/**
 * Half-open UTC interval `[start, end)` covering a local calendar month
 * (`YYYY-MM`).
 */
export function zonedMonthRange(
  monthKey: string,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): { start: Date; end: Date } {
  const match = MONTH_KEY_PATTERN.exec(monthKey);
  if (!match) {
    throw new RangeError("Month key must use YYYY-MM format.");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new RangeError("Month key is not a valid calendar month.");
  }
  const start = zonedDateTimeToUtc({ year, month, day: 1 }, timeZone);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const end = zonedDateTimeToUtc({ year: nextYear, month: nextMonth, day: 1 }, timeZone);
  return { start, end };
}

export function getZonedWeekday(
  date: Date,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): number {
  return getZonedParts(date, timeZone).weekday;
}

export function getZonedMinuteOfDay(
  date: Date,
  timeZone: string = DEFAULT_SCHEDULING_TIMEZONE,
): number {
  const parts = getZonedParts(date, timeZone);
  return parts.hour * 60 + parts.minute;
}

export function formatDhakaDateTime(date: Date): string {
  return formatZonedDateTime(date, DEFAULT_SCHEDULING_TIMEZONE);
}

export function dhakaDateKey(date: Date): string {
  return formatDateKey(date, DEFAULT_SCHEDULING_TIMEZONE);
}

export function dhakaMonthKey(date: Date): string {
  return formatMonthKey(date, DEFAULT_SCHEDULING_TIMEZONE);
}

export function dhakaDayRange(dateKey: string): { start: Date; end: Date } {
  return zonedDayRange(dateKey, DEFAULT_SCHEDULING_TIMEZONE);
}

export function dhakaMonthRange(monthKey: string): { start: Date; end: Date } {
  return zonedMonthRange(monthKey, DEFAULT_SCHEDULING_TIMEZONE);
}

/**
 * Half-open interval overlap rule: `[aStart, aEnd)` overlaps `[bStart, bEnd)`
 * iff `aStart < bEnd && bStart < aEnd`. Touching boundaries do not overlap.
 */
export function intervalsOverlap(
  aStart: Date,
  aEnd: Date,
  bStart: Date,
  bEnd: Date,
): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}
