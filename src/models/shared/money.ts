/**
 * CareSync monetary convention: integer poisha, currency BDT.
 *
 * Never use floating-point arithmetic for monetary values and never silently
 * round or coerce an invalid amount. Conversion/formatting belongs in the
 * presentation layer.
 */
export const CURRENCY_CODE = "BDT" as const;
export type CurrencyCode = typeof CURRENCY_CODE;

export const POISHA_PER_TAKA = 100;

/**
 * Returns true only for a safe, non-negative integer number of poisha.
 * Rejects NaN, Infinity, fractions, negative values, numeric strings, and -0.
 */
export function isValidPoisha(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    !Object.is(value, -0)
  );
}

export function assertValidPoisha(
  value: unknown,
  fieldName = "amount",
): asserts value is number {
  if (!isValidPoisha(value)) {
    throw new RangeError(
      `${fieldName} must be a non-negative safe integer number of poisha.`,
    );
  }
}

/**
 * Reusable Mongoose field validator for poisha amounts.
 * Example: `feePoisha: { type: Number, required: true, validate: poishaValidator }`
 */
export const poishaValidator = {
  validator: isValidPoisha,
  message: "Must be a non-negative safe integer number of poisha (BDT).",
} as const;

/**
 * Formats non-negative integer poisha as a BDT decimal string with exactly two
 * fraction digits (for example 150000 -> "1500.00"). No floating-point
 * arithmetic is used.
 */
export function formatPoishaAsTaka(poisha: number): string {
  assertValidPoisha(poisha, "poisha");
  const taka = Math.floor(poisha / POISHA_PER_TAKA);
  const fraction = poisha % POISHA_PER_TAKA;
  const grouped = String(taka).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${grouped}.${String(fraction).padStart(2, "0")}`;
}

/**
 * Presentation helper for BDT amounts, e.g. 150000 -> "BDT 1,500.00".
 */
export function formatBdt(poisha: number): string {
  return `${CURRENCY_CODE} ${formatPoishaAsTaka(poisha)}`;
}

/**
 * Strictly parses a non-negative BDT taka amount with at most two decimal
 * digits into integer poisha without floating-point arithmetic.
 */
export function parseTakaToPoisha(value: string): number {
  const trimmed = value.trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    throw new RangeError("Amount must be a non-negative BDT decimal with at most two decimal places.");
  }
  const takaPart = Number(match[1]);
  const fraction = (match[2] ?? "").padEnd(2, "0");
  const poisha = takaPart * POISHA_PER_TAKA + Number(fraction || "0");
  assertValidPoisha(poisha, "amount");
  return poisha;
}
