import { describe, expect, it } from "vitest";

import { Types } from "mongoose";

import { AccountAdminService } from "../src/accounts/accountAdminService.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { AppError } from "../src/utils/appError.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAccountAdminRepository } from "./helpers/inMemoryAccountAdminRepository.js";
import { InMemoryAuditLogRepository } from "./helpers/inMemoryAuditLogRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const config: AuthConfig = makeTestAuthConfig();
const BASE = new Date("2026-09-04T06:00:00.000Z");
const ADMIN_ACTOR = { actorId: "64e000000000000000000099", actorRole: "admin" as const };

function makeHarness() {
  let tick = 0;
  const now = () => new Date(BASE.getTime() + tick++ * 1000);
  const authRepository = new InMemoryAuthRepository(now);
  const auditRepository = new InMemoryAuditLogRepository(now);
  const accountRepository = new InMemoryAccountAdminRepository(
    authRepository,
    auditRepository,
    now,
  );
  const authService = new AuthService({ repository: authRepository, config, now });
  const service = new AccountAdminService({ repository: accountRepository, now });
  return { authRepository, auditRepository, accountRepository, authService, service, now };
}

async function seedUser(
  harness: ReturnType<typeof makeHarness>,
  role: "admin" | "operator" | "patient",
  status: "active" | "suspended" = "active",
) {
  const suffix = new Types.ObjectId().toHexString();
  return harness.authRepository.createUser({
    name: `Synthetic ${role}`,
    email: `${role}-${suffix}@example.test`,
    role,
    status,
    emailVerified: true,
  });
}

async function giveOperatorProfile(
  harness: ReturnType<typeof makeHarness>,
  userId: string,
) {
  await harness.authRepository.createOperatorProfile({
    userId,
    licenseNumber: `SYN-${new Types.ObjectId().toHexString().slice(-6)}`,
    departmentId: new Types.ObjectId().toHexString(),
    clinicIds: [],
    verificationStatus: "pending",
  });
}

async function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<AppError> {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).statusCode).toBe(statusCode);
  expect((error as AppError).code).toBe(code);
  return error as AppError;
}

describe("AccountAdminService account lifecycle", () => {
  it("lists and filters accounts with pagination and validation", async () => {
    const harness = makeHarness();
    const admin = await seedUser(harness, "admin");
    const patient = await seedUser(harness, "patient");
    const suspendedPatient = await seedUser(harness, "patient", "suspended");
    const operator = await seedUser(harness, "operator");

    const all = await harness.service.listAccounts({ page: "1", limit: "2" });
    expect(all.items).toHaveLength(2);
    expect(all.pagination).toMatchObject({
      page: 1,
      limit: 2,
      totalItems: 4,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    const page2 = await harness.service.listAccounts({ page: "2", limit: "2" });
    expect(page2.items).toHaveLength(2);
    expect(page2.pagination.hasPreviousPage).toBe(true);
    expect(page2.pagination.hasNextPage).toBe(false);

    const patients = await harness.service.listAccounts({ role: "patient", limit: "10" });
    expect(patients.items.map((item) => item.id).sort()).toEqual(
      [patient.id, suspendedPatient.id].sort(),
    );
    const suspended = await harness.service.listAccounts({ status: "suspended" });
    expect(suspended.items.map((item) => item.id)).toEqual([suspendedPatient.id]);
    const operators = await harness.service.listAccounts({ role: "operator", limit: "10" });
    expect(operators.items.map((item) => item.id)).toEqual([operator.id]);
    const admins = await harness.service.listAccounts({ role: "admin", limit: "10" });
    expect(admins.items.map((item) => item.id)).toEqual([admin.id]);

    const fetched = await harness.service.getAccount(patient.id.toUpperCase());
    expect(fetched).toMatchObject({
      id: patient.id,
      email: patient.email,
      role: "patient",
      status: "active",
      emailVerified: true,
      googleLinked: false,
    });
    await expectAppError(harness.service.getAccount("bad-id"), 400, "VALIDATION_ERROR");
    await expectAppError(
      harness.service.getAccount("64e000000000000000000099"),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      harness.service.listAccounts({ role: "superadmin" }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      harness.service.listAccounts({ status: "deleted" }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      harness.service.listAccounts({ limit: "101" }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      harness.service.listAccounts({ unexpected: "field" }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("suspends, revokes refresh sessions, blocks access, and reactivates safely", async () => {
    const harness = makeHarness();
    const patient = await seedUser(harness, "patient");
    const firstSession = await harness.authService.issueSessionForUser(patient);
    const secondSession = await harness.authService.issueSessionForUser(patient);
    expect(harness.authRepository.allSessions()).toHaveLength(2);

    const suspended = await harness.service.suspendAccount(
      ADMIN_ACTOR,
      patient.id,
      { reason: "Repeated policy issue; token=plain-token" },
    );
    expect(suspended.status).toBe("suspended");
    expect((await harness.authRepository.findUserById(patient.id))?.status).toBe(
      "suspended",
    );
    expect(
      harness.authRepository
        .allSessions()
        .every((session) => session.revokedAt instanceof Date),
    ).toBe(true);
    const suspendAudit = harness.auditRepository.records.find(
      (record) => record.action === "account.suspended",
    );
    expect(suspendAudit).toMatchObject({
      actorType: "user",
      actorId: ADMIN_ACTOR.actorId,
      actorRole: "admin",
      entityType: "User",
      entityId: patient.id,
    });
    expect(suspendAudit?.redactedSummary).toContain("Account suspended");
    expect(suspendAudit?.redactedSummary).not.toContain("plain-token");

    await expectAppError(
      harness.authService.getActiveUser(patient.id),
      403,
      "AUTH_ACCOUNT_SUSPENDED",
    );
    await expectAppError(
      harness.authService.refresh(firstSession.refreshToken),
      401,
      "AUTH_REFRESH_REUSED",
    );
    await expectAppError(
      harness.authService.refresh(secondSession.refreshToken),
      401,
      "AUTH_REFRESH_REUSED",
    );

    const reactivated = await harness.service.reactivateAccount(
      ADMIN_ACTOR,
      patient.id,
      { reason: "Appeal accepted" },
    );
    expect(reactivated.status).toBe("active");
    expect((await harness.authService.getActiveUser(patient.id)).status).toBe("active");
    expect(
      harness.authRepository
        .allSessions()
        .every((session) => session.revokedAt instanceof Date),
    ).toBe(true);

    const freshSession = await harness.authService.issueSessionForUser(
      (await harness.authRepository.findUserById(patient.id))!,
    );
    expect(freshSession.accessToken).toBeTruthy();
    expect(
      harness.auditRepository.records.map((record) => record.action),
    ).toEqual(["account.suspended", "account.reactivated"]);
  });

  it("revokes account sessions on demand and reports the exact revoked count per user", async () => {
    const harness = makeHarness();
    const patient = await seedUser(harness, "patient");
    const other = await seedUser(harness, "patient");
    const ownFirst = await harness.authService.issueSessionForUser(patient);
    await harness.authService.issueSessionForUser(patient);
    const otherSession = await harness.authService.issueSessionForUser(other);

    const result = await harness.service.revokeSessions(ADMIN_ACTOR, patient.id, {
      reason: "Suspicious activity",
    });
    expect(result.revokedCount).toBe(2);
    expect(result.account.id).toBe(patient.id);
    const ownSessions = harness.authRepository
      .allSessions()
      .filter((session) => session.userId === patient.id);
    expect(ownSessions.every((session) => session.revokedAt instanceof Date)).toBe(true);
    const otherStored = harness.authRepository
      .allSessions()
      .find((session) => session.userId === other.id);
    expect(otherStored?.revokedAt).toBeUndefined();
    expect(otherSession.refreshToken).toBeTruthy();
    await expectAppError(
      harness.authService.refresh(ownFirst.refreshToken),
      401,
      "AUTH_REFRESH_REUSED",
    );
    expect(
      harness.auditRepository.records.find(
        (record) => record.action === "account.sessions_revoked",
      )?.redactedSummary,
    ).toContain("Account refresh sessions revoked");

    const second = await harness.service.revokeSessions(ADMIN_ACTOR, patient.id, {});
    expect(second.revokedCount).toBe(0);
    await expectAppError(
      harness.service.revokeSessions(ADMIN_ACTOR, "64e000000000000000000099", {}),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("changes patient/operator roles only with a profile and revokes sessions", async () => {
    const harness = makeHarness();
    const operator = await seedUser(harness, "operator");
    await giveOperatorProfile(harness, operator.id);
    const operatorSession = await harness.authService.issueSessionForUser(operator);

    const demoted = await harness.service.changeRole(ADMIN_ACTOR, operator.id, {
      role: "patient",
      reason: "No longer practising",
    });
    expect(demoted.role).toBe("patient");
    const demotionAudit = harness.auditRepository.records.find(
      (record) => record.action === "account.role_changed",
    );
    expect(demotionAudit?.redactedSummary).toContain("fromRole=operator, toRole=patient");
    expect(
      harness.authRepository
        .allSessions()
        .filter((session) => session.userId === operator.id)
        .every((session) => session.revokedAt instanceof Date),
    ).toBe(true);
    await expectAppError(
      harness.authService.refresh(operatorSession.refreshToken),
      401,
      "AUTH_REFRESH_REUSED",
    );

    const promotedAgain = await harness.service.changeRole(ADMIN_ACTOR, operator.id, {
      role: "operator",
    });
    expect(promotedAgain.role).toBe("operator");

    const patient = await seedUser(harness, "patient");
    await expectAppError(
      harness.service.changeRole(ADMIN_ACTOR, patient.id, { role: "operator" }),
      409,
      "ACCOUNT_OPERATOR_PROFILE_REQUIRED",
    );
    await giveOperatorProfile(harness, patient.id);
    const promoted = await harness.service.changeRole(ADMIN_ACTOR, patient.id, {
      role: "operator",
      reason: "Verified credentials entered offline",
    });
    expect(promoted.role).toBe("operator");
  });

  it("rejects invalid transitions, missing accounts, and all administrator mutations", async () => {
    const harness = makeHarness();
    const admin = await seedUser(harness, "admin");
    const patient = await seedUser(harness, "patient");
    const suspended = await seedUser(harness, "patient", "suspended");
    const operator = await seedUser(harness, "operator");
    await giveOperatorProfile(harness, operator.id);
    await harness.authService.issueSessionForUser(admin);

    await expectAppError(
      harness.service.reactivateAccount(ADMIN_ACTOR, patient.id, {}),
      409,
      "ACCOUNT_INVALID_TRANSITION",
    );
    await expectAppError(
      harness.service.suspendAccount(ADMIN_ACTOR, suspended.id, {}),
      409,
      "ACCOUNT_INVALID_TRANSITION",
    );
    await expectAppError(
      harness.service.changeRole(ADMIN_ACTOR, patient.id, { role: "patient" }),
      409,
      "ACCOUNT_INVALID_TRANSITION",
    );
    await expectAppError(
      harness.service.suspendAccount(ADMIN_ACTOR, "64e000000000000000000099", {}),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      harness.service.suspendAccount(ADMIN_ACTOR, "bad-id", {}),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      harness.service.suspendAccount(ADMIN_ACTOR, patient.id, { reason: "" }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      harness.service.suspendAccount(ADMIN_ACTOR, patient.id, { extra: "field" }),
      400,
      "VALIDATION_ERROR",
    );

    for (const action of [
      harness.service.suspendAccount(ADMIN_ACTOR, admin.id, {}),
      harness.service.reactivateAccount(ADMIN_ACTOR, admin.id, {}),
      harness.service.changeRole(ADMIN_ACTOR, admin.id, { role: "patient" }),
      harness.service.revokeSessions(ADMIN_ACTOR, admin.id, {}),
    ]) {
      await expectAppError(action, 403, "ADMIN_ACCOUNT_PROTECTED");
    }
    expect((await harness.authRepository.findUserById(admin.id))?.role).toBe("admin");
    expect((await harness.authRepository.findUserById(admin.id))?.status).toBe("active");
    expect(
      harness.authRepository
        .allSessions()
        .filter((session) => session.userId === admin.id)
        .every((session) => session.revokedAt === undefined),
    ).toBe(true);
    expect(harness.auditRepository.records).toHaveLength(0);
  });

  it("rolls back logically on audit failure and reports concurrent-change conflicts", async () => {
    const harness = makeHarness();
    const patient = await seedUser(harness, "patient");
    const operator = await seedUser(harness, "operator");
    await giveOperatorProfile(harness, operator.id);
    await harness.authService.issueSessionForUser(patient);
    await harness.authService.issueSessionForUser(operator);

    harness.accountRepository.failNextAuditAppend = true;
    await expect(
      harness.service.suspendAccount(ADMIN_ACTOR, patient.id, {}),
    ).rejects.toThrow("Synthetic account audit append failure");
    expect((await harness.authRepository.findUserById(patient.id))?.status).toBe("active");
    expect(
      harness.authRepository
        .allSessions()
        .filter((session) => session.userId === patient.id)
        .every((session) => session.revokedAt === undefined),
    ).toBe(true);

    harness.accountRepository.failNextAuditAppend = true;
    await expect(
      harness.service.changeRole(ADMIN_ACTOR, operator.id, { role: "patient" }),
    ).rejects.toThrow("Synthetic account audit append failure");
    expect((await harness.authRepository.findUserById(operator.id))?.role).toBe("operator");
    expect(
      harness.authRepository
        .allSessions()
        .filter((session) => session.userId === operator.id)
        .every((session) => session.revokedAt === undefined),
    ).toBe(true);
    expect(harness.auditRepository.records).toHaveLength(0);

    harness.accountRepository.updateAccountStatus = async () => null;
    await expectAppError(
      harness.service.suspendAccount(ADMIN_ACTOR, patient.id, {}),
      409,
      "ACCOUNT_CONFLICT",
    );
    harness.accountRepository.updateAccountRole = async () => null;
    await expectAppError(
      harness.service.changeRole(ADMIN_ACTOR, operator.id, { role: "patient" }),
      409,
      "ACCOUNT_CONFLICT",
    );
    harness.accountRepository.revokeSessions = async () => null;
    await expectAppError(
      harness.service.revokeSessions(ADMIN_ACTOR, patient.id, {}),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });
});
