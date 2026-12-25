import dotenv from "dotenv";
import { z } from "zod";

import { AppError } from "../utils/appError.js";

dotenv.config({ quiet: true });

const NODE_ENVS = ["development", "test", "production"] as const;
export type AuthNodeEnv = (typeof NODE_ENVS)[number];

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

export const JWT_ISSUER = "caresync-server";
export const JWT_AUDIENCE = "caresync-api";

export const REFRESH_COOKIE_NAME = "caresync_refresh";
export const CSRF_COOKIE_NAME = "caresync_csrf";
export const OAUTH_STATE_COOKIE_NAME = "caresync_oauth_state";
export const GOOGLE_OAUTH_CALLBACK_PATH = "/api/v1/auth/google/callback";

const DEFAULT_DEVELOPMENT_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:5173",
] as const;

// Hosting dashboards often store untouched optional variables as empty strings.
// Treat blank values the same as an unset variable so deployment templates do
// not fail validation or create an unintended cookie domain.
const optionalTrimmedString = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim().length === 0 ? undefined : value,
  z.string().trim().optional(),
);

const envSchema = z
  .object({
    NODE_ENV: z.enum(NODE_ENVS).default("development"),
    JWT_ACCESS_SECRET: z
      .string()
      .trim()
      .min(32, "JWT_ACCESS_SECRET must contain at least 32 characters"),
    AUTH_COOKIE_SECRET: z
      .string()
      .trim()
      .min(32, "AUTH_COOKIE_SECRET must contain at least 32 characters"),
    CORS_ORIGINS: optionalTrimmedString,
    AUTH_COOKIE_DOMAIN: optionalTrimmedString,
    GOOGLE_OAUTH_CLIENT_ID: optionalTrimmedString,
    GOOGLE_OAUTH_CLIENT_SECRET: optionalTrimmedString,
    GOOGLE_OAUTH_REDIRECT_URI: optionalTrimmedString,
  })
  .superRefine((value, context) => {
    if (
      value.JWT_ACCESS_SECRET.length > 0 &&
      value.AUTH_COOKIE_SECRET.length > 0 &&
      value.JWT_ACCESS_SECRET === value.AUTH_COOKIE_SECRET
    ) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_COOKIE_SECRET"],
        message: "AUTH_COOKIE_SECRET must be different from JWT_ACCESS_SECRET",
      });
    }

    if (value.AUTH_COOKIE_DOMAIN !== undefined) {
      const domain = value.AUTH_COOKIE_DOMAIN;
      const candidate = domain.startsWith(".") ? domain.slice(1) : domain;
      const valid =
        candidate.length > 0 &&
        candidate.includes(".") &&
        !/[\s/:]/.test(domain) &&
        /^[a-z0-9.-]+$/i.test(candidate) &&
        !candidate.startsWith("-") &&
        !candidate.endsWith("-");
      if (!valid) {
        context.addIssue({
          code: "custom",
          path: ["AUTH_COOKIE_DOMAIN"],
          message:
            "AUTH_COOKIE_DOMAIN must be a cookie domain such as example.com or .example.com",
        });
      }
    }

    const hasGoogleClientId = Boolean(value.GOOGLE_OAUTH_CLIENT_ID);
    const hasGoogleClientSecret = Boolean(value.GOOGLE_OAUTH_CLIENT_SECRET);
    const hasGoogleRedirectUri = Boolean(value.GOOGLE_OAUTH_REDIRECT_URI);
    const googleConfiguredCount = [
      hasGoogleClientId,
      hasGoogleClientSecret,
      hasGoogleRedirectUri,
    ].filter(Boolean).length;

    if (googleConfiguredCount !== 0 && googleConfiguredCount !== 3) {
      context.addIssue({
        code: "custom",
        path: ["GOOGLE_OAUTH_CLIENT_ID"],
        message:
          "GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, and GOOGLE_OAUTH_REDIRECT_URI must be configured together",
      });
    }

    if (value.GOOGLE_OAUTH_REDIRECT_URI) {
      let parsed: URL | undefined;
      try {
        parsed = new URL(value.GOOGLE_OAUTH_REDIRECT_URI);
      } catch {
        parsed = undefined;
      }

      if (
        !parsed ||
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        parsed.username ||
        parsed.password ||
        parsed.hash
      ) {
        context.addIssue({
          code: "custom",
          path: ["GOOGLE_OAUTH_REDIRECT_URI"],
          message:
            "GOOGLE_OAUTH_REDIRECT_URI must be an http(s) URL without credentials or fragments",
        });
      } else if (parsed.pathname !== GOOGLE_OAUTH_CALLBACK_PATH) {
        context.addIssue({
          code: "custom",
          path: ["GOOGLE_OAUTH_REDIRECT_URI"],
          message: `GOOGLE_OAUTH_REDIRECT_URI must point to ${GOOGLE_OAUTH_CALLBACK_PATH}`,
        });
      }
    }
  });

export type AuthConfig = Readonly<{
  nodeEnv: AuthNodeEnv;
  isProduction: boolean;
  jwtAccessSecret: string;
  cookieSecret: string;
  corsOrigins: readonly string[];
  cookieDomain?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri?: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  oauthStateTtlSeconds: number;
  refreshCookieName: string;
  csrfCookieName: string;
  oauthStateCookieName: string;
}>;

function parseCorsOrigins(
  value: string | undefined,
  nodeEnv: AuthNodeEnv,
): readonly string[] {
  const rawOrigins =
    value && value.length > 0
      ? value.split(",")
      : nodeEnv === "production"
        ? []
        : [...DEFAULT_DEVELOPMENT_ORIGINS];

  if (rawOrigins.length === 0) {
    throw new AppError(
      500,
      "AUTH_INVALID_CONFIGURATION",
      "Invalid authentication environment configuration: CORS_ORIGINS is required in production.",
    );
  }

  const normalized = new Set<string>();
  for (const rawOrigin of rawOrigins) {
    const candidate = rawOrigin.trim();
    if (!candidate || candidate === "*") {
      throw new AppError(
        500,
        "AUTH_INVALID_CONFIGURATION",
        "Invalid authentication environment configuration: CORS_ORIGINS must contain explicit http(s) origins and must not use a wildcard.",
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new AppError(
        500,
        "AUTH_INVALID_CONFIGURATION",
        "Invalid authentication environment configuration: CORS_ORIGINS contains an invalid origin.",
      );
    }

    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      throw new AppError(
        500,
        "AUTH_INVALID_CONFIGURATION",
        "Invalid authentication environment configuration: CORS_ORIGINS entries must be http(s) origins without credentials, paths, queries, or fragments.",
      );
    }

    normalized.add(parsed.origin);
  }

  return Object.freeze([...normalized]);
}

/**
 * Loads and validates authentication-specific configuration. No secret values
 * are ever included in error messages. This loader is separate from the
 * general server config so tests can exercise auth without a database URI.
 */
export function loadAuthConfig(
  rawEnv: NodeJS.ProcessEnv = process.env,
): AuthConfig {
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
      "AUTH_INVALID_CONFIGURATION",
      `Invalid authentication environment configuration: ${issues.join("; ")}`,
    );
  }

  const nodeEnv = parsed.data.NODE_ENV;
  const corsOrigins = parseCorsOrigins(parsed.data.CORS_ORIGINS, nodeEnv);

  return Object.freeze({
    nodeEnv,
    isProduction: nodeEnv === "production",
    jwtAccessSecret: parsed.data.JWT_ACCESS_SECRET,
    cookieSecret: parsed.data.AUTH_COOKIE_SECRET,
    corsOrigins,
    ...(parsed.data.AUTH_COOKIE_DOMAIN
      ? { cookieDomain: parsed.data.AUTH_COOKIE_DOMAIN }
      : {}),
    ...(parsed.data.GOOGLE_OAUTH_CLIENT_ID
      ? { googleClientId: parsed.data.GOOGLE_OAUTH_CLIENT_ID }
      : {}),
    ...(parsed.data.GOOGLE_OAUTH_CLIENT_SECRET
      ? { googleClientSecret: parsed.data.GOOGLE_OAUTH_CLIENT_SECRET }
      : {}),
    ...(parsed.data.GOOGLE_OAUTH_REDIRECT_URI
      ? { googleRedirectUri: parsed.data.GOOGLE_OAUTH_REDIRECT_URI }
      : {}),
    accessTokenTtlSeconds: ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: REFRESH_TOKEN_TTL_SECONDS,
    oauthStateTtlSeconds: OAUTH_STATE_TTL_SECONDS,
    refreshCookieName: REFRESH_COOKIE_NAME,
    csrfCookieName: CSRF_COOKIE_NAME,
    oauthStateCookieName: OAUTH_STATE_COOKIE_NAME,
  });
}

export const authConfig: AuthConfig = loadAuthConfig();
