import { describe, expect, it } from "vitest";

import {
  getPasswordPolicyIssues,
  hashPassword,
  isValidPassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  verifyPassword,
} from "../src/auth/password.js";
import { AppError } from "../src/utils/appError.js";

const VALID_PASSWORD = "Synthetic-Password1!";

describe("Argon2id password security", () => {
  it("hashes passwords with Argon2id and never returns the plaintext", async () => {
    const hash = await hashPassword(VALID_PASSWORD);

    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(hash).toContain("m=19456,t=2,p=1");
    expect(hash).not.toContain(VALID_PASSWORD);
    expect(hash.length).toBeGreaterThan(40);
    expect(await verifyPassword(hash, VALID_PASSWORD)).toBe(true);
  });

  it("uses a unique salt so identical passwords produce different hashes", async () => {
    const first = await hashPassword(VALID_PASSWORD);
    const second = await hashPassword(VALID_PASSWORD);

    expect(first).not.toBe(second);
    expect(await verifyPassword(first, VALID_PASSWORD)).toBe(true);
    expect(await verifyPassword(second, VALID_PASSWORD)).toBe(true);
  });

  it("rejects an incorrect password during verification", async () => {
    const hash = await hashPassword(VALID_PASSWORD);

    expect(await verifyPassword(hash, "Synthetic-Password2!")).toBe(false);
    expect(await verifyPassword(hash, "")).toBe(false);
  });

  it("safely returns false for missing, malformed, or non-Argon2 hashes", async () => {
    expect(await verifyPassword(undefined, VALID_PASSWORD)).toBe(false);
    expect(await verifyPassword("not-a-valid-hash", VALID_PASSWORD)).toBe(
      false,
    );
    expect(await verifyPassword("plaintext-password", VALID_PASSWORD)).toBe(
      false,
    );
  });

  it("enforces the approved password policy and treats digits as optional", () => {
    expect(isValidPassword(VALID_PASSWORD)).toBe(true);
    expect(isValidPassword("Synthetic-Password!")).toBe(true);

    expect(isValidPassword("Short1!")).toBe(false);
    expect(isValidPassword("all-lowercase1!")).toBe(false);
    expect(isValidPassword("ALL-UPPERCASE1!")).toBe(false);
    expect(isValidPassword("NoSymbols123")).toBe(false);
    expect(isValidPassword("A".repeat(PASSWORD_MAX_LENGTH + 1) + "a!")).toBe(
      false,
    );

    expect(PASSWORD_MIN_LENGTH).toBe(8);
    expect(getPasswordPolicyIssues("NoSymbols123")).toContain(
      "Password must include at least one symbol.",
    );
    expect(getPasswordPolicyIssues("Synthetic-Password!")).toEqual([]);
  });

  it("refuses to hash a password that violates policy with a safe error", async () => {
    await expect(hashPassword("weak")).rejects.toMatchObject({
      name: "AppError",
      statusCode: 400,
      code: "VALIDATION_ERROR",
    } satisfies Partial<AppError>);
  });
});
