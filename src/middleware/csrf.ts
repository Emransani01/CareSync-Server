import type { Request, RequestHandler } from "express";

import {
  timingSafeEqualString,
} from "../auth/cookies.js";
import type { AuthConfig } from "../config/auth.js";
import { AppError } from "../utils/appError.js";

export function extractRequestCookie(
  request: Request,
  name: string,
): string | undefined {
  const cookies = request.cookies as Record<string, unknown> | undefined;
  const value = cookies?.[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Enforces an explicit allowlisted Origin for browser cookie-authenticated
 * state-changing requests. Missing or unlisted origins fail closed.
 */
export function createTrustedOriginGuard(config: AuthConfig): RequestHandler {
  return (request, _response, next) => {
    const origin = request.header("origin");
    if (!origin || !config.corsOrigins.includes(origin)) {
      next(
        new AppError(
          403,
          "AUTH_ORIGIN_DENIED",
          "Request origin is not allowed.",
        ),
      );
      return;
    }
    next();
  };
}

/**
 * Double-submit CSRF check: the X-CSRF-Token header must match the
 * non-HttpOnly CSRF cookie issued alongside the HttpOnly refresh cookie.
 */
export function createCsrfGuard(config: AuthConfig): RequestHandler {
  return (request, _response, next) => {
    const cookieToken = extractRequestCookie(request, config.csrfCookieName);
    const headerToken = request.header("x-csrf-token")?.trim();

    if (
      !cookieToken ||
      !headerToken ||
      !timingSafeEqualString(cookieToken, headerToken)
    ) {
      next(
        new AppError(
          403,
          "AUTH_CSRF_FAILED",
          "CSRF validation failed.",
        ),
      );
      return;
    }
    next();
  };
}
