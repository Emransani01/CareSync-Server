import type { RequestHandler } from "express";

import { toPublicUser, type AuthService } from "../auth/authService.js";
import { verifyAccessToken } from "../auth/tokens.js";
import type { AuthConfig } from "../config/auth.js";
import { AppError } from "../utils/appError.js";

export interface AuthenticateDependencies {
  authService: Pick<AuthService, "getActiveUser">;
  config: AuthConfig;
}

function authRequired(): AppError {
  return new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
}

function invalidToken(): AppError {
  return new AppError(
    401,
    "AUTH_INVALID_TOKEN",
    "Invalid or expired access token.",
  );
}

export function createAuthenticateMiddleware(
  dependencies: AuthenticateDependencies,
): RequestHandler {
  return async (request, response, next) => {
    // Authenticated responses are per-user and must never be cached by a
    // browser, proxy, or CDN.
    response.setHeader("Cache-Control", "no-store");
    try {
      // Several routers are stacked under `/operators/me`. Only the first
      // matching mount performs JWT verification and the database lookup;
      // later mounts reuse the authenticated request context (INT-001).
      if (request.auth) {
        next();
        return;
      }

      const authorization = request.header("authorization");
      if (!authorization) {
        throw authRequired();
      }

      const parts = authorization.trim().split(/\s+/);
      if (parts.length !== 2 || parts[0]?.toLowerCase() !== "bearer") {
        throw invalidToken();
      }

      const token = parts[1];
      if (!token) {
        throw invalidToken();
      }

      const claims = verifyAccessToken(token, dependencies.config);
      const user = await dependencies.authService.getActiveUser(claims.userId);

      // Database role is authoritative. A token issued for a different role
      // must be rejected so stale privileges cannot be retained.
      if (user.role !== claims.role) {
        throw invalidToken();
      }

      request.auth = {
        userId: user.id,
        role: user.role,
        user: toPublicUser(user),
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}
