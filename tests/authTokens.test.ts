import { randomBytes } from "node:crypto";

import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";

import {
  buildCsrfCookieOptions,
  buildOAuthStateCookieOptions,
  buildRefreshCookieOptions,
  createSignedOAuthState,
  timingSafeEqualString,
  verifySignedOAuthState,
} from "../src/auth/cookies.js";
import {
  generateRefreshFamilyId,
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from "../src/auth/tokens.js";
import { UUID_V4_PATTERN } from "../src/models/RefreshSession.model.js";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  JWT_AUDIENCE,
  JWT_ISSUER,
  OAUTH_STATE_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";

const USER_ID = "64b7f0c2a1b2c3d4e5f60718";

describe("HS256 access tokens", () => {
  it("signs a 15-minute HS256 access token with required claims", () => {
    const config = makeTestAuthConfig();
    const token = signAccessToken({ id: USER_ID, role: "patient" }, config);
    const decoded = jwt.decode(token, { complete: true });

    expect(decoded?.header.alg).toBe("HS256");
    const payload = decoded?.payload as jwt.JwtPayload;
    expect(payload.sub).toBe(USER_ID);
    expect(payload.role).toBe("patient");
    expect(payload.tokenType).toBe("access");
    expect(payload.iss).toBe(JWT_ISSUER);
    expect(payload.aud).toBe(JWT_AUDIENCE);
    expect(payload.exp).toBe((payload.iat ?? 0) + ACCESS_TOKEN_TTL_SECONDS);

    expect(verifyAccessToken(token, config)).toEqual({
      userId: USER_ID,
      role: "patient",
    });
  });

  it("rejects expired access tokens", () => {
    const config = makeTestAuthConfig();
    const expired = jwt.sign(
      {
        role: "patient",
        tokenType: "access",
      },
      config.jwtAccessSecret,
      {
        algorithm: "HS256",
        expiresIn: -1,
        subject: USER_ID,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
    );

    expect(() => verifyAccessToken(expired, config)).toThrowError(
      expect.objectContaining({
        code: "AUTH_INVALID_TOKEN",
        statusCode: 401,
      }),
    );
  });

  it("rejects tampered signatures and tokens signed with another secret", () => {
    const config = makeTestAuthConfig();
    const otherConfig = makeTestAuthConfig();
    const token = signAccessToken({ id: USER_ID, role: "admin" }, config);
    const tampered = `${token.slice(0, -2)}xx`;

    for (const candidate of [
      tampered,
      signAccessToken({ id: USER_ID, role: "admin" }, otherConfig),
    ]) {
      expect(() => verifyAccessToken(candidate, config)).toThrowError(
        expect.objectContaining({ code: "AUTH_INVALID_TOKEN" }),
      );
    }
  });

  it("rejects wrong algorithms, issuer, audience, and token type", () => {
    const config = makeTestAuthConfig();
    const basePayload = {
      role: "patient",
      tokenType: "access",
    };
    const wrongAlg = jwt.sign(basePayload, config.jwtAccessSecret, {
      algorithm: "HS384",
      expiresIn: 900,
      subject: USER_ID,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    const wrongIssuer = jwt.sign(basePayload, config.jwtAccessSecret, {
      algorithm: "HS256",
      expiresIn: 900,
      subject: USER_ID,
      issuer: "other-issuer",
      audience: JWT_AUDIENCE,
    });
    const wrongAudience = jwt.sign(basePayload, config.jwtAccessSecret, {
      algorithm: "HS256",
      expiresIn: 900,
      subject: USER_ID,
      issuer: JWT_ISSUER,
      audience: "other-audience",
    });
    const wrongType = signAccessToken({ id: USER_ID, role: "patient" }, config);
    const decoded = jwt.decode(wrongType, { complete: true });
    const forgedPayload = {
      ...(decoded?.payload as jwt.JwtPayload),
      tokenType: "refresh",
    };
    const forgedType = jwt.sign(forgedPayload, config.jwtAccessSecret, {
      algorithm: "HS256",
      noTimestamp: true,
    });
    const missingExp = jwt.sign(
      { role: "patient", tokenType: "access" },
      config.jwtAccessSecret,
      {
        algorithm: "HS256",
        subject: USER_ID,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
    );

    for (const candidate of [
      wrongAlg,
      wrongIssuer,
      wrongAudience,
      forgedType,
      missingExp,
    ]) {
      expect(() => verifyAccessToken(candidate, config)).toThrowError(
        expect.objectContaining({ code: "AUTH_INVALID_TOKEN" }),
      );
    }
  });

  it("rejects invalid roles, invalid subjects, and empty tokens", () => {
    const config = makeTestAuthConfig();
    const invalidRole = jwt.sign(
      { role: "superadmin", tokenType: "access" },
      config.jwtAccessSecret,
      {
        algorithm: "HS256",
        expiresIn: 900,
        subject: USER_ID,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
    );
    const invalidSubject = jwt.sign(
      { role: "patient", tokenType: "access" },
      config.jwtAccessSecret,
      {
        algorithm: "HS256",
        expiresIn: 900,
        subject: "not-an-object-id",
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
    );

    for (const candidate of [invalidRole, invalidSubject, ""]) {
      expect(() => verifyAccessToken(candidate, config)).toThrowError(
        expect.objectContaining({ code: "AUTH_INVALID_TOKEN" }),
      );
    }
  });
});

describe("refresh tokens and session family ids", () => {
  it("generates cryptographically random URL-safe refresh tokens", () => {
    const first = generateRefreshToken();
    const second = generateRefreshToken();

    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("hashes refresh tokens with SHA-256 without exposing the raw token", () => {
    const raw = generateRefreshToken();
    const hash = hashRefreshToken(raw);

    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).toBe(hashRefreshToken(raw));
    expect(hash).not.toContain(raw);
    expect(hash).not.toBe(raw);
  });

  it("generates UUID v4 family ids", () => {
    const familyId = generateRefreshFamilyId();
    expect(familyId).toMatch(UUID_V4_PATTERN);
  });
});

describe("auth cookie security options", () => {
  it("uses HttpOnly Strict refresh and non-HttpOnly CSRF cookies in development", () => {
    const config = makeTestAuthConfig({ nodeEnv: "development" });
    const refresh = buildRefreshCookieOptions(config);
    const csrf = buildCsrfCookieOptions(config);

    expect(refresh).toMatchObject({
      httpOnly: true,
      secure: false,
      sameSite: "strict",
      path: "/api/v1/auth",
      maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
    });
    expect(csrf).toMatchObject({
      httpOnly: false,
      secure: false,
      sameSite: "strict",
      // Readable from any client page for the double-submit header.
      path: "/",
      maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
    });
    expect(csrf.domain).toBeUndefined();
    expect(
      buildCsrfCookieOptions({
        ...config,
        cookieDomain: ".example.com",
      }),
    ).toMatchObject({ path: "/", domain: ".example.com" });
  });

  it("forces Secure cookies in production", () => {
    const config = makeTestAuthConfig({ nodeEnv: "production" });
    expect(buildRefreshCookieOptions(config).secure).toBe(true);
    expect(buildCsrfCookieOptions(config).secure).toBe(true);
    expect(buildOAuthStateCookieOptions(config).secure).toBe(true);
  });

  it("uses a short-lived Lax HttpOnly cookie for OAuth state", () => {
    const config = makeTestAuthConfig();
    expect(buildOAuthStateCookieOptions(config)).toMatchObject({
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      path: "/api/v1/auth/google",
      maxAge: OAUTH_STATE_TTL_SECONDS * 1000,
    });
  });

  it("compares CSRF tokens in constant time", () => {
    expect(timingSafeEqualString("synthetic-token", "synthetic-token")).toBe(
      true,
    );
    expect(timingSafeEqualString("synthetic-token", "synthetic-tokeX")).toBe(
      false,
    );
    expect(timingSafeEqualString("short", "longer-token")).toBe(false);
  });
});

describe("signed OAuth state cookie", () => {
  it("signs and verifies state payloads and rejects tampering", () => {
    const config = makeTestAuthConfig();
    const now = new Date("2026-02-01T10:00:00.000Z");
    const signed = createSignedOAuthState(
      {
        state: randomBytes(24).toString("base64url"),
        codeVerifier: randomBytes(24).toString("base64url"),
        mode: "login",
        issuedAt: now.getTime(),
      },
      config.cookieSecret,
    );

    const verified = verifySignedOAuthState(
      signed,
      config,
      now.getTime() + 1_000,
    );
    expect(verified.mode).toBe("login");
    expect(verified.userId).toBeUndefined();

    const tampered = `${signed.slice(0, -2)}xx`;
    expect(() =>
      verifySignedOAuthState(tampered, config, now.getTime() + 1_000),
    ).toThrowError(
      expect.objectContaining({ code: "AUTH_OAUTH_STATE_INVALID" }),
    );
  });

  it("rejects expired OAuth state payloads", () => {
    const config = makeTestAuthConfig();
    const issuedAt = new Date("2026-02-01T10:00:00.000Z").getTime();
    const signed = createSignedOAuthState(
      {
        state: randomBytes(24).toString("base64url"),
        codeVerifier: randomBytes(24).toString("base64url"),
        mode: "link",
        userId: USER_ID,
        issuedAt,
      },
      config.cookieSecret,
    );

    expect(() =>
      verifySignedOAuthState(
        signed,
        config,
        issuedAt + (OAUTH_STATE_TTL_SECONDS + 1) * 1000,
      ),
    ).toThrowError(
      expect.objectContaining({ code: "AUTH_OAUTH_STATE_INVALID" }),
    );
  });
});
