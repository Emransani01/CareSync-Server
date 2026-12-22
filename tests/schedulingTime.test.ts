import { describe, expect, it } from "vitest";

import {
  formatBdt,
  formatPoishaAsTaka,
  parseTakaToPoisha,
} from "../src/models/shared/money.js";
import {
  addDaysToDateKey,
  dhakaDateKey,
  dhakaDayRange,
  dhakaMonthKey,
  dhakaMonthRange,
  formatZonedDateTime,
  getTimeZoneOffsetMinutes,
  getZonedMinuteOfDay,
  getZonedWeekday,
  intervalsOverlap,
  isValidDateKey,
  isValidTimeZone,
  localMinuteOfDayToUtc,
  zonedDateTimeToUtc,
} from "../src/scheduling/time.js";

describe("scheduling time helpers", () => {
  it("validates IANA timezones", () => {
    expect(isValidTimeZone("Asia/Dhaka")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
  });

  it("converts a Dhaka wall-clock time to UTC", () => {
    const instant = zonedDateTimeToUtc(
      { year: 2026, month: 1, day: 5, hour: 9, minute: 0 },
      "Asia/Dhaka",
    );
    expect(instant.toISOString()).toBe("2026-01-05T03:00:00.000Z");
    expect(getTimeZoneOffsetMinutes(instant, "Asia/Dhaka")).toBe(360);
  });

  it("formats UTC instants as Dhaka local time with an explicit offset", () => {
    const instant = new Date("2026-01-05T03:00:00.000Z");
    expect(formatZonedDateTime(instant)).toBe("2026-01-05T09:00:00+06:00");
    expect(dhakaDateKey(instant)).toBe("2026-01-05");
    expect(getZonedWeekday(instant)).toBe(1);
    expect(getZonedMinuteOfDay(instant)).toBe(9 * 60);
  });

  it("computes half-open Dhaka day ranges in UTC", () => {
    const day = dhakaDayRange("2026-01-05");
    expect(day.start.toISOString()).toBe("2026-01-04T18:00:00.000Z");
    expect(day.end.toISOString()).toBe("2026-01-05T18:00:00.000Z");
    expect(
      localMinuteOfDayToUtc("2026-01-05", 540).toISOString(),
    ).toBe("2026-01-05T03:00:00.000Z");
  });

  it("computes half-open month boundaries in Asia/Dhaka", () => {
    const month = dhakaMonthRange("2026-01");
    expect(month.start.toISOString()).toBe("2025-12-31T18:00:00.000Z");
    expect(month.end.toISOString()).toBe("2026-01-31T18:00:00.000Z");
    expect(dhakaMonthRange("2026-12").end.toISOString()).toBe(
      "2026-12-31T18:00:00.000Z",
    );
  });

  it("classifies instants at the Dhaka month boundary", () => {
    const lastInstantOfJanuary = new Date("2026-01-31T17:59:59.999Z");
    const firstInstantOfFebruary = new Date("2026-01-31T18:00:00.000Z");
    expect(dhakaMonthKey(lastInstantOfJanuary)).toBe("2026-01");
    expect(dhakaDateKey(lastInstantOfJanuary)).toBe("2026-01-31");
    expect(dhakaMonthKey(firstInstantOfFebruary)).toBe("2026-02");
    expect(dhakaDateKey(firstInstantOfFebruary)).toBe("2026-02-01");
  });

  it("validates and shifts date keys", () => {
    expect(isValidDateKey("2026-02-28")).toBe(true);
    expect(isValidDateKey("2026-02-29")).toBe(false);
    expect(isValidDateKey("2026-13-01")).toBe(false);
    expect(isValidDateKey("2026-1-1")).toBe(false);
    expect(addDaysToDateKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToDateKey("2026-03-01", -1)).toBe("2026-02-28");
    expect(() => dhakaDayRange("not-a-date")).toThrow(RangeError);
    expect(() => dhakaMonthRange("2026-13")).toThrow(RangeError);
    expect(() => localMinuteOfDayToUtc("2026-01-05", 1440)).toThrow(RangeError);
  });

  it("implements half-open interval overlap semantics", () => {
    const aStart = new Date("2026-01-05T03:00:00.000Z");
    const aEnd = new Date("2026-01-05T03:30:00.000Z");
    // Touching at the boundary is not an overlap.
    expect(
      intervalsOverlap(
        aStart,
        aEnd,
        new Date("2026-01-05T03:30:00.000Z"),
        new Date("2026-01-05T04:00:00.000Z"),
      ),
    ).toBe(false);
    expect(
      intervalsOverlap(
        new Date("2026-01-05T02:30:00.000Z"),
        new Date("2026-01-05T03:00:00.000Z"),
        aStart,
        aEnd,
      ),
    ).toBe(false);
    expect(
      intervalsOverlap(
        aStart,
        aEnd,
        new Date("2026-01-05T03:15:00.000Z"),
        new Date("2026-01-05T03:45:00.000Z"),
      ),
    ).toBe(true);
    expect(intervalsOverlap(aStart, aEnd, aStart, aEnd)).toBe(true);
  });
});

describe("poisha presentation helpers", () => {
  it("formats non-negative integer poisha without floating point", () => {
    expect(formatPoishaAsTaka(0)).toBe("0.00");
    expect(formatPoishaAsTaka(5)).toBe("0.05");
    expect(formatPoishaAsTaka(150000)).toBe("1,500.00");
    expect(formatPoishaAsTaka(123456789)).toBe("1,234,567.89");
    expect(formatBdt(150050)).toBe("BDT 1,500.50");
  });

  it("parses taka strings strictly into integer poisha", () => {
    expect(parseTakaToPoisha("0")).toBe(0);
    expect(parseTakaToPoisha("1500.5")).toBe(150050);
    expect(() => parseTakaToPoisha("1,500.00")).toThrow(RangeError);
    expect(() => parseTakaToPoisha("10.999")).toThrow(RangeError);
    expect(() => parseTakaToPoisha("-1")).toThrow(RangeError);
    expect(() => parseTakaToPoisha("abc")).toThrow(RangeError);
  });

  it("rejects invalid poisha in formatting helpers", () => {
    expect(() => formatPoishaAsTaka(1.5)).toThrow(RangeError);
    expect(() => formatPoishaAsTaka(-1)).toThrow(RangeError);
    expect(() => formatBdt(Number.NaN)).toThrow(RangeError);
  });
});
