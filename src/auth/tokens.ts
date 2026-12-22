import { createHash, randomBytes, randomUUID } from "node:crypto";

import jwt, { type JwtPayload } from "jsonwebtoken";

import {
  JWT_AUDIENCE,
  JWT_ISSUER,
  type AuthConfig,
} from "../config/auth.js";
import type { UserRole } from "../models/shared/enums.js";
import { AppError } from "../utils/appError.js";
import { isUserRole } from "./roles.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;
const REFRESH_TOKEN_BYTES = 32;

export type AccessTokenClaims = Readonly<{
  userId: string;
  role: UserRole;
}>;

export type AccessTokenSubject = Readonly<{
  id: string;
  role: UserRole;
}>;

/**
 * Signs a short-lived HS256 access token containing only non-sensitive
 * identity claims. The token is returned to the client in the response body;
 * it is never stored in a cookie or persisted in the database.
 */
export function signAccessToken(
  user: AccessTokenSubject,
  config: AuthConfig,
): string {
  return jwt.sign(
    {
      role: user.role,
      tokenType: "access",
    },
    config.jwtAccessSecret,
    {
      algorithm: "HS256",
      expiresIn: config.accessTokenTtlSeconds,
      subject: user.id,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    },
  );
}

/**
 * Verifies signature, expiration, issuer/audience, token type, subject, role,
 * and required time claims. All failures produce the same safe 401 error.
 */
export function verifyAccessToken(
  token: string,
  config: AuthConfig,
): AccessTokenClaims {
  try {
    if (!token) {
      throw new Error("missing token");
    }

    const decoded = jwt.verify(token, config.jwtAccessSecret, {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });

    if (typeof decoded === "string" || decoded === null) {
      throw new Error("invalid payload");
    }

    const payload = decoded as JwtPayload & Record<string, unknown>;
    const subject = payload.sub;

    if (
      typeof subject !== "string" ||
      !OBJECT_ID_HEX_PATTERN.test(subject) ||
      !isUserRole(payload.role) ||
      payload.tokenType !== "access" ||
      typeof payload.exp !== "number" ||
      typeof payload.iat !== "number"
    ) {
      throw new Error("missing required claims");
    }

    return Object.freeze({
      userId: subject,
      role: payload.role,
    });
  } catch {
    throw new AppError(
      401,
      "AUTH_INVALID_TOKEN",
      "Invalid or expired access token.",
    );
  }
}

/** Generates a cryptographically random, URL-safe raw refresh token. */
export function generateRefreshToken(): string {
  return randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");
}

/**
 * Produces the SHA-256 hex digest stored in RefreshSession.tokenHash.
 * Raw refresh tokens are never persisted.
 */
export function hashRefreshToken(rawRefreshToken: string): string {
  return createHash("sha256").update(rawRefreshToken, "utf8").digest("hex");
}

/** Generates a UUID v4 family identifier for a login session family. */
export function generateRefreshFamilyId(): string {
  return randomUUID();
}
