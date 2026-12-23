import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import type { CookieOptions, Response } from "express";

import type { AuthConfig } from "../config/auth.js";
import { AppError } from "../utils/appError.js";

const AUTH_COOKIE_PATH = "/api/v1/auth";
// The CSRF cookie is intentionally readable by client JavaScript on any page,
// so it is scoped to the whole site rather than only the auth API path.
const CSRF_COOKIE_PATH = "/";

export type OAuthStateMode = "login" | "link";

export interface OAuthStatePayload {
  state: string;
  codeVerifier: string;
  mode: OAuthStateMode;
  userId?: string;
  /**
   * Optional allowlisted browser origin for the OAuth popup completion page.
   * It is validated against CORS origins and never used as a redirect target.
   */
  clientOrigin?: string;
  issuedAt: number;
}

export interface AuthCookieSameSiteOptions {
  /**
   * Defaults to "strict". Google OAuth callback uses "lax" only so the browser
   * stores cookies on the cross-site top-level return from Google.
   */
  sameSite?: "strict" | "lax";
}

export function generateCsrfToken(): string {
  return randomBytes(32).toString("base64url");
}

export function timingSafeEqualString(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return timingSafeEqual(leftBuffer, rightBuffer);
}

export function buildRefreshCookieOptions(
  config: AuthConfig,
  options: AuthCookieSameSiteOptions = {},
): CookieOptions {
  return {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: options.sameSite ?? "strict",
    path: AUTH_COOKIE_PATH,
    maxAge: config.refreshTokenTtlSeconds * 1000,
  };
}

/**
 * Non-HttpOnly by design so the frontend can copy this token into the
 * X-CSRF-Token header. It contains no authentication credential.
 */
export function buildCsrfCookieOptions(
  config: AuthConfig,
  options: AuthCookieSameSiteOptions = {},
): CookieOptions {
  return {
    httpOnly: false,
    secure: config.isProduction,
    sameSite: options.sameSite ?? "strict",
    path: CSRF_COOKIE_PATH,
    maxAge: config.refreshTokenTtlSeconds * 1000,
    ...(config.cookieDomain ? { domain: config.cookieDomain } : {}),
  };
}

export function buildOAuthStateCookieOptions(
  config: AuthConfig,
): CookieOptions {
  return {
    httpOnly: true,
    secure: config.isProduction,
    // Lax allows the top-level GET redirect back from the OAuth provider.
    sameSite: "lax",
    path: `${AUTH_COOKIE_PATH}/google`,
    maxAge: config.oauthStateTtlSeconds * 1000,
  };
}

export function setAuthCookies(
  response: Response,
  tokens: { refreshToken: string; csrfToken: string },
  config: AuthConfig,
  options: AuthCookieSameSiteOptions = {},
): void {
  response.cookie(
    config.refreshCookieName,
    tokens.refreshToken,
    buildRefreshCookieOptions(config, options),
  );
  response.cookie(
    config.csrfCookieName,
    tokens.csrfToken,
    buildCsrfCookieOptions(config, options),
  );
}

export function clearAuthCookies(
  response: Response,
  config: AuthConfig,
): void {
  response.clearCookie(config.refreshCookieName, {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: "strict",
    path: AUTH_COOKIE_PATH,
  });
  response.clearCookie(config.csrfCookieName, {
    httpOnly: false,
    secure: config.isProduction,
    sameSite: "strict",
    path: CSRF_COOKIE_PATH,
    ...(config.cookieDomain ? { domain: config.cookieDomain } : {}),
  });
}

export function setOAuthStateCookie(
  response: Response,
  signedState: string,
  config: AuthConfig,
): void {
  response.cookie(
    config.oauthStateCookieName,
    signedState,
    buildOAuthStateCookieOptions(config),
  );
}

export function clearOAuthStateCookie(
  response: Response,
  config: AuthConfig,
): void {
  response.clearCookie(config.oauthStateCookieName, {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: "lax",
    path: `${AUTH_COOKIE_PATH}/google`,
  });
}

export function createSignedOAuthState(
  payload: OAuthStatePayload,
  secret: string,
): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = createHmac("sha256", secret)
    .update(encodedPayload, "utf8")
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

function invalidOAuthState(): AppError {
  return new AppError(
    400,
    "AUTH_OAUTH_STATE_INVALID",
    "OAuth state is invalid or expired. Start the sign-in flow again.",
  );
}

function isAllowedClientOrigin(
  value: string,
  config: AuthConfig,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    return false;
  }
  return config.corsOrigins.includes(parsed.origin);
}

export function verifySignedOAuthState(
  signedState: string,
  config: AuthConfig,
  nowMs: number = Date.now(),
): OAuthStatePayload {
  const parts = signedState.split(".");
  if (parts.length !== 2) {
    throw invalidOAuthState();
  }

  const [encodedPayload, signature] = parts;
  if (!encodedPayload || !signature) {
    throw invalidOAuthState();
  }

  const expectedSignature = createHmac("sha256", config.cookieSecret)
    .update(encodedPayload, "utf8")
    .digest("base64url");

  if (!timingSafeEqualString(signature, expectedSignature)) {
    throw invalidOAuthState();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as unknown;
  } catch {
    throw invalidOAuthState();
  }

  if (parsed === null || typeof parsed !== "object") {
    throw invalidOAuthState();
  }

  const payload = parsed as Record<string, unknown>;
  const state = payload.state;
  const codeVerifier = payload.codeVerifier;
  const mode = payload.mode;
  const userId = payload.userId;
  const clientOrigin = payload.clientOrigin;
  const issuedAt = payload.issuedAt;

  if (
    typeof state !== "string" ||
    state.length < 16 ||
    typeof codeVerifier !== "string" ||
    codeVerifier.length < 16 ||
    (mode !== "login" && mode !== "link") ||
    (mode === "link" &&
      (typeof userId !== "string" || !/^[a-f0-9]{24}$/i.test(userId))) ||
    (mode === "login" && userId !== undefined) ||
    (clientOrigin !== undefined &&
      (typeof clientOrigin !== "string" ||
        !isAllowedClientOrigin(clientOrigin, config))) ||
    typeof issuedAt !== "number" ||
    !Number.isFinite(issuedAt)
  ) {
    throw invalidOAuthState();
  }

  const ageMs = nowMs - issuedAt;
  if (ageMs < -60_000 || ageMs > config.oauthStateTtlSeconds * 1000) {
    throw invalidOAuthState();
  }

  return {
    state,
    codeVerifier,
    mode,
    ...(typeof userId === "string" ? { userId } : {}),
    ...(typeof clientOrigin === "string"
      ? { clientOrigin: new URL(clientOrigin).origin }
      : {}),
    issuedAt,
  };
}
