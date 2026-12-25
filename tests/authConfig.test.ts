import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  ACCESS_TOKEN_TTL_SECONDS,
  loadAuthConfig,
  OAUTH_STATE_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from "../src/config/auth.js";

function baseEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    JWT_ACCESS_SECRET: randomBytes(48).toString("base64url"),
    AUTH_COOKIE_SECRET: randomBytes(48).toString("base64url"),
    CORS_ORIGINS: "http://localhost:3000",
    ...overrides,
  };
}

describe("authentication environment configuration", () => {
  it("loads secure auth settings and development CORS defaults", () => {
    const config = loadAuthConfig(
      baseEnv({ CORS_ORIGINS: undefined, NODE_ENV: "development" }),
    );

    expect(config.nodeEnv).toBe("development");
    expect(config.isProduction).toBe(false);
    expect(config.corsOrigins).toEqual([
      "http://localhost:3000",
      "http://localhost:5173",
    ]);
    expect(config.accessTokenTtlSeconds).toBe(ACCESS_TOKEN_TTL_SECONDS);
    expect(config.accessTokenTtlSeconds).toBe(15 * 60);
    expect(config.refreshTokenTtlSeconds).toBe(REFRESH_TOKEN_TTL_SECONDS);
    expect(config.refreshTokenTtlSeconds).toBe(7 * 24 * 60 * 60);
    expect(config.oauthStateTtlSeconds).toBe(OAUTH_STATE_TTL_SECONDS);
    expect(config.refreshCookieName).toBe("caresync_refresh");
    expect(config.csrfCookieName).toBe("caresync_csrf");
    expect(config.oauthStateCookieName).toBe("caresync_oauth_state");
    expect(config.googleClientId).toBeUndefined();
    expect(config.googleClientSecret).toBeUndefined();
    expect(config.googleRedirectUri).toBeUndefined();
    expect(config.cookieDomain).toBeUndefined();
  });

  it("requires explicit, normalized http(s) CORS origins in production", () => {
    expect(() =>
      loadAuthConfig(
        baseEnv({ NODE_ENV: "production", CORS_ORIGINS: undefined }),
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "AUTH_INVALID_CONFIGURATION",
        statusCode: 500,
      }),
    );

    const config = loadAuthConfig(
      baseEnv({
        NODE_ENV: "production",
        CORS_ORIGINS:
          "https://app.caresync.example/, https://admin.caresync.example",
      }),
    );

    expect(config.isProduction).toBe(true);
    expect(config.corsOrigins).toEqual([
      "https://app.caresync.example",
      "https://admin.caresync.example",
    ]);
  });

  it("rejects wildcard, non-http, credential-bearing, and path-bearing CORS entries", () => {
    const invalidOrigins = [
      "*",
      "ftp://example.test",
      "https://user:pass@example.test",
      "https://example.test/path",
      "https://example.test/?query=1",
      "https://example.test/#fragment",
      "not-a-url",
    ];

    for (const origin of invalidOrigins) {
      expect(() =>
        loadAuthConfig(baseEnv({ CORS_ORIGINS: origin })),
      ).toThrowError(
        expect.objectContaining({
          code: "AUTH_INVALID_CONFIGURATION",
          statusCode: 500,
        }),
      );
    }
  });

  it("rejects missing, short, or reused secrets without echoing values", () => {
    const shortJwtSecret = "short-jwt-secret-value";
    const missingCookieSecret = baseEnv({
      JWT_ACCESS_SECRET: shortJwtSecret,
      AUTH_COOKIE_SECRET: undefined,
    });

    try {
      loadAuthConfig(missingCookieSecret);
      throw new Error("Expected configuration validation to fail.");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AUTH_INVALID_CONFIGURATION",
        statusCode: 500,
      });
      const message = (error as Error).message;
      expect(message).toContain("JWT_ACCESS_SECRET");
      expect(message).toContain("AUTH_COOKIE_SECRET");
      expect(message).not.toContain(shortJwtSecret);
    }

    const sharedSecret = randomBytes(48).toString("base64url");
    const reused = baseEnv({
      JWT_ACCESS_SECRET: sharedSecret,
      AUTH_COOKIE_SECRET: sharedSecret,
    });

    try {
      loadAuthConfig(reused);
      throw new Error("Expected reused-secret validation to fail.");
    } catch (error) {
      expect(error).toMatchObject({ code: "AUTH_INVALID_CONFIGURATION" });
      const message = (error as Error).message;
      expect(message).toContain("AUTH_COOKIE_SECRET");
      expect(message).not.toContain(sharedSecret);
    }
  });

  it("validates Google OAuth configuration as a fail-closed trio with the callback path", () => {
    const clientId = "synthetic-client-id";
    const clientSecret = "SENTINEL-GOOGLE-CLIENT-SECRET";
    const redirectUri =
      "http://localhost:5000/api/v1/auth/google/callback";

    for (const overrides of [
      { GOOGLE_OAUTH_CLIENT_ID: clientId },
      { GOOGLE_OAUTH_CLIENT_SECRET: clientSecret },
      { GOOGLE_OAUTH_REDIRECT_URI: redirectUri },
      {
        GOOGLE_OAUTH_CLIENT_ID: clientId,
        GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
      },
      {
        GOOGLE_OAUTH_CLIENT_ID: clientId,
        GOOGLE_OAUTH_REDIRECT_URI: redirectUri,
      },
      {
        GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
        GOOGLE_OAUTH_REDIRECT_URI: redirectUri,
      },
      {
        GOOGLE_OAUTH_CLIENT_ID: clientId,
        GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
        GOOGLE_OAUTH_REDIRECT_URI: "javascript:alert(1)",
      },
      {
        GOOGLE_OAUTH_CLIENT_ID: clientId,
        GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
        GOOGLE_OAUTH_REDIRECT_URI:
          "http://localhost:5000/api/v1/wrong/callback",
      },
      {
        GOOGLE_OAUTH_CLIENT_ID: clientId,
        GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
        GOOGLE_OAUTH_REDIRECT_URI:
          "http://user:pass@localhost:5000/api/v1/auth/google/callback",
      },
    ]) {
      try {
        loadAuthConfig(baseEnv(overrides));
        throw new Error("Expected Google OAuth validation to fail.");
      } catch (error) {
        expect(error).toMatchObject({ code: "AUTH_INVALID_CONFIGURATION" });
        expect((error as Error).message).not.toContain(clientSecret);
      }
    }

    const valid = loadAuthConfig(
      baseEnv({
        GOOGLE_OAUTH_CLIENT_ID: clientId,
        GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
        GOOGLE_OAUTH_REDIRECT_URI: redirectUri,
      }),
    );
    expect(valid.googleClientId).toBe(clientId);
    expect(valid.googleClientSecret).toBe(clientSecret);
    expect(valid.googleRedirectUri).toBe(redirectUri);
  });

  it("validates an optional cookie domain for cross-subdomain CSRF cookies", () => {
    for (const domain of ["example.com", ".example.com"]) {
      expect(
        loadAuthConfig(baseEnv({ AUTH_COOKIE_DOMAIN: domain })).cookieDomain,
      ).toBe(domain);
    }
    for (const domain of [
      "localhost",
      "https://example.com",
      "example.com/path",
      "exa mple.com",
      "example.com:3000",
    ]) {
      expect(() =>
        loadAuthConfig(baseEnv({ AUTH_COOKIE_DOMAIN: domain })),
      ).toThrowError(
        expect.objectContaining({ code: "AUTH_INVALID_CONFIGURATION" }),
      );
    }
  });

  it("treats blank optional values as unset, including for deployment dashboards", () => {
    const development = loadAuthConfig(
      baseEnv({
        AUTH_COOKIE_DOMAIN: "   ",
        CORS_ORIGINS: "",
        GOOGLE_OAUTH_CLIENT_ID: " ",
        GOOGLE_OAUTH_CLIENT_SECRET: "",
        GOOGLE_OAUTH_REDIRECT_URI: "",
      }),
    );
    expect(development.cookieDomain).toBeUndefined();
    expect(development.corsOrigins).toEqual([
      "http://localhost:3000",
      "http://localhost:5173",
    ]);
    expect(development.googleClientId).toBeUndefined();
    expect(development.googleClientSecret).toBeUndefined();
    expect(development.googleRedirectUri).toBeUndefined();

    expect(() =>
      loadAuthConfig(
        baseEnv({ NODE_ENV: "production", CORS_ORIGINS: "   " }),
      ),
    ).toThrowError(
      expect.objectContaining({ code: "AUTH_INVALID_CONFIGURATION" }),
    );
  });
});
