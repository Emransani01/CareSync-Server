import type { ZodError, ZodType } from "zod";

import { AppError } from "./appError.js";

export type ValidationIssue = {
  path: string;
  code: string;
  message: string;
};

export function formatZodIssues(error: ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join(".") || "(root)",
    code: issue.code,
    message: issue.message,
  }));
}

/**
 * Reusable Zod request-validation convention. Environment validation remains
 * separate in `src/config/env.ts`; this helper is for requests only.
 *
 * Validation failures never echo the submitted input values.
 */
export function parseWithZod<T>(schema: ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    return parsed.data;
  }

  throw new AppError(
    400,
    "VALIDATION_ERROR",
    "Request validation failed.",
    formatZodIssues(parsed.error),
  );
}
