import { describe, expect, it } from "vitest";

import {
  assertValidPoisha,
  CURRENCY_CODE,
  isValidPoisha,
  POISHA_PER_TAKA,
  poishaValidator,
} from "../src/models/shared/money.js";

describe("poisha money convention", () => {
  it("exposes BDT and 100 poisha per taka", () => {
    expect(CURRENCY_CODE).toBe("BDT");
    expect(POISHA_PER_TAKA).toBe(100);
  });

  it.each([0, 1, 100, 12_500, Number.MAX_SAFE_INTEGER])(
    "accepts safe non-negative integer %s",
    (value) => {
      expect(isValidPoisha(value)).toBe(true);
      expect(poishaValidator.validator(value)).toBe(true);
    },
  );

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1,
    -100,
    -0,
    1.5,
    0.01,
    Number.MAX_SAFE_INTEGER + 1,
    "100",
    null,
    undefined,
  ])("rejects invalid money value %s", (value) => {
    expect(isValidPoisha(value)).toBe(false);
    expect(poishaValidator.validator(value)).toBe(false);
    expect(() => assertValidPoisha(value)).toThrow(RangeError);
  });

  it("does not silently round or coerce values", () => {
    expect(() => assertValidPoisha(10.5, "feePoisha")).toThrow(
      "feePoisha must be a non-negative safe integer number of poisha.",
    );
    expect(() => assertValidPoisha("100", "feePoisha")).toThrow(RangeError);
  });
});
