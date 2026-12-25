import { createHash } from "node:crypto";
import type { Server } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import { verifySignedOAuthState } from "../src/auth/cookies.js";
import {
  createDisabledGoogleOAuthProvider,
  GoogleOAuthService,
  type GoogleOAuthProfile,
  type GoogleOAuthProvider,
} from "../src/auth/googleOAuth.js";
import { hashRefreshToken, verifyAccessToken } from "../src/auth/tokens.js";
import type { AuthConfig } from "../src/config/auth.js";
import { AppError } from "../src/utils/appError.js";
import {
  buildCookieHeader,
  makeTestAuthConfig,
  MockGoogleOAuthProvider,
  parseSetCookieHeaders,
  parseSetCookies,
  TEST_CORS_ORIGIN,
} from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const PASSWORD = "Synthetic-Password1!";
const GOOGLE_AUTHORIZATION_ENDPOINT =
  "https://accounts.google.com/o/oauth2/v2/auth";

const DEFAULT_PROFILE: GoogleOAuthProfile = {
  googleId: "google-sub-1001",
  email: "Google.Patient@Example.com",
  emailVerified: true,
  name: "Synthetic Google Patient",
  avatarUrl: "https://images.example/avatar.png",
};

const openServers: Server[] = [];

interface AuthSuccessBody {
  success: true;
  data: {
    user: {
      id: string;
      name: string;
      email: string;
      role: string;
      status: string;
      emailVerified: boolean;
      emailVerifiedAt?: string;
      googleId?: string;
      [key: string]: unknown;
    };
    accessToken: string;
    tokenType: string;
    expiresIn: number;
    [key: string]: unknown;
  };
}

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
});

function createGoogleContext(
  options: { googleConfig?: boolean; profile?: GoogleOAuthProfile } = {},
) {
  let current = new Date("2026-03-01T10:00:00.000Z");
  const config = makeTestAuthConfig({
    google: options.googleConfig ?? true,
  });
  const repository = new InMemoryAuthRepository(() => current);
  const authService = new AuthService({
    repository,
    config,
    now: () => current,
  });
  const provider = new MockGoogleOAuthProvider(
    options.profile ?? DEFAULT_PROFILE,
  );
  const googleService = new GoogleOAuthService({
    provider,
    authService,
    repository,
    config,
    now: () => current,
  });

  return {
    config,
    repository,
    authService,
    provider,
    googleService,
    now: () => current,
    advance(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

function beginLogin(context: ReturnType<typeof createGoogleContext>) {
  const request = context.googleService.createLoginRequest();
  const payload = verifySignedOAuthState(
    request.signedState,
    context.config,
    context.now().getTime(),
  );
  return { request, payload };
}

async function startGoogleServer(
  options: { provider?: GoogleOAuthProvider; config?: AuthConfig } = {},
) {
  const repository = new InMemoryAuthRepository();
  const config = options.config ?? makeTestAuthConfig();
  const app = createApp({
    repository,
    config,
    authRateLimit: { limit: 1000, windowMs: 60_000 },
    ...(options.provider ? { googleOAuthProvider: options.provider } : {}),
  });

  const server = await new Promise<Server>((resolve) => {
    const listeningServer = app.listen(0, () => resolve(listeningServer));
  });
  openServers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP port.");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    repository,
    config,
  };
}

describe("Google OAuth authorization requests", () => {
  it("builds an Authorization Code + PKCE S256 login request with signed state", () => {
    const context = createGoogleContext();
    const { request, payload } = beginLogin(context);

    const url = new URL(request.authorizationUrl);
    expect(`${url.origin}${url.pathname}`).toBe(
      GOOGLE_AUTHORIZATION_ENDPOINT,
    );
    expect(url.searchParams.get("client_id")).toBe(
      "synthetic-test-client-id",
    );
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:5000/api/v1/auth/google/callback",
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe(payload.state);

    const expectedChallenge = createHash("sha256")
      .update(payload.codeVerifier, "utf8")
      .digest("base64url");
    expect(url.searchParams.get("code_challenge")).toBe(expectedChallenge);
    expect(url.searchParams.get("code_challenge")).not.toBe(
      payload.codeVerifier,
    );
    expect(payload.mode).toBe("login");
    expect(payload.userId).toBeUndefined();
    expect(payload.codeVerifier.length).toBeGreaterThanOrEqual(16);
  });

  it("builds an authenticated link request bound to the user id", () => {
    const context = createGoogleContext();
    const userId = "64b7f0c2a1b2c3d4e5f60718";
    const request = context.googleService.createLinkRequest(userId);
    const payload = verifySignedOAuthState(
      request.signedState,
      context.config,
      context.now().getTime(),
    );

    expect(payload.mode).toBe("link");
    expect(payload.userId).toBe(userId);
    expect(
      new URL(request.authorizationUrl).searchParams.get(
        "code_challenge_method",
      ),
    ).toBe("S256");
  });

  it("fails closed when Google configuration or a real provider is not available", async () => {
    const unconfigured = createGoogleContext({ googleConfig: false });
    expect(() => unconfigured.googleService.createLoginRequest()).toThrowError(
      expect.objectContaining({
        statusCode: 503,
        code: "GOOGLE_OAUTH_NOT_CONFIGURED",
      }),
    );
    expect(() =>
      unconfigured.googleService.createLinkRequest(
        "64b7f0c2a1b2c3d4e5f60718",
      ),
    ).toThrowError(
      expect.objectContaining({
        statusCode: 503,
        code: "GOOGLE_OAUTH_NOT_CONFIGURED",
      }),
    );

    const disabledProvider = createDisabledGoogleOAuthProvider();
    expect(disabledProvider.isAvailable).toBe(false);
    await expect(
      disabledProvider.exchangeCode({
        code: "synthetic-code",
        codeVerifier: "synthetic-verifier",
        redirectUri: "http://localhost:5000/api/v1/auth/google/callback",
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "GOOGLE_OAUTH_NOT_CONFIGURED",
    });
  });
});

describe("Google OAuth callback and account handling", () => {
  it("creates a verified patient through the mock provider, stores only token hashes, and never contacts Google", async () => {
    const context = createGoogleContext();
    const { request, payload } = beginLogin(context);

    const result = await context.googleService.handleCallback({
      code: "synthetic-google-code",
      state: payload.state,
      signedState: request.signedState,
    });

    expect(context.provider.calls).toEqual([
      {
        code: "synthetic-google-code",
        codeVerifier: payload.codeVerifier,
        redirectUri:
          "http://localhost:5000/api/v1/auth/google/callback",
      },
    ]);
    expect(result.mode).toBe("login");
    expect(result.auth.user).toMatchObject({
      name: "Synthetic Google Patient",
      email: "google.patient@example.com",
      role: "patient",
      status: "active",
      emailVerified: true,
      avatarUrl: "https://images.example/avatar.png",
    });
    expect(result.auth.user).not.toHaveProperty("passwordHash");
    expect(result.auth.user.emailVerifiedAt?.getTime()).toBe(
      context.now().getTime(),
    );
    expect(verifyAccessToken(result.auth.accessToken, context.config)).toEqual(
      {
        userId: result.auth.user.id,
        role: "patient",
      },
    );

    const stored = await context.repository.findUserByGoogleId(
      DEFAULT_PROFILE.googleId,
    );
    expect(stored).toMatchObject({
      email: "google.patient@example.com",
      role: "patient",
      status: "active",
      emailVerified: true,
    });
    expect(stored?.passwordHash).toBeUndefined();
    expect(stored?.googleId).toBe(DEFAULT_PROFILE.googleId);

    const sessions = context.repository.allSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.tokenHash).toBe(
      hashRefreshToken(result.auth.refreshToken),
    );
    expect(JSON.stringify(sessions)).not.toContain(
      result.auth.refreshToken,
    );
  });

  it("logs in an existing linked Google user without creating a duplicate account", async () => {
    const context = createGoogleContext();
    const first = beginLogin(context);
    const firstResult = await context.googleService.handleCallback({
      code: "first-code",
      state: first.payload.state,
      signedState: first.request.signedState,
    });

    const second = beginLogin(context);
    const secondResult = await context.googleService.handleCallback({
      code: "second-code",
      state: second.payload.state,
      signedState: second.request.signedState,
    });

    expect(secondResult.mode).toBe("login");
    expect(secondResult.auth.user.id).toBe(firstResult.auth.user.id);
    expect(context.repository.allUsers()).toHaveLength(1);
    expect(context.repository.allSessions()).toHaveLength(2);
  });

  it("rejects unverified Google email and missing Google identity information", async () => {
    const context = createGoogleContext();
    context.provider.setResponse({
      ...DEFAULT_PROFILE,
      emailVerified: false,
    });
    const unverified = beginLogin(context);
    await expect(
      context.googleService.handleCallback({
        code: "unverified-code",
        state: unverified.payload.state,
        signedState: unverified.request.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_GOOGLE_EMAIL_UNVERIFIED",
    });
    expect(context.repository.allUsers()).toHaveLength(0);
    expect(context.repository.allSessions()).toHaveLength(0);

    context.provider.setResponse({
      ...DEFAULT_PROFILE,
      googleId: "   ",
    });
    const missingId = beginLogin(context);
    await expect(
      context.googleService.handleCallback({
        code: "missing-id-code",
        state: missingId.payload.state,
        signedState: missingId.request.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "AUTH_GOOGLE_PROFILE_INVALID",
    });
    expect(context.repository.allUsers()).toHaveLength(0);
  });

  it("never auto-links by matching email and requires the authenticated link flow instead", async () => {
    const context = createGoogleContext();
    const existing = await context.authService.registerPatient({
      name: "Synthetic Existing Patient",
      email: "google.patient@example.com",
      password: PASSWORD,
    });

    const attemptedLogin = beginLogin(context);
    await expect(
      context.googleService.handleCallback({
        code: "login-before-link",
        state: attemptedLogin.payload.state,
        signedState: attemptedLogin.request.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "AUTH_ACCOUNT_LINK_REQUIRED",
    });

    const beforeLink = await context.repository.findUserById(
      existing.user.id,
    );
    expect(beforeLink?.googleId).toBeUndefined();
    expect(context.repository.allUsers()).toHaveLength(1);
    expect(context.repository.allSessions()).toHaveLength(1);

    const linkRequest = context.googleService.createLinkRequest(
      existing.user.id,
    );
    const linkPayload = verifySignedOAuthState(
      linkRequest.signedState,
      context.config,
      context.now().getTime(),
    );
    const linked = await context.googleService.handleCallback({
      code: "link-code",
      state: linkPayload.state,
      signedState: linkRequest.signedState,
    });

    expect(linkPayload.mode).toBe("link");
    expect(linkPayload.userId).toBe(existing.user.id);
    expect(linked.mode).toBe("link");
    expect(linked.auth.user.id).toBe(existing.user.id);
    expect(linked.auth.user.emailVerified).toBe(true);
    expect(linked.auth.user.emailVerifiedAt?.getTime()).toBe(
      context.now().getTime(),
    );
    expect(context.provider.calls.at(-1)?.codeVerifier).toBe(
      linkPayload.codeVerifier,
    );

    const afterLink = await context.repository.findUserById(existing.user.id);
    expect(afterLink?.googleId).toBe(DEFAULT_PROFILE.googleId);
    expect(afterLink?.role).toBe("patient");
    expect(afterLink?.emailVerified).toBe(true);
    expect(context.repository.allUsers()).toHaveLength(1);
    expect(context.repository.allSessions()).toHaveLength(2);

    // Subsequent Google logins resolve to the same linked account.
    const linkedLogin = beginLogin(context);
    const loginResult = await context.googleService.handleCallback({
      code: "linked-login-code",
      state: linkedLogin.payload.state,
      signedState: linkedLogin.request.signedState,
    });
    expect(loginResult.mode).toBe("login");
    expect(loginResult.auth.user.id).toBe(existing.user.id);
    expect(context.repository.allUsers()).toHaveLength(1);
  });

  it("rejects link attempts with mismatched email, existing links, inactive accounts, or link races", async () => {
    const context = createGoogleContext();
    const existing = await context.authService.registerPatient({
      name: "Synthetic Existing Patient",
      email: "owner@example.com",
      password: PASSWORD,
    });
    context.provider.setResponse({
      ...DEFAULT_PROFILE,
      email: "different@example.com",
    });
    const mismatchRequest = context.googleService.createLinkRequest(
      existing.user.id,
    );
    const mismatchPayload = verifySignedOAuthState(
      mismatchRequest.signedState,
      context.config,
      context.now().getTime(),
    );
    await expect(
      context.googleService.handleCallback({
        code: "mismatch-code",
        state: mismatchPayload.state,
        signedState: mismatchRequest.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_GOOGLE_LINK_EMAIL_MISMATCH",
    });
    expect(
      (await context.repository.findUserById(existing.user.id))?.googleId,
    ).toBeUndefined();

    // Use the matching email, then race link persistence.
    context.provider.setResponse({
      ...DEFAULT_PROFILE,
      email: "owner@example.com",
    });
    const raceRequest = context.googleService.createLinkRequest(
      existing.user.id,
    );
    const racePayload = verifySignedOAuthState(
      raceRequest.signedState,
      context.config,
      context.now().getTime(),
    );
    const linkSpy = vi
      .spyOn(context.repository, "linkGoogleAccount")
      .mockResolvedValueOnce(null);
    await expect(
      context.googleService.handleCallback({
        code: "race-code",
        state: racePayload.state,
        signedState: raceRequest.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "AUTH_GOOGLE_ACCOUNT_ALREADY_LINKED",
    });
    linkSpy.mockRestore();

    // Real persistence can reject a link with a duplicate-key error; map that
    // to the same safe 409 instead of a generic duplicate-resource error.
    const duplicateKeyRequest = context.googleService.createLinkRequest(
      existing.user.id,
    );
    const duplicateKeyPayload = verifySignedOAuthState(
      duplicateKeyRequest.signedState,
      context.config,
      context.now().getTime(),
    );
    const duplicateKeySpy = vi
      .spyOn(context.repository, "linkGoogleAccount")
      .mockRejectedValueOnce(
        Object.assign(new Error("Synthetic duplicate Google identity"), {
          code: 11000,
        }),
      );
    await expect(
      context.googleService.handleCallback({
        code: "duplicate-key-code",
        state: duplicateKeyPayload.state,
        signedState: duplicateKeyRequest.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "AUTH_GOOGLE_ACCOUNT_ALREADY_LINKED",
    });
    duplicateKeySpy.mockRestore();

    // Link once successfully, then try to link a different Google identity.
    const successRequest = context.googleService.createLinkRequest(
      existing.user.id,
    );
    const successPayload = verifySignedOAuthState(
      successRequest.signedState,
      context.config,
      context.now().getTime(),
    );
    await context.googleService.handleCallback({
      code: "success-code",
      state: successPayload.state,
      signedState: successRequest.signedState,
    });

    context.provider.setResponse({
      ...DEFAULT_PROFILE,
      googleId: "google-sub-different",
      email: "owner@example.com",
    });
    const secondLinkRequest = context.googleService.createLinkRequest(
      existing.user.id,
    );
    const secondLinkPayload = verifySignedOAuthState(
      secondLinkRequest.signedState,
      context.config,
      context.now().getTime(),
    );
    await expect(
      context.googleService.handleCallback({
        code: "different-google-id",
        state: secondLinkPayload.state,
        signedState: secondLinkRequest.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "AUTH_GOOGLE_ACCOUNT_ALREADY_LINKED",
    });
    expect(
      (await context.repository.findUserById(existing.user.id))?.googleId,
    ).toBe(DEFAULT_PROFILE.googleId);

    context.repository.setUserStatus(existing.user.id, "suspended");
    const suspendedLinkRequest = context.googleService.createLinkRequest(
      existing.user.id,
    );
    const suspendedLinkPayload = verifySignedOAuthState(
      suspendedLinkRequest.signedState,
      context.config,
      context.now().getTime(),
    );
    await expect(
      context.googleService.handleCallback({
        code: "suspended-link",
        state: suspendedLinkPayload.state,
        signedState: suspendedLinkRequest.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_ACCOUNT_LINK_INVALID",
    });

    context.provider.setResponse({
      ...DEFAULT_PROFILE,
      email: "owner@example.com",
    });
    const suspendedLogin = beginLogin(context);
    await expect(
      context.googleService.handleCallback({
        code: "suspended-login",
        state: suspendedLogin.payload.state,
        signedState: suspendedLogin.request.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_ACCOUNT_SUSPENDED",
    });
  });

  it("validates callback parameters, signed state, expiry, expected mode, and provider failures", async () => {
    const context = createGoogleContext();
    await expect(
      context.googleService.handleCallback({
        code: undefined,
        state: undefined,
        signedState: undefined,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "AUTH_OAUTH_CALLBACK_INVALID",
    });

    const login = beginLogin(context);
    const tamperedState = `${login.request.signedState.slice(0, -2)}xx`;
    await expect(
      context.googleService.handleCallback({
        code: "code",
        state: login.payload.state,
        signedState: tamperedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "AUTH_OAUTH_STATE_INVALID",
    });

    await expect(
      context.googleService.handleCallback({
        code: "code",
        state: "different-state-value",
        signedState: login.request.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "AUTH_OAUTH_STATE_INVALID",
    });

    await expect(
      context.googleService.handleCallback({
        code: "code",
        state: login.payload.state,
        signedState: login.request.signedState,
        expectedMode: "link",
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "AUTH_OAUTH_STATE_INVALID",
    });

    expect(context.provider.calls).toHaveLength(0);

    context.provider.setResponse(new Error("synthetic provider failure"));
    await expect(
      context.googleService.handleCallback({
        code: "provider-error-code",
        state: login.payload.state,
        signedState: login.request.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: "GOOGLE_OAUTH_FAILED",
      message: "Google sign-in could not be completed.",
    });
    expect(context.repository.allUsers()).toHaveLength(0);

    const expiredContext = createGoogleContext();
    const expired = beginLogin(expiredContext);
    expiredContext.advance(10 * 60 * 1000 + 1);
    await expect(
      expiredContext.googleService.handleCallback({
        code: "expired-code",
        state: expired.payload.state,
        signedState: expired.request.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "AUTH_OAUTH_STATE_INVALID",
    });
    expect(expiredContext.provider.calls).toHaveLength(0);

    const passthroughContext = createGoogleContext();
    const passthrough = beginLogin(passthroughContext);
    passthroughContext.provider.setResponse(
      new AppError(
        503,
        "GOOGLE_OAUTH_NOT_CONFIGURED",
        "Google OAuth is not configured for this environment.",
      ),
    );
    await expect(
      passthroughContext.googleService.handleCallback({
        code: "disabled-code",
        state: passthrough.payload.state,
        signedState: passthrough.request.signedState,
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "GOOGLE_OAUTH_NOT_CONFIGURED",
    });
  });
});

describe("Google OAuth HTTP routes", () => {
  it("starts login with a short-lived Lax HttpOnly state cookie and completes the mocked callback", async () => {
    const provider = new MockGoogleOAuthProvider(DEFAULT_PROFILE);
    const { baseUrl, repository, config } = await startGoogleServer({
      provider,
    });

    const start = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
      redirect: "manual",
    });
    expect(start.status).toBe(302);
    const location = start.headers.get("location");
    if (!location) {
      throw new Error("Expected Google authorization redirect location.");
    }
    const authorizationUrl = new URL(location);
    expect(`${authorizationUrl.origin}${authorizationUrl.pathname}`).toBe(
      GOOGLE_AUTHORIZATION_ENDPOINT,
    );
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe(
      "S256",
    );
    expect(authorizationUrl.searchParams.get("response_type")).toBe("code");

    const stateCookieHeader = parseSetCookieHeaders(start).find((header) =>
      header.startsWith(`${config.oauthStateCookieName}=`),
    );
    expect(stateCookieHeader).toBeDefined();
    expect(stateCookieHeader).toMatch(/HttpOnly/i);
    expect(stateCookieHeader).toMatch(/SameSite=Lax/i);
    expect(stateCookieHeader).toMatch(
      /Path=\/api\/v1\/auth\/google(?:;|$)/i,
    );
    expect(stateCookieHeader).toMatch(/Max-Age=600/i);

    const stateCookie =
      parseSetCookies(start)[config.oauthStateCookieName];
    const state = authorizationUrl.searchParams.get("state");
    if (!stateCookie || !state) {
      throw new Error("Expected OAuth state cookie and state parameter.");
    }
    const signedPayload = verifySignedOAuthState(
      stateCookie,
      config,
      Date.now(),
    );
    expect(signedPayload.state).toBe(state);
    expect(signedPayload.mode).toBe("login");
    const expectedChallenge = createHash("sha256")
      .update(signedPayload.codeVerifier, "utf8")
      .digest("base64url");
    expect(authorizationUrl.searchParams.get("code_challenge")).toBe(
      expectedChallenge,
    );

    const missingCookieCallback = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?code=synthetic-code&state=${encodeURIComponent(state)}`,
    );
    expect(missingCookieCallback.status).toBe(400);
    expect(await missingCookieCallback.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_OAUTH_CALLBACK_INVALID" },
    });

    const callback = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?code=synthetic-google-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          cookie: buildCookieHeader({
            [config.oauthStateCookieName]: stateCookie,
          }),
        },
      },
    );
    expect(callback.status).toBe(200);
    const text = await callback.text();
    expect(text).not.toContain("refreshToken");
    const body = JSON.parse(text) as AuthSuccessBody;
    expect(body.data.user).toMatchObject({
      email: "google.patient@example.com",
      role: "patient",
      emailVerified: true,
    });
    expect(body.data.user).not.toHaveProperty("passwordHash");
    expect(body.data).not.toHaveProperty("refreshToken");

    const cookies = parseSetCookies(callback);
    expect(cookies[config.refreshCookieName]).toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
    expect(cookies[config.csrfCookieName]).toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
    const refreshCookieHeader = parseSetCookieHeaders(callback).find((header) =>
      header.startsWith(`${config.refreshCookieName}=`),
    );
    const csrfCookieHeader = parseSetCookieHeaders(callback).find((header) =>
      header.startsWith(`${config.csrfCookieName}=`),
    );
    expect(refreshCookieHeader).toMatch(/HttpOnly/i);
    expect(refreshCookieHeader).toMatch(/SameSite=Lax/i);
    expect(refreshCookieHeader).toMatch(/Path=\/api\/v1\/auth(?:;|$)/i);
    expect(csrfCookieHeader).not.toMatch(/HttpOnly/i);
    expect(csrfCookieHeader).toMatch(/SameSite=Lax/i);
    expect(csrfCookieHeader).toMatch(/Path=\/(?:;|$)/i);
    const clearedStateCookie = parseSetCookieHeaders(callback).find((header) =>
      header.startsWith(`${config.oauthStateCookieName}=`),
    );
    expect(clearedStateCookie).toBeDefined();
    expect(clearedStateCookie).toMatch(
      /Expires=Thu, 01 Jan 1970 00:00:00 GMT/i,
    );

    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]).toEqual({
      code: "synthetic-google-code",
      codeVerifier: signedPayload.codeVerifier,
      redirectUri: config.googleRedirectUri,
    });
    expect(repository.allUsers()).toHaveLength(1);
    expect(repository.allSessions()).toHaveLength(1);
  });

  it("handles Google consent denial by clearing the state cookie", async () => {
    const { baseUrl, config } = await startGoogleServer();
    const start = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
      redirect: "manual",
    });
    expect(start.status).toBe(302);
    const stateCookie =
      parseSetCookies(start)[config.oauthStateCookieName];
    if (!stateCookie) {
      throw new Error("Expected OAuth state cookie.");
    }

    const denial = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?error=access_denied&state=synthetic-state`,
      {
        headers: {
          cookie: buildCookieHeader({
            [config.oauthStateCookieName]: stateCookie,
          }),
        },
      },
    );
    expect(denial.status).toBe(400);
    expect(await denial.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_OAUTH_DENIED" },
    });
    const popupDenial = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?error=access_denied&state=synthetic-state`,
      {
        headers: {
          accept: "text/html",
          cookie: buildCookieHeader({
            [config.oauthStateCookieName]: stateCookie,
          }),
        },
      },
    );
    expect(popupDenial.status).toBe(400);
    const popupHtml = await popupDenial.text();
    expect(popupHtml).toContain('"code":"AUTH_OAUTH_DENIED"');
    expect(popupHtml).not.toContain("access_denied");
    const cleared = parseSetCookieHeaders(denial).find((header) =>
      header.startsWith(`${config.oauthStateCookieName}=`),
    );
    expect(cleared).toBeDefined();
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/i);

    const invalid = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?error=server_error&state=synthetic-state`,
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_OAUTH_CALLBACK_INVALID" },
    });
  });

  it("requires Bearer authentication to start linking, then links the verified matching Google identity", async () => {
    const provider = new MockGoogleOAuthProvider(DEFAULT_PROFILE);
    const { baseUrl, repository, config } = await startGoogleServer({
      provider,
    });

    const registrationResponse = await fetch(
      `${baseUrl}/api/v1/auth/register/patient`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: TEST_CORS_ORIGIN,
        },
        body: JSON.stringify({
          name: "Synthetic Existing Patient",
          email: "google.patient@example.com",
          password: PASSWORD,
        }),
      },
    );
    expect(registrationResponse.status).toBe(201);
    const registration = (await registrationResponse.json()) as AuthSuccessBody;
    const userId = registration.data.user.id;

    const unauthenticated = await fetch(
      `${baseUrl}/api/v1/auth/google/link/start`,
      { method: "POST" },
    );
    expect(unauthenticated.status).toBe(401);
    expect(await unauthenticated.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_REQUIRED" },
    });

    const linkStart = await fetch(
      `${baseUrl}/api/v1/auth/google/link/start`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${registration.data.accessToken}`,
          origin: TEST_CORS_ORIGIN,
        },
      },
    );
    expect(linkStart.status).toBe(200);
    const linkStartBody = (await linkStart.json()) as {
      success: true;
      data: { authorizationUrl: string };
    };
    const authorizationUrl = new URL(
      linkStartBody.data.authorizationUrl,
    );
    const state = authorizationUrl.searchParams.get("state");
    const stateCookie =
      parseSetCookies(linkStart)[config.oauthStateCookieName];
    if (!state || !stateCookie) {
      throw new Error("Expected link state and state cookie.");
    }
    const linkPayload = verifySignedOAuthState(
      stateCookie,
      config,
      Date.now(),
    );
    expect(linkPayload.mode).toBe("link");
    expect(linkPayload.userId).toBe(userId);

    const callback = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?code=link-google-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          cookie: buildCookieHeader({
            [config.oauthStateCookieName]: stateCookie,
          }),
        },
      },
    );
    expect(callback.status).toBe(200);
    const callbackBody = (await callback.json()) as AuthSuccessBody;
    expect(callbackBody.data.user.id).toBe(userId);
    expect(callbackBody.data.user.emailVerified).toBe(true);
    expect(callbackBody.data).not.toHaveProperty("refreshToken");
    expect(callbackBody.data.user).not.toHaveProperty("passwordHash");

    const stored = await repository.findUserById(userId);
    expect(stored?.googleId).toBe(DEFAULT_PROFILE.googleId);
    expect(stored?.emailVerified).toBe(true);
    expect(repository.allUsers()).toHaveLength(1);
  });

  it("redirects with the real default provider when configured and fails closed without configuration", async () => {
    const configuredApp = await startGoogleServer();
    const start = await fetch(
      `${configuredApp.baseUrl}/api/v1/auth/google/start`,
      { redirect: "manual" },
    );
    expect(start.status).toBe(302);
    expect(start.headers.get("location")).toContain(
      GOOGLE_AUTHORIZATION_ENDPOINT,
    );

    const provider = new MockGoogleOAuthProvider(DEFAULT_PROFILE);
    const unconfiguredApp = await startGoogleServer({
      provider,
      config: makeTestAuthConfig({ google: false }),
    });
    const unconfiguredStart = await fetch(
      `${unconfiguredApp.baseUrl}/api/v1/auth/google/start`,
      { redirect: "manual" },
    );
    expect(unconfiguredStart.status).toBe(503);
    expect(await unconfiguredStart.json()).toMatchObject({
      success: false,
      error: { code: "GOOGLE_OAUTH_NOT_CONFIGURED" },
    });
    expect(provider.calls).toHaveLength(0);
  });

  it("returns an HTML popup-completion page for browser callback requests without exposing tokens", async () => {
    const provider = new MockGoogleOAuthProvider(DEFAULT_PROFILE);
    const { baseUrl, config } = await startGoogleServer({ provider });

    const start = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
      redirect: "manual",
      headers: { origin: TEST_CORS_ORIGIN },
    });
    expect(start.status).toBe(302);
    const location = start.headers.get("location");
    if (!location) throw new Error("Expected redirect location.");
    const authorizationUrl = new URL(location);
    const state = authorizationUrl.searchParams.get("state");
    const stateCookie = parseSetCookies(start)[config.oauthStateCookieName];
    if (!state || !stateCookie) throw new Error("Expected OAuth state.");

    const callback = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?code=synthetic-google-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          accept: "text/html",
          cookie: buildCookieHeader({
            [config.oauthStateCookieName]: stateCookie,
          }),
        },
      },
    );

    expect(callback.status).toBe(200);
    expect(callback.headers.get("content-type")).toMatch(/text\/html/i);
    // Scoped only to this HTML completion response so the cross-origin frontend
    // opener (default unsafe-none) can receive postMessage.
    expect(callback.headers.get("cross-origin-opener-policy")).toBe(
      "unsafe-none",
    );
    const html = await callback.text();
    expect(html).toContain("caresync:google-oauth");
    expect(html).toContain("postMessage");
    expect(html).toContain("window.close()");
    expect(html).toContain(JSON.stringify(TEST_CORS_ORIGIN));
    expect(html).not.toContain("\"*\"");
    expect(html).not.toContain("accessToken");
    expect(html).not.toContain("refreshToken");
    expect(html).not.toContain("Bearer ");
    // Message must be posted before the popup closes.
    expect(html.indexOf("postMessage(payload, targetOrigin)")).toBeLessThan(
      html.indexOf("window.close()"),
    );

    const refreshCookieHeader = parseSetCookieHeaders(callback).find((header) =>
      header.startsWith(`${config.refreshCookieName}=`),
    );
    expect(refreshCookieHeader).toMatch(/SameSite=Lax/i);
  });

  it("keeps normal auth cookie SameSite strict and protects refresh after Google callback", async () => {
    const provider = new MockGoogleOAuthProvider(DEFAULT_PROFILE);
    const { baseUrl, config } = await startGoogleServer({ provider });

    // Normal registration/login-style auth response should remain Strict.
    const register = await fetch(`${baseUrl}/api/v1/auth/register/patient`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_CORS_ORIGIN,
      },
      body: JSON.stringify({
        name: "Strict Cookie Patient",
        email: "strict-cookie@example.com",
        password: PASSWORD,
      }),
    });
    expect(register.status).toBe(201);
    const registerRefresh = parseSetCookieHeaders(register).find((header) =>
      header.startsWith(`${config.refreshCookieName}=`),
    );
    const registerCsrf = parseSetCookieHeaders(register).find((header) =>
      header.startsWith(`${config.csrfCookieName}=`),
    );
    expect(registerRefresh).toMatch(/SameSite=Strict/i);
    expect(registerCsrf).toMatch(/SameSite=Strict/i);

    // Complete Google callback (sets scoped Lax cookies for callback response).
    const start = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
      redirect: "manual",
      headers: { origin: TEST_CORS_ORIGIN },
    });
    const location = start.headers.get("location");
    if (!location) throw new Error("Expected redirect location.");
    const state = new URL(location).searchParams.get("state");
    const stateCookie = parseSetCookies(start)[config.oauthStateCookieName];
    if (!state || !stateCookie) throw new Error("Expected OAuth state.");
    const callback = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?code=synthetic-google-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          cookie: buildCookieHeader({
            [config.oauthStateCookieName]: stateCookie,
          }),
        },
      },
    );
    expect(callback.status).toBe(200);
    const callbackCookies = parseSetCookies(callback);

    // Refresh must still require CSRF/origin protections.
    const missingCsrf = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: buildCookieHeader({
          [config.refreshCookieName]: callbackCookies[config.refreshCookieName]!,
          [config.csrfCookieName]: callbackCookies[config.csrfCookieName]!,
        }),
      },
    });
    expect(missingCsrf.status).toBe(403);
    expect(await missingCsrf.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_CSRF_FAILED" },
    });

    const badOrigin = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: "http://evil.example",
        "x-csrf-token": callbackCookies[config.csrfCookieName]!,
        cookie: buildCookieHeader({
          [config.refreshCookieName]: callbackCookies[config.refreshCookieName]!,
          [config.csrfCookieName]: callbackCookies[config.csrfCookieName]!,
        }),
      },
    });
    expect(badOrigin.status).toBe(403);
    expect(await badOrigin.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_ORIGIN_DENIED" },
    });
  });

  it("sets scoped COOP on Google start redirect and keeps global COOP on other responses", async () => {
    const provider = new MockGoogleOAuthProvider(DEFAULT_PROFILE);
    const { baseUrl } = await startGoogleServer({ provider });

    const start = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
      redirect: "manual",
      headers: { origin: TEST_CORS_ORIGIN },
    });
    expect(start.status).toBe(302);
    // Popup start navigation must not inherit global same-origin COOP, or
    // window.opener is severed before the callback can postMessage.
    expect(start.headers.get("cross-origin-opener-policy")).toBe("unsafe-none");

    // Unrelated JSON API response keeps global Helmet COOP.
    const register = await fetch(`${baseUrl}/api/v1/auth/register/patient`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_CORS_ORIGIN,
      },
      body: JSON.stringify({
        name: "COOP Check Patient",
        email: "coop-check@example.com",
        password: PASSWORD,
      }),
    });
    expect(register.status).toBe(201);
    expect(register.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  it("rejects untrusted browser origin and does not embed untrusted referer origin", async () => {
    const provider = new MockGoogleOAuthProvider(DEFAULT_PROFILE);
    const { baseUrl, config } = await startGoogleServer({ provider });

    // CORS blocks untrusted Origin headers before route handling.
    const blocked = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
      redirect: "manual",
      headers: { origin: "https://evil.example" },
    });
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_ORIGIN_DENIED" },
    });

    // A navigation-like request with no Origin but an untrusted Referer must not
    // produce a postMessage target for that referer.
    const start = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
      redirect: "manual",
      headers: { referer: "https://evil.example/login" },
    });
    expect(start.status).toBe(302);
    const location = start.headers.get("location");
    if (!location) throw new Error("Expected redirect location.");
    const state = new URL(location).searchParams.get("state");
    const stateCookie = parseSetCookies(start)[config.oauthStateCookieName];
    if (!state || !stateCookie) throw new Error("Expected OAuth state.");

    const callback = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?code=synthetic-google-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          accept: "text/html",
          cookie: buildCookieHeader({
            [config.oauthStateCookieName]: stateCookie,
          }),
        },
      },
    );

    expect(callback.status).toBe(200);
    const html = await callback.text();
    expect(html).toContain("window.close()");
    expect(html).not.toContain("https://evil.example");
    expect(html).toContain("var targetOrigin = null");
    expect(html).not.toContain("\"*\"");
  });
});
