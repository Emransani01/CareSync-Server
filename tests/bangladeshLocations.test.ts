import { describe, expect, it } from "vitest";

import {
  BANGLADESH_DISTRICTS,
  BANGLADESH_DIVISIONS,
  districtBelongsToDivision,
  DIVISION_SLUGS,
  findDistrictBySlug,
  findDivisionBySlug,
  isDistrictSlug,
  isDivisionSlug,
  listDistrictsByDivision,
} from "../src/locations/bangladeshLocations.js";

describe("Bangladesh location reference data", () => {
  it("contains the 8 administrative divisions with unique ISO codes and slugs", () => {
    expect(BANGLADESH_DIVISIONS).toHaveLength(8);
    expect(new Set(BANGLADESH_DIVISIONS.map((item) => item.code)).size).toBe(8);
    expect(new Set(BANGLADESH_DIVISIONS.map((item) => item.slug)).size).toBe(8);
    expect(DIVISION_SLUGS).toHaveLength(8);
    for (const division of BANGLADESH_DIVISIONS) {
      expect(division.code).toMatch(/^BD-[A-H]$/);
      expect(division.slug).toBe(division.slug.toLowerCase());
      expect(findDivisionBySlug(division.slug)).toBe(division);
    }
  });

  it("contains all 64 districts with unique ISO codes and slugs", () => {
    expect(BANGLADESH_DISTRICTS).toHaveLength(64);
    expect(new Set(BANGLADESH_DISTRICTS.map((item) => item.code)).size).toBe(
      64,
    );
    expect(new Set(BANGLADESH_DISTRICTS.map((item) => item.slug)).size).toBe(
      64,
    );
    expect(new Set(BANGLADESH_DISTRICTS.map((item) => item.name)).size).toBe(
      64,
    );
    for (const district of BANGLADESH_DISTRICTS) {
      expect(district.code).toMatch(/^BD-\d{2}$/);
      expect(findDistrictBySlug(district.slug)).toBe(district);
    }
  });

  it("maps every district to exactly one existing division", () => {
    for (const district of BANGLADESH_DISTRICTS) {
      expect(isDivisionSlug(district.divisionSlug)).toBe(true);
      expect(
        districtBelongsToDivision(district.slug, district.divisionSlug),
      ).toBe(true);
    }
  });

  it("keeps the known district count per division", () => {
    const expected: Record<string, number> = {
      barishal: 6,
      chattogram: 11,
      dhaka: 13,
      khulna: 10,
      rajshahi: 8,
      rangpur: 8,
      sylhet: 4,
      mymensingh: 4,
    };
    let total = 0;
    for (const [division, count] of Object.entries(expected)) {
      expect(listDistrictsByDivision(division)).toHaveLength(count);
      total += count;
    }
    expect(total).toBe(64);
  });

  it("rejects unknown, wrong-case, or mismatched values", () => {
    expect(isDivisionSlug("dhaka")).toBe(true);
    expect(isDivisionSlug("Dhaka")).toBe(false);
    expect(isDivisionSlug("atlantis")).toBe(false);
    expect(isDistrictSlug("dhaka")).toBe(true);
    expect(isDistrictSlug("not-a-district")).toBe(false);
    expect(districtBelongsToDivision("khulna", "dhaka")).toBe(false);
    expect(districtBelongsToDivision("unknown", "dhaka")).toBe(false);
  });
});
