import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AccountAdminService } from "../src/accounts/accountAdminService.js";
import { createMongooseAccountAdminRepository } from "../src/accounts/mongooseAccountRepository.js";
import { AuthService } from "../src/auth/authService.js";
import { createMongooseAuthRepository } from "../src/auth/mongooseAuthRepository.js";
import type { AuthConfig } from "../src/config/auth.js";
import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { RefreshSession } from "../src/models/RefreshSession.model.js";
import { User } from "../src/models/User.model.js";
import { AppError } from "../src/utils/appError.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";

const TEST_DB_NAME = "caresync_account_lifecycle_integration_test";
const LOCAL_HOST = "127.0.0.1";
const config: AuthConfig = makeTestAuthConfig();
const NOW = new Date("2026-09-04T06:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let accountRepository: ReturnType<typeof createMongooseAccountAdminRepository>;
let authService: AuthService;
let accountService: AccountAdminService;
let sequence = 0;

function assertIsolatedTestConnection(): void {
  const connection = mongoose.connection;
  if (
    !replSet ||
    expectedMongoPort <= 0 ||
    connection.readyState !== 1 ||
    connection.name !== TEST_DB_NAME ||
    connection.host !== LOCAL_HOST ||
    connection.port !== expectedMongoPort
  ) {
    throw new Error(
      "Refusing to run account lifecycle integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await Promise.all([
    User.deleteMany({}),
    OperatorProfile.deleteMany({}),
    RefreshSession.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  sequence = 0;
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: {
      count: 1,
      dbName: TEST_DB_NAME,
      storageEngine: "wiredTiger",
    },
  });
  const port = replSet.servers[0]?.instanceInfo?.port;
  if (!port) {
    throw new Error("In-memory MongoDB replica set did not expose a port.");
  }
  expectedMongoPort = port;
  await connectDatabase(replSet.getUri(TEST_DB_NAME));
  assertIsolatedTestConnection();
  await Promise.all([
    User.createIndexes(),
    OperatorProfile.createIndexes(),
    RefreshSession.createIndexes(),
    AuditLog.createIndexes(),
  ]);
  accountRepository = createMongooseAccountAdminRepository();
  authService = new AuthService({
    repository: createMongooseAuthRepository(),
    config,
    now: () => NOW,
  });
  accountService = new AccountAdminService({
    repository: accountRepository,
    now: () => NOW,
  });
}, 180_000);

afterAll(async () => {
  const memoryServer = replSet;
  try {
    if (
      memoryServer &&
      expectedMongoPort > 0 &&
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME &&
      mongoose.connection.host === LOCAL_HOST &&
      mongoose.connection.port === expectedMongoPort
    ) {
      await mongoose.connection.dropDatabase();
    }
  } finally {
    try {
      await disconnectDatabase();
    } finally {
      if (memoryServer) {
        await memoryServer.stop();
      }
    }
  }
}, 60_000);

beforeEach(async () => {
  await clearCollections();
});

async function seedUser(
  role: "admin" | "operator" | "patient",
  status: "active" | "suspended" = "active",
) {
  const next = ++sequence;
  const document = await User.create({
    name: `Synthetic ${role} ${next}`,
    email: `${role}-${next}@example.test`,
    role,
    status,
    emailVerified: true,
  });
  return document;
}

async function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<void> {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).statusCode).toBe(statusCode);
  expect((error as AppError).code).toBe(code);
}

const ADMIN_ACTOR = { actorId: "64f000000000000000000001", actorRole: "admin" as const };

describe("account lifecycle Mongoose repository and service", () => {
  it("suspends transactionally with refresh-session revocation and audit, then reactivates safely", async () => {
    const patient = await seedUser("patient");
    const userRecord = await authService.getActiveUser(patient._id.toString());
    const firstSession = await authService.issueSessionForUser(userRecord);
    const secondSession = await authService.issueSessionForUser(
      await authService.getActiveUser(patient._id.toString()),
    );

    const suspended = await accountService.suspendAccount(
      ADMIN_ACTOR,
      patient._id.toString(),
      { reason: "Policy review; token=should-not-leak" },
    );
    expect(suspended.status).toBe("suspended");

    const stored = await User.findById(patient._id).exec();
    expect(stored?.status).toBe("suspended");
    const sessions = await RefreshSession.find({ userId: patient._id }).exec();
    expect(sessions).toHaveLength(2);
    expect(sessions.every((session) => session.revokedAt instanceof Date)).toBe(true);

    const audit = await AuditLog.findOne({
      entityId: patient._id.toString(),
      action: "account.suspended",
    }).exec();
    expect(audit?.actorId?.toString()).toBe(ADMIN_ACTOR.actorId);
    expect(audit?.actorRole).toBe("admin");
    expect(audit?.redactedSummary).toContain("Account suspended");
    expect(audit?.redactedSummary).not.toContain("should-not-leak");

    await expectAppError(
      authService.getActiveUser(patient._id.toString()),
      403,
      "AUTH_ACCOUNT_SUSPENDED",
    );
    await expectAppError(
      authService.refresh(firstSession.refreshToken),
      401,
      "AUTH_REFRESH_REUSED",
    );
    await expectAppError(
      authService.refresh(secondSession.refreshToken),
      401,
      "AUTH_REFRESH_REUSED",
    );

    const reactivated = await accountService.reactivateAccount(
      ADMIN_ACTOR,
      patient._id.toString(),
      {},
    );
    expect(reactivated.status).toBe("active");
    expect((await User.findById(patient._id).exec())?.status).toBe("active");
    expect(
      (await RefreshSession.find({ userId: patient._id }).exec()).every(
        (session) => session.revokedAt instanceof Date,
      ),
    ).toBe(true);
    await expectAppError(
      authService.refresh(firstSession.refreshToken),
      401,
      "AUTH_REFRESH_REUSED",
    );

    const fresh = await authService.issueSessionForUser(
      await authService.getActiveUser(patient._id.toString()),
    );
    expect(fresh.accessToken).toBeTruthy();
    expect(
      (
        await AuditLog.find({ entityId: patient._id.toString() })
          .sort({ createdAt: 1 })
          .exec()
      ).map((entry) => entry.action),
    ).toEqual(["account.suspended", "account.reactivated"]);
  });

  it("rolls back status and session changes when transactional audit persistence fails", async () => {
    const patient = await seedUser("patient");
    await authService.issueSessionForUser(
      await authService.getActiveUser(patient._id.toString()),
    );

    await expect(
      accountRepository.updateAccountStatus({
        userId: patient._id.toString(),
        expectedStatus: "active",
        nextStatus: "suspended",
        revokeSessionsAt: NOW,
        audit: {
          actorType: "user",
          actorId: ADMIN_ACTOR.actorId,
          actorRole: "admin",
          action: "x".repeat(101),
          entityType: "User",
          entityId: patient._id.toString(),
          redactedSummary: "Synthetic invalid audit action length",
        },
      }),
    ).rejects.toThrow();

    expect((await User.findById(patient._id).exec())?.status).toBe("active");
    expect(
      (await RefreshSession.find({ userId: patient._id }).exec()).every(
        (session) => session.revokedAt === undefined,
      ),
    ).toBe(true);
    expect(await AuditLog.countDocuments({ entityId: patient._id.toString() })).toBe(0);
  });

  it("requires an operator profile for promotion, revokes sessions on role changes, and protects administrators", async () => {
    const patient = await seedUser("patient");
    const admin = await seedUser("admin");
    await authService.issueSessionForUser(
      await authService.getActiveUser(patient._id.toString()),
    );

    await expectAppError(
      accountService.changeRole(ADMIN_ACTOR, patient._id.toString(), {
        role: "operator",
      }),
      409,
      "ACCOUNT_OPERATOR_PROFILE_REQUIRED",
    );
    expect((await User.findById(patient._id).exec())?.role).toBe("patient");

    await OperatorProfile.create({
      userId: patient._id,
      licenseNumber: "SYN-INTEGRATION-1",
      departmentId: new Types.ObjectId(),
      clinicIds: [],
      verificationStatus: "pending",
    });
    expect((await accountRepository.hasOperatorProfile(patient._id.toString()))).toBe(true);

    const promoted = await accountService.changeRole(
      ADMIN_ACTOR,
      patient._id.toString(),
      { role: "operator", reason: "Credentials checked offline" },
    );
    expect(promoted.role).toBe("operator");
    expect((await User.findById(patient._id).exec())?.role).toBe("operator");
    expect(
      (await RefreshSession.find({ userId: patient._id }).exec()).every(
        (session) => session.revokedAt instanceof Date,
      ),
    ).toBe(true);
    const roleAudit = await AuditLog.findOne({
      entityId: patient._id.toString(),
      action: "account.role_changed",
    }).exec();
    expect(roleAudit?.redactedSummary).toContain("fromRole=patient");
    expect(roleAudit?.redactedSummary).toContain("toRole=operator");

    const demoted = await accountService.changeRole(
      ADMIN_ACTOR,
      patient._id.toString(),
      { role: "patient" },
    );
    expect(demoted.role).toBe("patient");

    const adminSession = await authService.issueSessionForUser(
      await authService.getActiveUser(admin._id.toString()),
    );
    await expectAppError(
      accountService.suspendAccount(ADMIN_ACTOR, admin._id.toString(), {}),
      403,
      "ADMIN_ACCOUNT_PROTECTED",
    );
    await expectAppError(
      accountService.changeRole(ADMIN_ACTOR, admin._id.toString(), {
        role: "patient",
      }),
      403,
      "ADMIN_ACCOUNT_PROTECTED",
    );
    await expectAppError(
      accountService.revokeSessions(ADMIN_ACTOR, admin._id.toString(), {}),
      403,
      "ADMIN_ACCOUNT_PROTECTED",
    );
    const adminSessions = await RefreshSession.find({ userId: admin._id }).exec();
    expect(adminSessions.every((session) => session.revokedAt === undefined)).toBe(true);
    expect(adminSession.refreshToken).toBeTruthy();
    expect(await accountRepository.updateAccountStatus({
      userId: admin._id.toString(),
      expectedStatus: "active",
      nextStatus: "suspended",
      audit: {
        actorType: "user",
        actorId: ADMIN_ACTOR.actorId,
        actorRole: "admin",
        action: "account.suspended",
        entityType: "User",
        entityId: admin._id.toString(),
        redactedSummary: "Should never apply to admin",
      },
    })).toBeNull();
    expect((await User.findById(admin._id).exec())?.status).toBe("active");

    const patient2 = await seedUser("patient");
    await authService.issueSessionForUser(
      await authService.getActiveUser(patient2._id.toString()),
    );
    await authService.issueSessionForUser(
      await authService.getActiveUser(patient2._id.toString()),
    );
    const revoked = await accountService.revokeSessions(
      ADMIN_ACTOR,
      patient2._id.toString(),
      { reason: "Security review" },
    );
    expect(revoked.revokedCount).toBe(2);
    const secondRevoke = await accountService.revokeSessions(
      ADMIN_ACTOR,
      patient2._id.toString(),
      {},
    );
    expect(secondRevoke.revokedCount).toBe(0);
    expect(
      await AuditLog.countDocuments({
        entityId: patient2._id.toString(),
        action: "account.sessions_revoked",
      }),
    ).toBe(2);
  });

  it("rolls back role changes and session revocations when audit persistence fails", async () => {
    const patient = await seedUser("patient");
    await OperatorProfile.create({
      userId: patient._id,
      licenseNumber: "SYN-INTEGRATION-2",
      departmentId: new Types.ObjectId(),
      clinicIds: [],
      verificationStatus: "pending",
    });
    await authService.issueSessionForUser(
      await authService.getActiveUser(patient._id.toString()),
    );

    await expect(
      accountRepository.updateAccountRole({
        userId: patient._id.toString(),
        expectedRole: "patient",
        nextRole: "operator",
        revokeSessionsAt: NOW,
        audit: {
          actorType: "user",
          actorId: ADMIN_ACTOR.actorId,
          actorRole: "admin",
          action: "x".repeat(101),
          entityType: "User",
          entityId: patient._id.toString(),
          redactedSummary: "Invalid audit action length",
        },
      }),
    ).rejects.toThrow();
    expect((await User.findById(patient._id).exec())?.role).toBe("patient");
    expect(
      (await RefreshSession.find({ userId: patient._id }).exec()).every(
        (session) => session.revokedAt === undefined,
      ),
    ).toBe(true);

    await expect(
      accountRepository.revokeSessions({
        userId: patient._id.toString(),
        now: NOW,
        audit: {
          actorType: "user",
          actorId: ADMIN_ACTOR.actorId,
          actorRole: "admin",
          action: "x".repeat(101),
          entityType: "User",
          entityId: patient._id.toString(),
          redactedSummary: "Invalid audit action length",
        },
      }),
    ).rejects.toThrow();
    expect(
      (await RefreshSession.find({ userId: patient._id }).exec()).every(
        (session) => session.revokedAt === undefined,
      ),
    ).toBe(true);
    expect(await AuditLog.countDocuments({ entityId: patient._id.toString() })).toBe(0);
  });

  it("lists and filters accounts with deterministic pagination", async () => {
    const first = await seedUser("patient");
    const second = await seedUser("operator");
    const third = await seedUser("patient", "suspended");
    await seedUser("admin");

    const listed = await accountService.listAccounts({ page: "1", limit: "2" });
    expect(listed.items).toHaveLength(2);
    expect(listed.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 4,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    const page2 = await accountService.listAccounts({ page: "2", limit: "2" });
    expect(page2.items).toHaveLength(2);
    expect(page2.pagination.hasPreviousPage).toBe(true);
    expect(page2.pagination.hasNextPage).toBe(false);
    const seen = [...listed.items, ...page2.items].map((item) => item.id);
    expect(new Set(seen).size).toBe(4);
    expect(seen).toEqual(expect.arrayContaining([first.id, second.id, third.id]));

    const patients = await accountService.listAccounts({
      role: "patient",
      limit: "10",
    });
    expect(patients.items.map((item) => item.id).sort()).toEqual(
      [first.id, third.id].sort(),
    );
    const suspended = await accountService.listAccounts({
      status: "suspended",
      limit: "10",
    });
    expect(suspended.items.map((item) => item.id)).toEqual([third.id]);
    const byEmail = await accountService.getAccount(second.id.toUpperCase());
    expect(byEmail).toMatchObject({
      id: second.id,
      role: "operator",
      status: "active",
      email: second.email,
    });
    expect(JSON.stringify(byEmail)).not.toContain("passwordHash");
  });
});
