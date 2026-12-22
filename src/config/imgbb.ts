import dotenv from "dotenv";
import { z } from "zod";

import { AppError } from "../utils/appError.js";

dotenv.config({ quiet: true });

export const DEFAULT_IMGBB_UPLOAD_URL = "https://api.imgbb.com/1/upload";

const envSchema = z.object({
  IMGBB_API_KEY: z.string().trim().min(1, "IMGBB_API_KEY is required"),
  IMGBB_UPLOAD_URL: z.string().trim().optional(),
});

export type ImgbbConfig = Readonly<{
  /** Server-only secret. Never include this value in responses or logs. */
  apiKey: string;
  uploadUrl: string;
}>;

function validateUploadUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new AppError(
      500,
      "IMGBB_INVALID_CONFIGURATION",
      "Invalid ImgBB environment configuration: IMGBB_UPLOAD_URL must be a valid http(s) URL.",
    );
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    throw new AppError(
      500,
      "IMGBB_INVALID_CONFIGURATION",
      "Invalid ImgBB environment configuration: IMGBB_UPLOAD_URL must be an http(s) URL without credentials.",
    );
  }
  return value;
}

/**
 * Loads ImgBB image-upload configuration. The API key is a server-only secret:
 * validation messages never include it, and it must never be returned to a
 * client. Callers load this lazily so the server can run without uploads
 * configured and fails closed only when an upload is attempted.
 */
export function loadImgbbConfig(
  rawEnv: NodeJS.ProcessEnv = process.env,
): ImgbbConfig {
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
      "IMGBB_INVALID_CONFIGURATION",
      `Invalid ImgBB environment configuration: ${issues.join("; ")}`,
    );
  }

  return Object.freeze({
    apiKey: parsed.data.IMGBB_API_KEY,
    uploadUrl: validateUploadUrl(
      parsed.data.IMGBB_UPLOAD_URL || DEFAULT_IMGBB_UPLOAD_URL,
    ),
  });
}
