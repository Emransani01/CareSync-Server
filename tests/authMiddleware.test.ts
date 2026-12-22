import type { Server } from "node:http";

import express from "express";
import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { AuthService } from "../src/auth/authService.js";
import { createAuthenticateMiddleware } from "../src/middleware/authenticate.js";
import { requireOwnership, requireRole } from "../src/middleware/authorize.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { notFound } from "../src/middleware/notFound.js";
import { AppError } from "../src/utils/appError.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const PASSWORD = "Synthetic-Password1!";
const openServers: Server[] = [];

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

async function startProtectedApp() {
  const now = new Date("2026-03-01T10:00:00.000Z");
  const repository = new InMemoryAuthRepository(() => now);
  const config = makeTestAuthConfig();
  const authService = new AuthService({
    repository,
    config,
    now: () => now,
  });
  const authenticate = createAuthenticateMiddleware({
    authService,
    config,
  });

  const app = express();
  app.get("/protected", authenticate, (request, response) => {
    response.status(200).json({
      success: true,
      data: {
        userId: request.auth?.userId,
        role: request.auth?.role,
      },
    });
  });
  app.get(
    "/admin-only",
    authenticate,
    requireRole("admin"),
    (_request, response) => {
      response.status(200).json({ success: true, data: { scope: "admin" } });
    },
  );
  app.get(
    "/operator-area",
    authenticate,
    requireRole("operator", "admin"),
    (_request, response) => {
      response.status(200).json({ success: true, data: { scope: "operator" } });
    },
  );
  app.get(
    "/records/:id",
    authenticate,
    requireOwnership((request) => {
      const id = request.params.id;
      if (!id || id === "missing-record") {
        throw new AppError(
          404,
          "RESOURCE_NOT_FOUND",
          "The requested resource was not found.",
        );
      }
      return id;
    }),
    (_request, response) => {
      response.status(200).json({ success: true, data: { record: "visible" } });
    },
  );
  app.use(notFound);
  app.use(errorHandler);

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
    authService,
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  accessToken?: string,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: accessToken
      ? { authorization: `Bearer ${accessToken}` }
      : undefined,
  });
  return {
    status: response.status,
    body: (await response.json()) as unknown,
  };
}

describe("authentication middleware", () => {
  it("returns 401 for missing, malformed, tampered, or invalid Bearer tokens", async () => {
    const { baseUrl, authService } = await startProtectedApp();
    const registration = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "middleware@example.com",
      password: PASSWORD,
    });
    const tampered = `${registration.accessToken.slice(0, -2)}xx`;

    const missing = await requestJson(baseUrl, "/protected");
    expect(missing.status).toBe(401);
    expect(missing.body).toMatchObject({
      success: false,
      error: { code: "AUTH_REQUIRED" },
    });

    for (const authorization of [
      "Basic abc",
      "Bearer",
      "Bearer   ",
      "Bearer not-a-jwt",
      `Bearer ${tampered}`,
    ]) {
      const response = await fetch(`${baseUrl}/protected`, {
        headers: { authorization },
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        success: false,
        error: { code: "AUTH_INVALID_TOKEN" },
      });
    }

    const valid = await requestJson(
      baseUrl,
      "/protected",
      registration.accessToken,
    );
    expect(valid.status).toBe(200);
    expect(valid.body).toEqual({
      success: true,
      data: {
        userId: registration.user.id,
        role: "patient",
      },
    });
  });

  it("rejects suspended users with 403, deleted users with 401, and stale role claims with 401", async () => {
    const { baseUrl, repository, authService } = await startProtectedApp();
    const registration = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "status@example.com",
      password: PASSWORD,
    });

    repository.setUserStatus(registration.user.id, "suspended");
    const suspended = await requestJson(
      baseUrl,
      "/protected",
      registration.accessToken,
    );
    expect(suspended.status).toBe(403);
    expect(suspended.body).toMatchObject({
      success: false,
      error: { code: "AUTH_ACCOUNT_SUSPENDED" },
    });

    repository.setUserStatus(registration.user.id, "active");
    repository.setUserRole(registration.user.id, "operator");
    const staleRole = await requestJson(
      baseUrl,
      "/protected",
      registration.accessToken,
    );
    expect(staleRole.status).toBe(401);
    expect(staleRole.body).toMatchObject({
      success: false,
      error: { code: "AUTH_INVALID_TOKEN" },
    });

    repository.setUserRole(registration.user.id, "patient");
    await repository.deleteUserById(registration.user.id);
    const deleted = await requestJson(
      baseUrl,
      "/protected",
      registration.accessToken,
    );
    expect(deleted.status).toBe(401);
    expect(deleted.body).toMatchObject({
      success: false,
      error: { code: "AUTH_INVALID_TOKEN" },
    });
  });
});

describe("role-based authorization", () => {
  it("returns 403 for insufficient roles and allows only authorized roles", async () => {
    const { baseUrl, repository, authService } = await startProtectedApp();
    const patient = await authService.registerPatient({
      name: "Synthetic Patient",
      email: "rbac-patient@example.com",
      password: PASSWORD,
    });
    const operator = await authService.registerOperator({
      name: "Synthetic Operator",
      email: "rbac-operator@example.com",
      password: PASSWORD,
      licenseNumber: "SYNTHETIC-LIC-RBAC",
      departmentId: new Types.ObjectId().toHexString(),
      clinicIds: [],
    });
    const adminRecord = await repository.createUser({
      name: "Synthetic Admin",
      email: "rbac-admin@example.com",
      role: "admin",
      status: "active",
      emailVerified: false,
    });
    const admin = await authService.issueSessionForUser(adminRecord);

    const patientAdmin = await requestJson(
      baseUrl,
      "/admin-only",
      patient.accessToken,
    );
    expect(patientAdmin.status).toBe(403);
    expect(patientAdmin.body).toEqual({
      success: false,
      error: {
        code: "AUTH_FORBIDDEN",
        message: "You do not have permission to access this resource.",
      },
    });

    const patientOperator = await requestJson(
      baseUrl,
      "/operator-area",
      patient.accessToken,
    );
    expect(patientOperator.status).toBe(403);

    const operatorAllowed = await requestJson(
      baseUrl,
      "/operator-area",
      operator.accessToken,
    );
    expect(operatorAllowed.status).toBe(200);

    const operatorAdmin = await requestJson(
      baseUrl,
      "/admin-only",
      operator.accessToken,
    );
    expect(operatorAdmin.status).toBe(403);

    const adminAllowed = await requestJson(
      baseUrl,
      "/admin-only",
      admin.accessToken,
    );
    expect(adminAllowed.status).toBe(200);

    const adminOperator = await requestJson(
      baseUrl,
      "/operator-area",
      admin.accessToken,
    );
    expect(adminOperator.status).toBe(200);

    const unauthenticated = await requestJson(baseUrl, "/admin-only");
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body).toMatchObject({
      success: false,
      error: { code: "AUTH_REQUIRED" },
    });
  });
});

describe("ownership authorization", () => {
  it("returns 200 for the owner and an indistinguishable 404 for non-owners or missing records", async () => {
    const { baseUrl, authService } = await startProtectedApp();
    const owner = await authService.registerPatient({
      name: "Synthetic Owner",
      email: "owner@example.com",
      password: PASSWORD,
    });
    const other = await authService.registerPatient({
      name: "Synthetic Other",
      email: "other@example.com",
      password: PASSWORD,
    });

    const ownerResult = await requestJson(
      baseUrl,
      `/records/${owner.user.id}`,
      owner.accessToken,
    );
    expect(ownerResult.status).toBe(200);

    const otherResult = await requestJson(
      baseUrl,
      `/records/${other.user.id}`,
      owner.accessToken,
    );
    const missingResult = await requestJson(
      baseUrl,
      "/records/missing-record",
      owner.accessToken,
    );

    expect(otherResult.status).toBe(404);
    expect(missingResult.status).toBe(404);
    expect(otherResult.body).toEqual(missingResult.body);
    expect(otherResult.body).toEqual({
      success: false,
      error: {
        code: "RESOURCE_NOT_FOUND",
        message: "The requested resource was not found.",
      },
    });

    const unauthenticated = await requestJson(
      baseUrl,
      `/records/${owner.user.id}`,
    );
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body).toMatchObject({
      success: false,
      error: { code: "AUTH_REQUIRED" },
    });
  });
});
