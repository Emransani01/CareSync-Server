import dotenv from "dotenv";
import { z } from "zod";

import { AppError } from "../utils/appError.js";

dotenv.config({ quiet: true });

export const DEFAULT_AI_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 30_000;
export const AI_REQUEST_TIMEOUT_MIN_MS = 1_000;
export const AI_REQUEST_TIMEOUT_MAX_MS = 120_000;

const envSchema = z.object({
  AI_API_KEY: z.string().trim().min(1, "AI_API_KEY is required"),
  AI_MODEL: z
    .string()
    .trim()
    .min(1, "AI_MODEL is required")
    .max(128, "AI_MODEL must be at most 128 characters"),
  AI_BASE_URL: z.string().trim().optional(),
  AI_REQUEST_TIMEOUT_MS: z.string().trim().optional(),
});

export type AIConfig = Readonly<{
  /** Server-only secret. Never include this value in responses or logs. */
  apiKey: string;
  model: string;
  baseUrl: string;
  timeoutMs: number;
}>;

function validateBaseUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new AppError(
      500,
      "AI_INVALID_CONFIGURATION",
      "Invalid AI environment configuration: AI_BASE_URL must be a valid http(s) URL.",
    );
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new AppError(
      500,
      "AI_INVALID_CONFIGURATION",
      "Invalid AI environment configuration: AI_BASE_URL must be an http(s) URL without credentials, query, or fragment.",
    );
  }
  return value.replace(/\/+$/, "");
}

function parseTimeout(value: string | undefined): number {
  if (value === undefined || value.length === 0) {
    return DEFAULT_AI_REQUEST_TIMEOUT_MS;
  }
  if (!/^\d+$/.test(value)) {
    throw new AppError(
      500,
      "AI_INVALID_CONFIGURATION",
      "Invalid AI environment configuration: AI_REQUEST_TIMEOUT_MS must be an integer number of milliseconds.",
    );
  }
  const timeoutMs = Number(value);
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < AI_REQUEST_TIMEOUT_MIN_MS ||
    timeoutMs > AI_REQUEST_TIMEOUT_MAX_MS
  ) {
    throw new AppError(
      500,
      "AI_INVALID_CONFIGURATION",
      `Invalid AI environment configuration: AI_REQUEST_TIMEOUT_MS must be between ${AI_REQUEST_TIMEOUT_MIN_MS} and ${AI_REQUEST_TIMEOUT_MAX_MS}.`,
    );
  }
  return timeoutMs;
}

/**
 * Loads AI provider configuration. The API key is a server-only secret:
 * validation messages never include it, and it must never be returned to a
 * client. Callers load this lazily so the server can run without AI configured
 * and fails closed only when the assistant is used.
 */
export function loadAIConfig(rawEnv: NodeJS.ProcessEnv = process.env): AIConfig {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = [
      ...new Set(
        parsed.error.issues.map((issue) => {
          const key = issue.path.join(".") || "environment";
          return `${key}: ${issue.message}`;
        }),
      ),
    ];
    throw new AppError(
      500,
      "AI_INVALID_CONFIGURATION",
      `Invalid AI environment configuration: ${issues.join("; ")}`,
    );
  }

  return Object.freeze({
    apiKey: parsed.data.AI_API_KEY,
    model: parsed.data.AI_MODEL,
    baseUrl: validateBaseUrl(
      parsed.data.AI_BASE_URL || DEFAULT_AI_BASE_URL,
    ),
    timeoutMs: parseTimeout(parsed.data.AI_REQUEST_TIMEOUT_MS),
  });
}
