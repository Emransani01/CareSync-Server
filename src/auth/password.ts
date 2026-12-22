import {
  argon2id,
  hash as argon2Hash,
  verify as argon2Verify,
} from "argon2";

import { AppError } from "../utils/appError.js";

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 256;

// OWASP-aligned Argon2id parameters: 19 MiB memory, 2 iterations, 1 lane.
const ARGON2_MEMORY_COST_KIB = 19_456;
const ARGON2_TIME_COST = 2;
const ARGON2_PARALLELISM = 1;
const ARGON2_HASH_LENGTH = 32;

export const PASSWORD_POLICY_DESCRIPTION =
  "Password must be 8-256 characters and include at least one lowercase letter, one uppercase letter, and one symbol.";

/**
 * Returns policy violations without echoing the attempted password.
 * Digit presence is optional per the approved password policy.
 */
export function getPasswordPolicyIssues(password: string): string[] {
  const issues: string[] = [];

  if (password.length < PASSWORD_MIN_LENGTH) {
    issues.push(
      `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`,
    );
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    issues.push(
      `Password must be at most ${PASSWORD_MAX_LENGTH} characters long.`,
    );
  }
  if (!/[a-z]/.test(password)) {
    issues.push("Password must include at least one lowercase letter.");
  }
  if (!/[A-Z]/.test(password)) {
    issues.push("Password must include at least one uppercase letter.");
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    issues.push("Password must include at least one symbol.");
  }

  return issues;
}

export function isValidPassword(password: string): boolean {
  return getPasswordPolicyIssues(password).length === 0;
}

/**
 * Hashes a validated plaintext password with Argon2id. Plaintext passwords
 * are never persisted or logged.
 */
export async function hashPassword(password: string): Promise<string> {
  if (!isValidPassword(password)) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Password does not satisfy the password policy.",
    );
  }

  return argon2Hash(password, {
    type: argon2id,
    memoryCost: ARGON2_MEMORY_COST_KIB,
    timeCost: ARGON2_TIME_COST,
    parallelism: ARGON2_PARALLELISM,
    hashLength: ARGON2_HASH_LENGTH,
  });
}

/**
 * Verifies a password against a stored Argon2id hash. Missing or malformed
 * hashes safely return false without throwing details to callers.
 */
export async function verifyPassword(
  passwordHash: string | undefined,
  password: string,
): Promise<boolean> {
  if (!passwordHash) {
    return false;
  }

  try {
    return await argon2Verify(passwordHash, password);
  } catch {
    return false;
  }
}
