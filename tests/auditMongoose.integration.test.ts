import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createMongooseAuditLogRepository } from "../src/audit/mongooseAuditLogRepository.js";
import { AuditLogService } from "../src/audit/auditService.js";
import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { AuditLog } from "../src/models/AuditLog.model.js";

const TEST_DB_NAME = "caresync_audit_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-09-03T10:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let auditRepository: ReturnType<typeof createMongooseAuditLogRepository>;
let auditService: AuditLogService;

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
      "Refusing to run audit integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await AuditLog.deleteMany({});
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
  await AuditLog.createIndexes();
  auditRepository = createMongooseAuditLogRepository();
  auditService = new AuditLogService({ repository: auditRepository, now: () => NOW });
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

function auditInput(overrides: Record<string, unknown> = {}) {
  return {
    actorType: "user" as const,
    actorId: new Types.ObjectId().toString(),
    actorRole: "admin" as const,
    action: "account.suspended",
    entityType: "User",
    entityId: new Types.ObjectId().toString(),
    redactedSummary: "Account suspended; reason=policy review",
    ...overrides,
  };
}

describe("append-only audit Mongoose repository", () => {
  it("persists redacted events, lists with filters/pagination, and appends corrections without altering originals", async () => {
    const entityId = new Types.ObjectId().toString();
    const first = await auditRepository.append(
      auditInput({
        entityId,
        redactedSummary:
          "Account suspended; password=SuperSecret1!; token=plain-token; content=private notes",
      }),
    );
    expect(first.redactedSummary).not.toContain("SuperSecret1!");
    expect(first.redactedSummary).not.toContain("plain-token");
    expect(first.redactedSummary).not.toContain("private notes");
    expect(first.redactedSummary).toContain("[REDACTED]");

    const second = await auditRepository.append(
      auditInput({
        entityId,
        action: "account.reactivated",
        redactedSummary: "Account reactivated",
      }),
    );
    const correction = await auditService.appendCorrection(
      { actorId: new Types.ObjectId().toString(), actorRole: "admin" },
      first.id,
      { reason: "Corrected reason; api_key=hidden-key" },
    );
    expect(correction.action).toBe("audit.correction_recorded");
    expect(correction.entityId).toBe(first.id);
    expect(correction.summary).not.toContain("hidden-key");

    const listed = await auditService.listAuditLogs({
      entityId,
      page: "1",
      limit: "10",
    });
    expect(listed.totalItems ?? listed.pagination.totalItems).toBe(2);
    expect(listed.items.map((item) => item.id).sort()).toEqual([first.id, second.id].sort());
    expect(listed.items.find((item) => item.id === first.id)?.summary).toBe(
      first.redactedSummary,
    );

    const filtered = await auditRepository.list({
      entityId,
      action: "account.suspended",
      skip: 0,
      limit: 10,
    });
    expect(filtered.totalItems).toBe(1);
    expect(filtered.items[0]?.id).toBe(first.id);
    const correctionLookup = await auditRepository.list({
      entityType: "AuditLog",
      entityId: first.id,
      skip: 0,
      limit: 10,
    });
    expect(correctionLookup.items.map((item) => item.action)).toEqual([
      "audit.correction_recorded",
    ]);
  });

  it("rejects mutation of immutable audit fields through model update operations", async () => {
    const created = await auditRepository.append(auditInput());
    const result = await AuditLog.updateOne(
      { _id: created.id },
      {
        $set: {
          redactedSummary: "Tampered summary",
          action: "tampered.action",
          entityType: "TamperedEntity",
          actorRole: "patient",
        },
      },
      { timestamps: false },
    ).exec();
    expect(result.modifiedCount ?? 0).toBe(0);

    const stored = await AuditLog.findById(created.id).exec();
    expect(stored?.redactedSummary).toBe(created.redactedSummary);
    expect(stored?.action).toBe("account.suspended");
    expect(stored?.entityType).toBe("User");
    expect(stored?.actorRole).toBe("admin");

    await expect(
      auditRepository.append(
        auditInput({
          action: "x".repeat(101),
          entityId: new Types.ObjectId().toString(),
        }),
      ),
    ).rejects.toThrow();
    expect(await AuditLog.countDocuments({})).toBe(1);
  });
});
