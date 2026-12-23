import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import type { GoogleOAuthProvider } from "../src/auth/googleOAuth.js";
import { verifyPassword } from "../src/auth/password.js";
import { hashRefreshToken, verifyAccessToken } from "../src/auth/tokens.js";
import type { AuthConfig } from "../src/config/auth.js";
import type { AuthRateLimitOptions } from "../src/middleware/rateLimit.js";
import {
  buildCookieHeader,
  makeTestAuthConfig,
  parseSetCookieHeaders,
  parseSetCookies,
  TEST_CORS_ORIGIN,
} from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const PASSWORD = "Synthetic-Password1!";
const WRONG_PASSWORD = "Synthetic-Password2!";
const openServers: Server[] = [];

interface PublicUserBody {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  emailVerified: boolean;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

interface AuthSuccessBody {
  success: true;
  data: {
    user: PublicUserBody;
    accessToken: string;
    tokenType: string;
    expiresIn: number;
    [key: string]: unknown;
  };
}

interface TestAppOptions {
  config?: AuthConfig;
  repository?: InMemoryAuthRepository;
  googleOAuthProvider?: GoogleOAuthProvider;
  rateLimit?: AuthRateLimitOptions;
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

async function startTestApp(options: TestAppOptions = {}) {
  const repository = options.repository ?? new InMemoryAuthRepository();
  const config = options.config ?? makeTestAuthConfig();
  const app = createApp({
    repository,
    config,
    authRateLimit: options.rateLimit ?? { limit: 1000, windowMs: 60_000 },
    ...(options.googleOAuthProvider
      ? { googleOAuthProvider: options.googleOAuthProvider }
      : {}),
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

async function postJson(
  baseUrl: string,
  path: string,
  payload: unknown,
  headers: Record<string, string> = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  const body =
    text.length > 0 ? (JSON.parse(text) as unknown) : undefined;
  return { response, body, text };
}

async function patchJson(
  baseUrl: string,
  path: string,
  payload: unknown,
  token?: string,
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  const body =
    text.length > 0 ? (JSON.parse(text) as unknown) : undefined;
  return { response, body, text };
}

async function registerPatientHttp(
  baseUrl: string,
  email = "http.patient@example.com",
) {
  const result = await postJson(
    baseUrl,
    "/api/v1/auth/register/patient",
    {
      name: "Synthetic Patient",
      email,
      password: PASSWORD,
    },
    { origin: TEST_CORS_ORIGIN },
  );
  expect(result.response.status).toBe(201);
  return {
    ...result,
    auth: result.body as AuthSuccessBody,
    cookies: parseSetCookies(result.response),
  };
}

function cookieHeader(
  cookies: Readonly<Record<string, string>>,
): string {
  return buildCookieHeader(cookies);
}

describe("HTTP security middleware", () => {
  it("applies Helmet headers and allowlisted credentialed CORS", async () => {
    const { baseUrl } = await startTestApp();

    const allowed = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { origin: TEST_CORS_ORIGIN },
    });
    // Readiness is degraded without a database connection; Helmet and CORS
    // headers are asserted independently of the health status.
    expect(allowed.status).toBe(503);
    expect(allowed.headers.get("x-powered-by")).toBeNull();
    expect(allowed.headers.get("x-content-type-options")).toBe("nosniff");
    expect(allowed.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(allowed.headers.get("referrer-policy")).toBe("no-referrer");
    expect(allowed.headers.get("content-security-policy")).toContain(
      "default-src 'self'",
    );
    expect(allowed.headers.get("access-control-allow-origin")).toBe(
      TEST_CORS_ORIGIN,
    );
    expect(allowed.headers.get("access-control-allow-credentials")).toBe(
      "true",
    );

    const disallowed = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { origin: "https://evil.example" },
    });
    expect(disallowed.status).toBe(403);
    expect(await disallowed.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_ORIGIN_DENIED" },
    });
    expect(disallowed.headers.get("access-control-allow-origin")).toBeNull();

    const preflight = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "OPTIONS",
      headers: {
        origin: TEST_CORS_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(
      TEST_CORS_ORIGIN,
    );
    expect(preflight.headers.get("access-control-allow-credentials")).toBe(
      "true",
    );
  });

  it("rate limits authentication attempts with the standard error envelope", async () => {
    const { baseUrl } = await startTestApp({
      rateLimit: { limit: 2, windowMs: 60_000 },
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const failed = await postJson(baseUrl, "/api/v1/auth/login", {
        email: "missing@example.com",
        password: PASSWORD,
      });
      expect(failed.response.status).toBe(401);
    }

    const limited = await postJson(baseUrl, "/api/v1/auth/login", {
      email: "missing@example.com",
      password: PASSWORD,
    });
    expect(limited.response.status).toBe(429);
    expect(limited.body).toEqual({
      success: false,
      error: {
        code: "AUTH_RATE_LIMITED",
        message:
          "Too many authentication attempts. Please try again later.",
      },
    });

    const limitedRegistration = await postJson(
      baseUrl,
      "/api/v1/auth/register/patient",
      {
        name: "Synthetic Patient",
        email: "rate-limited@example.com",
        password: PASSWORD,
      },
    );
    expect(limitedRegistration.response.status).toBe(429);
  });
});

describe("registration HTTP endpoints", () => {
  it("registers a patient with secure cookies and never exposes refresh tokens or password hashes in the body", async () => {
    const { baseUrl, repository, config } = await startTestApp();
    const result = await postJson(
      baseUrl,
      "/api/v1/auth/register/patient",
      {
        name: "  Synthetic Patient  ",
        email: " Patient@Example.com ",
        password: PASSWORD,
      },
      { origin: TEST_CORS_ORIGIN },
    );

    expect(result.response.status).toBe(201);
    const body = result.body as AuthSuccessBody;
    expect(body.success).toBe(true);
    expect(body.data.user).toMatchObject({
      name: "Synthetic Patient",
      email: "patient@example.com",
      role: "patient",
      status: "active",
      emailVerified: false,
    });
    expect(body.data.user).not.toHaveProperty("passwordHash");
    expect(body.data).not.toHaveProperty("refreshToken");
    expect(body.data.tokenType).toBe("Bearer");
    expect(body.data.expiresIn).toBe(config.accessTokenTtlSeconds);
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
    expect(JSON.stringify(body)).not.toContain("refreshToken");

    const cookies = parseSetCookies(result.response);
    const rawRefreshToken = cookies[config.refreshCookieName];
    const csrfToken = cookies[config.csrfCookieName];
    if (!rawRefreshToken || !csrfToken) {
      throw new Error("Expected refresh and CSRF cookies to be set.");
    }
    expect(rawRefreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.text).not.toContain(rawRefreshToken);

    const setCookieHeaders = parseSetCookieHeaders(result.response);
    const refreshCookieHeader = setCookieHeaders.find((header) =>
      header.startsWith(`${config.refreshCookieName}=`),
    );
    const csrfCookieHeader = setCookieHeaders.find((header) =>
      header.startsWith(`${config.csrfCookieName}=`),
    );
    expect(refreshCookieHeader).toBeDefined();
    expect(refreshCookieHeader).toMatch(/HttpOnly/i);
    expect(refreshCookieHeader).toMatch(/SameSite=Strict/i);
    expect(refreshCookieHeader).toMatch(/Path=\/api\/v1\/auth(?:;|$)/i);
    expect(refreshCookieHeader).toMatch(/Max-Age=604800/i);
    expect(csrfCookieHeader).toBeDefined();
    expect(csrfCookieHeader).not.toMatch(/HttpOnly/i);
    expect(csrfCookieHeader).toMatch(/SameSite=Strict/i);
    // Readable from any client page for the double-submit header.
    expect(csrfCookieHeader).toMatch(/Path=\/(?:;|$)/i);

    const stored = await repository.findUserByEmail(body.data.user.email, {
      includePasswordHash: true,
    });
    expect(stored?.passwordHash?.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(stored?.passwordHash, PASSWORD)).toBe(true);

    const sessions = repository.allSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.tokenHash).toBe(hashRefreshToken(rawRefreshToken));
    expect(JSON.stringify(sessions)).not.toContain(rawRefreshToken);

    expect(
      verifyAccessToken(body.data.accessToken, config),
    ).toEqual({
      userId: body.data.user.id,
      role: "patient",
    });

    const me = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${body.data.accessToken}` },
    });
    expect(me.status).toBe(200);
    const meBody = (await me.json()) as AuthSuccessBody;
    expect(meBody.data.user.email).toBe("patient@example.com");
    expect(meBody.data.user).not.toHaveProperty("passwordHash");
  });

  it("rejects admin role injection, weak passwords, duplicate accounts, and public admin registration", async () => {
    const { baseUrl, repository } = await startTestApp();

    const injectedPatient = await postJson(
      baseUrl,
      "/api/v1/auth/register/patient",
      {
        name: "Synthetic Patient",
        email: "injected@example.com",
        password: PASSWORD,
        role: "admin",
      },
    );
    expect(injectedPatient.response.status).toBe(400);
    expect(injectedPatient.body).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR" },
    });

    const injectedOperator = await postJson(
      baseUrl,
      "/api/v1/auth/register/operator",
      {
        name: "Synthetic Operator",
        email: "injected-operator@example.com",
        password: PASSWORD,
        licenseNumber: "SYNTHETIC-LIC-ROLE",
        departmentId: new Types.ObjectId().toHexString(),
        clinicIds: [],
        role: "admin",
      },
    );
    expect(injectedOperator.response.status).toBe(400);

    const weakPassword = "weak-value!";
    const weak = await postJson(
      baseUrl,
      "/api/v1/auth/register/patient",
      {
        name: "Synthetic Patient",
        email: "weak@example.com",
        password: weakPassword,
      },
    );
    expect(weak.response.status).toBe(400);
    expect(weak.body).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR" },
    });
    expect(weak.text).not.toContain(weakPassword);

    expect(repository.allUsers()).toHaveLength(0);
    expect(repository.allSessions()).toHaveLength(0);

    const patient = await registerPatientHttp(
      baseUrl,
      "duplicate-http@example.com",
    );
    const duplicate = await postJson(
      baseUrl,
      "/api/v1/auth/register/patient",
      {
        name: "Synthetic Duplicate",
        email: "  DUPLICATE-HTTP@example.com ",
        password: PASSWORD,
      },
    );
    expect(duplicate.response.status).toBe(409);
    expect(duplicate.body).toMatchObject({
      success: false,
      error: { code: "AUTH_EMAIL_ALREADY_REGISTERED" },
    });
    expect(repository.allUsers()).toHaveLength(1);
    expect(repository.allSessions()).toHaveLength(1);
    expect(patient.auth.data.user.role).toBe("patient");

    const departmentId = repository.addDepartment({
      name: "Cardiology",
    });
    const clinicIds = [new Types.ObjectId().toHexString()];
    const operator = await postJson(
      baseUrl,
      "/api/v1/auth/register/operator",
      {
        name: "Synthetic Operator",
        email: "operator-http@example.com",
        password: PASSWORD,
        licenseNumber: "SYNTHETIC-LIC-HTTP",
        departmentId,
        clinicIds,
      },
      { origin: TEST_CORS_ORIGIN },
    );
    expect(operator.response.status).toBe(201);
    const operatorBody = operator.body as AuthSuccessBody;
    expect(operatorBody.data.user.role).toBe("operator");
    expect(operatorBody.data.user).not.toHaveProperty("passwordHash");
    expect(operatorBody.data).not.toHaveProperty("refreshToken");
    expect(
      repository.operatorProfileFor(operatorBody.data.user.id),
    ).toEqual({
      userId: operatorBody.data.user.id,
      licenseNumber: "SYNTHETIC-LIC-HTTP",
      departmentId,
      clinicIds,
      verificationStatus: "pending",
      verificationSubmittedAt: expect.any(Date),
    });

    const missingDepartment = await postJson(
      baseUrl,
      "/api/v1/auth/register/operator",
      {
        name: "Synthetic Operator Missing Department",
        email: "operator-missing-department@example.com",
        password: PASSWORD,
        licenseNumber: "SYNTHETIC-LIC-MISSING-DEPT",
        departmentId: new Types.ObjectId().toHexString(),
        clinicIds: [],
      },
      { origin: TEST_CORS_ORIGIN },
    );
    expect(missingDepartment.response.status).toBe(400);
    expect(missingDepartment.body).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR" },
    });
    expect(repository.allUsers()).toHaveLength(2);
    expect(repository.allSessions()).toHaveLength(2);

    const publicAdmin = await postJson(
      baseUrl,
      "/api/v1/auth/register/admin",
      {
        name: "Synthetic Admin",
        email: "public-admin@example.com",
        password: PASSWORD,
      },
    );
    expect(publicAdmin.response.status).toBe(404);
    expect(publicAdmin.body).toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
    expect(repository.allUsers().every((user) => user.role !== "admin")).toBe(
      true,
    );
  });
});

describe("login HTTP endpoint", () => {
  it("logs in with normalized email and returns the same error for unknown email and wrong password", async () => {
    const { baseUrl, repository, config } = await startTestApp();
    const registration = await registerPatientHttp(
      baseUrl,
      "login-http@example.com",
    );

    const login = await postJson(baseUrl, "/api/v1/auth/login", {
      email: "  LOGIN-HTTP@Example.com ",
      password: PASSWORD,
    });
    expect(login.response.status).toBe(200);
    const loginBody = login.body as AuthSuccessBody;
    expect(loginBody.data.user.id).toBe(registration.auth.data.user.id);
    expect(loginBody.data).not.toHaveProperty("refreshToken");
    expect(loginBody.data.user).not.toHaveProperty("passwordHash");
    expect(connectSetCookies(login.response, config)).toBe(true);
    expect(repository.allSessions()).toHaveLength(2);

    const unknown = await postJson(baseUrl, "/api/v1/auth/login", {
      email: "missing-http@example.com",
      password: PASSWORD,
    });
    const wrong = await postJson(baseUrl, "/api/v1/auth/login", {
      email: "login-http@example.com",
      password: WRONG_PASSWORD,
    });
    expect(unknown.response.status).toBe(401);
    expect(wrong.response.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
    expect(unknown.body).toEqual({
      success: false,
      error: {
        code: "AUTH_INVALID_CREDENTIALS",
        message: "Invalid email or password.",
      },
    });
    expect(repository.allSessions()).toHaveLength(2);

    repository.setUserStatus(registration.auth.data.user.id, "suspended");
    const suspendedCorrect = await postJson(baseUrl, "/api/v1/auth/login", {
      email: "login-http@example.com",
      password: PASSWORD,
    });
    expect(suspendedCorrect.response.status).toBe(403);
    expect(suspendedCorrect.body).toMatchObject({
      success: false,
      error: { code: "AUTH_ACCOUNT_SUSPENDED" },
    });

    const suspendedWrong = await postJson(baseUrl, "/api/v1/auth/login", {
      email: "login-http@example.com",
      password: WRONG_PASSWORD,
    });
    expect(suspendedWrong.response.status).toBe(401);
    expect(suspendedWrong.body).toMatchObject({
      success: false,
      error: { code: "AUTH_INVALID_CREDENTIALS" },
    });
  });
});

function connectSetCookies(
  response: Response,
  config: AuthConfig,
): boolean {
  const cookies = parseSetCookies(response);
  return Boolean(
    cookies[config.refreshCookieName] && cookies[config.csrfCookieName],
  );
}

describe("refresh, CSRF, and origin protection", () => {
  it("requires trusted Origin and matching CSRF before rotating refresh tokens", async () => {
    const { baseUrl, repository, config } = await startTestApp();
    const registration = await registerPatientHttp(
      baseUrl,
      "refresh-http@example.com",
    );
    const oldCookies = registration.cookies;
    const oldRefresh = oldCookies[config.refreshCookieName];
    const oldCsrf = oldCookies[config.csrfCookieName];
    if (!oldRefresh || !oldCsrf) {
      throw new Error("Expected auth cookies after registration.");
    }

    const wrongCsrf = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader(oldCookies),
        "x-csrf-token": "wrong-csrf-value",
      },
    });
    expect(wrongCsrf.status).toBe(403);
    expect(await wrongCsrf.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_CSRF_FAILED" },
    });

    const missingCsrf = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader(oldCookies),
      },
    });
    expect(missingCsrf.status).toBe(403);
    expect(await missingCsrf.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_CSRF_FAILED" },
    });

    const missingOrigin = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        cookie: cookieHeader(oldCookies),
        "x-csrf-token": oldCsrf,
      },
    });
    expect(missingOrigin.status).toBe(403);
    expect(await missingOrigin.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_ORIGIN_DENIED" },
    });

    const untrustedOrigin = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        cookie: cookieHeader(oldCookies),
        "x-csrf-token": oldCsrf,
      },
    });
    expect(untrustedOrigin.status).toBe(403);
    expect(await untrustedOrigin.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_ORIGIN_DENIED" },
    });

    const missingRefresh = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader({
          [config.csrfCookieName]: oldCsrf,
        }),
        "x-csrf-token": oldCsrf,
      },
    });
    expect(missingRefresh.status).toBe(401);
    expect(await missingRefresh.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_INVALID_REFRESH_TOKEN" },
    });

    // None of the rejected requests rotated or revoked the session.
    expect(repository.allSessions()).toHaveLength(1);
    expect(repository.allSessions()[0]?.revokedAt).toBeUndefined();

    const rotated = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader(oldCookies),
        "x-csrf-token": oldCsrf,
      },
    });
    expect(rotated.status).toBe(200);
    const rotatedBody = (await rotated.json()) as AuthSuccessBody;
    expect(rotatedBody.data.user.id).toBe(registration.auth.data.user.id);
    expect(rotatedBody.data).not.toHaveProperty("refreshToken");

    const newCookies = parseSetCookies(rotated);
    const newRefresh = newCookies[config.refreshCookieName];
    const newCsrf = newCookies[config.csrfCookieName];
    if (!newRefresh || !newCsrf) {
      throw new Error("Expected rotated auth cookies.");
    }
    expect(newRefresh).not.toBe(oldRefresh);
    expect(newCsrf).not.toBe(oldCsrf);

    const sessions = repository.allSessions();
    expect(sessions).toHaveLength(2);
    const oldSession = sessions.find(
      (session) => session.tokenHash === hashRefreshToken(oldRefresh),
    );
    const newSession = sessions.find(
      (session) => session.tokenHash === hashRefreshToken(newRefresh),
    );
    expect(oldSession?.revokedAt).toBeDefined();
    expect(oldSession?.replacedBySessionId).toBe(newSession?.id);
    expect(newSession?.revokedAt).toBeUndefined();
    expect(JSON.stringify(sessions)).not.toContain(oldRefresh);
    expect(JSON.stringify(sessions)).not.toContain(newRefresh);

    const me = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: {
        authorization: `Bearer ${rotatedBody.data.accessToken}`,
      },
    });
    expect(me.status).toBe(200);

    // Replaying the rotated old token detects reuse and revokes the family.
    const oldReplay = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader(oldCookies),
        "x-csrf-token": oldCsrf,
      },
    });
    expect(oldReplay.status).toBe(401);
    expect(await oldReplay.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_REFRESH_REUSED" },
    });

    const newAfterReuse = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader(newCookies),
        "x-csrf-token": newCsrf,
      },
    });
    expect(newAfterReuse.status).toBe(401);
    expect(await newAfterReuse.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_REFRESH_REUSED" },
    });
    expect(repository.allSessions()).toHaveLength(2);
  });

  it("logs out only with valid Origin and CSRF, clears cookies, and revokes the session", async () => {
    const { baseUrl, repository, config } = await startTestApp();
    const registration = await registerPatientHttp(
      baseUrl,
      "logout-http@example.com",
    );
    const cookies = registration.cookies;
    const refreshToken = cookies[config.refreshCookieName];
    const csrfToken = cookies[config.csrfCookieName];
    if (!refreshToken || !csrfToken) {
      throw new Error("Expected auth cookies after registration.");
    }

    const rejected = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader(cookies),
      },
    });
    expect(rejected.status).toBe(403);
    expect(repository.allSessions()[0]?.revokedAt).toBeUndefined();

    const logout = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader(cookies),
        "x-csrf-token": csrfToken,
      },
    });
    expect(logout.status).toBe(204);
    expect(await logout.text()).toBe("");

    const clearHeaders = parseSetCookieHeaders(logout);
    const clearRefresh = clearHeaders.find((header) =>
      header.startsWith(`${config.refreshCookieName}=`),
    );
    const clearCsrf = clearHeaders.find((header) =>
      header.startsWith(`${config.csrfCookieName}=`),
    );
    expect(clearRefresh).toBeDefined();
    expect(clearRefresh).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/i);
    expect(clearRefresh).toMatch(/HttpOnly/i);
    expect(clearRefresh).toMatch(/SameSite=Strict/i);
    expect(clearRefresh).toMatch(/Path=\/api\/v1\/auth(?:;|$)/i);
    expect(clearCsrf).toBeDefined();
    expect(clearCsrf).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/i);
    expect(clearCsrf).toMatch(/Path=\/(?:;|$)/i);
    expect(parseSetCookies(logout)[config.refreshCookieName]).toBe("");

    expect(repository.allSessions()[0]?.revokedAt).toBeDefined();

    const refreshAfterLogout = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader(cookies),
        "x-csrf-token": csrfToken,
      },
    });
    expect(refreshAfterLogout.status).toBe(401);
    expect(await refreshAfterLogout.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_REFRESH_REUSED" },
    });

    // Logout remains idempotent for an already-revoked session.
    const repeatLogout = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: {
        origin: TEST_CORS_ORIGIN,
        cookie: cookieHeader(cookies),
        "x-csrf-token": csrfToken,
      },
    });
    expect(repeatLogout.status).toBe(204);
  });
});

describe("current-user endpoint and token enforcement", () => {
  it("enforces 401/403 semantics and rejects stale privileges after role or status changes", async () => {
    const { baseUrl, repository } = await startTestApp();
    const registration = await registerPatientHttp(
      baseUrl,
      "me-http@example.com",
    );
    const { accessToken, user } = registration.auth.data;

    const missing = await fetch(`${baseUrl}/api/v1/auth/me`);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_REQUIRED" },
    });

    const malformed = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer not-a-token` },
    });
    expect(malformed.status).toBe(401);
    expect(await malformed.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_INVALID_TOKEN" },
    });

    const me = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(me.status).toBe(200);
    expect(me.headers.get("cache-control")).toBe("no-store");
    const meBody = (await me.json()) as AuthSuccessBody;
    expect(meBody.data.user.id).toBe(user.id);
    expect(meBody.data.user).not.toHaveProperty("passwordHash");

    repository.setUserStatus(user.id, "suspended");
    const suspended = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(suspended.status).toBe(403);
    expect(await suspended.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_ACCOUNT_SUSPENDED" },
    });

    repository.setUserStatus(user.id, "active");
    repository.setUserRole(user.id, "operator");
    const staleRole = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(staleRole.status).toBe(401);
    expect(await staleRole.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_INVALID_TOKEN" },
    });

    const relogin = await postJson(baseUrl, "/api/v1/auth/login", {
      email: "me-http@example.com",
      password: PASSWORD,
    });
    expect(relogin.response.status).toBe(200);
    const reloginBody = relogin.body as AuthSuccessBody;
    expect(reloginBody.data.user.role).toBe("operator");

    const meAfterRoleChange = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: {
        authorization: `Bearer ${reloginBody.data.accessToken}`,
      },
    });
    expect(meAfterRoleChange.status).toBe(200);
    const updatedBody = (await meAfterRoleChange.json()) as AuthSuccessBody;
    expect(updatedBody.data.user.role).toBe("operator");
  });
});

describe("profile update HTTP endpoint", () => {
  it("requires authentication", async () => {
    const { baseUrl } = await startTestApp();
    const result = await patchJson(baseUrl, "/api/v1/auth/me", { bio: "x" });
    expect(result.response.status).toBe(401);
    expect(result.body).toMatchObject({
      success: false,
      error: { code: "AUTH_REQUIRED" },
    });

    const malformed = await fetch(`${baseUrl}/api/v1/auth/me`, {
      method: "PATCH",
      headers: {
        authorization: "Bearer not-a-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ bio: "x" }),
    });
    expect(malformed.status).toBe(401);
    expect(await malformed.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_INVALID_TOKEN" },
    });
  });

  it("updates the authenticated user's profile and reflects it on GET /me", async () => {
    const { baseUrl } = await startTestApp();
    const registration = await registerPatientHttp(
      baseUrl,
      "profile-update@example.com",
    );
    const { accessToken, user } = registration.auth.data;

    const result = await patchJson(
      baseUrl,
      "/api/v1/auth/me",
      {
        name: "  Updated Name  ",
        phone: "+880 1700-000000",
        bio: "  Updated bio  ",
        avatarUrl: "https://images.example.test/avatar.png",
      },
      accessToken,
    );
    expect(result.response.status).toBe(200);
    const body = result.body as {
      success: true;
      data: { user: PublicUserBody };
    };
    expect(body.data.user).toMatchObject({
      id: user.id,
      name: "Updated Name",
      phone: "+880 1700-000000",
      bio: "Updated bio",
      avatarUrl: "https://images.example.test/avatar.png",
    });
    expect(result.text).not.toContain("passwordHash");
    expect(result.text).not.toContain("refreshToken");

    const me = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const meBody = (await me.json()) as AuthSuccessBody;
    expect(meBody.data.user).toMatchObject({
      name: "Updated Name",
      phone: "+880 1700-000000",
      bio: "Updated bio",
      avatarUrl: "https://images.example.test/avatar.png",
    });
  });

  it("clears optional fields with explicit null", async () => {
    const { baseUrl } = await startTestApp();
    const registration = await registerPatientHttp(
      baseUrl,
      "profile-clear@example.com",
    );
    const { accessToken } = registration.auth.data;
    await patchJson(
      baseUrl,
      "/api/v1/auth/me",
      {
        phone: "+8801700000000",
        bio: "Temporary",
        avatarUrl: "https://images.example.test/avatar.png",
      },
      accessToken,
    );

    const cleared = await patchJson(
      baseUrl,
      "/api/v1/auth/me",
      { phone: null, bio: null, avatarUrl: null },
      accessToken,
    );
    expect(cleared.response.status).toBe(200);
    const body = cleared.body as {
      success: true;
      data: { user: PublicUserBody };
    };
    expect(body.data.user).not.toHaveProperty("phone");
    expect(body.data.user).not.toHaveProperty("bio");
    expect(body.data.user).not.toHaveProperty("avatarUrl");
  });

  it("rejects invalid values and mass-assignment fields without echoing input", async () => {
    const { baseUrl, repository } = await startTestApp();
    const registration = await registerPatientHttp(
      baseUrl,
      "profile-invalid@example.com",
    );
    const { accessToken, user } = registration.auth.data;
    const before = repository.userById(user.id);

    for (const payload of [
      {},
      { phone: "not-a-phone" },
      { bio: "x".repeat(1001) },
      { avatarUrl: "javascript:alert(1)" },
      { avatarUrl: "https://user:secret@images.example.test/avatar.png" },
      { role: "admin" },
      { status: "suspended" },
      { email: "attacker@example.com" },
      { userId: new Types.ObjectId().toHexString() },
      { passwordHash: "injected-hash" },
      { verificationStatus: "verified" },
    ]) {
      const result = await patchJson(
        baseUrl,
        "/api/v1/auth/me",
        payload,
        accessToken,
      );
      expect(result.response.status).toBe(400);
      expect(result.body).toMatchObject({
        success: false,
        error: { code: "VALIDATION_ERROR" },
      });
      expect(result.text).not.toContain("attacker@example.com");
      expect(result.text).not.toContain("injected-hash");
      expect(result.text).not.toContain("secret");
    }

    expect(repository.userById(user.id)).toEqual(before);
    expect(repository.userById(user.id)?.role).toBe("patient");
    expect(repository.userById(user.id)?.status).toBe("active");
  });

  it("cannot modify another user's profile", async () => {
    const { baseUrl, repository } = await startTestApp();
    const first = await registerPatientHttp(baseUrl, "profile-first@example.com");
    const second = await registerPatientHttp(
      baseUrl,
      "profile-second@example.com",
    );
    const secondBefore = repository.userById(second.auth.data.user.id);

    const result = await patchJson(
      baseUrl,
      "/api/v1/auth/me",
      { bio: "Only mine", userId: second.auth.data.user.id },
      first.auth.data.accessToken,
    );
    expect(result.response.status).toBe(400);
    expect(result.body).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR" },
    });
    expect(repository.userById(second.auth.data.user.id)).toEqual(
      secondBefore,
    );

    const own = await patchJson(
      baseUrl,
      "/api/v1/auth/me",
      { bio: "Only mine" },
      first.auth.data.accessToken,
    );
    expect(own.response.status).toBe(200);
    expect(
      repository.userById(first.auth.data.user.id)?.bio,
    ).toBe("Only mine");
    expect(repository.userById(second.auth.data.user.id)?.bio).toBeUndefined();
  });
});
