import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { VerificationDocument } from "../src/models/VerificationDocument.model.js";
import { createMongooseVerificationDocumentRepository } from "../src/verification/mongooseVerificationDocumentRepository.js";

const TEST_DB_NAME = "caresync_verification_documents_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-09-01T08:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let documents: ReturnType<typeof createMongooseVerificationDocumentRepository>;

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
      "Refusing to run verification document integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await Promise.all([
    VerificationDocument.deleteMany({}),
    OperatorProfile.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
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
    VerificationDocument.createIndexes(),
    OperatorProfile.createIndexes(),
    AuditLog.createIndexes(),
  ]);
  documents = createMongooseVerificationDocumentRepository();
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

function command(
  overrides: {
    operatorId?: string;
    storageKey?: string;
    summary?: string;
  } = {},
) {
  const operatorId = overrides.operatorId ?? new Types.ObjectId().toString();
  return {
    operatorId,
    uploadedBy: operatorId,
    documentType: "medical_license" as const,
    title: "Synthetic medical license",
    storageProvider: "mock-private-storage",
    storageKey:
      overrides.storageKey ??
      `mock-private/${new Types.ObjectId().toString()}`,
    mimeType: "application/pdf",
    sizeBytes: 42,
    checksumSha256: "a".repeat(64),
    fileName: "license.pdf",
    now: NOW,
    audit: {
      actorType: "user" as const,
      actorId: operatorId,
      actorRole: "operator" as const,
      action: "verification_document.uploaded",
      entityType: "VerificationDocument",
      redactedSummary:
        overrides.summary ??
        "Verification document uploaded; documentType=medical_license",
    },
  };
}

describe("private verification document Mongoose repository", () => {
  it("persists private references, lists owned active metadata, and pairs writes with audit", async () => {
    const operatorId = new Types.ObjectId().toString();
    const otherOperatorId = new Types.ObjectId().toString();
    const created = await documents.createDocument(
      command({ operatorId }),
    );
    await documents.createDocument(
      command({ operatorId: otherOperatorId }),
    );

    const defaultRead = await VerificationDocument.findById(created.id).exec();
    expect(defaultRead?.storageKey).toBeUndefined();
    const stored = await documents.findDocumentById(created.id);
    expect(stored?.storageKey).toBe(created.storageKey);
    expect(stored?.operatorId).toBe(operatorId);

    const listed = await documents.listDocumentsByOperator({
      operatorId,
      skip: 0,
      limit: 10,
    });
    expect(listed.totalItems).toBe(1);
    expect(listed.items.map((item) => item.id)).toEqual([created.id]);
    expect(
      await AuditLog.countDocuments({
        action: "verification_document.uploaded",
      }).exec(),
    ).toBe(2);

    const byIds = await documents.findDocumentsByIds([created.id]);
    expect(byIds.map((item) => item.id)).toEqual([created.id]);
    expect(await documents.findDocumentsByIds(["not-an-id"])).toEqual([]);
  });

  it("soft-deletes owned documents, excludes them from lists, and records the audit", async () => {
    const operatorId = new Types.ObjectId().toString();
    const created = await documents.createDocument(command({ operatorId }));

    const deleted = await documents.softDeleteDocument({
      documentId: created.id,
      operatorId,
      now: NOW,
      audit: {
        actorType: "user",
        actorId: operatorId,
        actorRole: "operator",
        action: "verification_document.deleted",
        entityType: "VerificationDocument",
        redactedSummary: "Verification document deleted",
      },
    });
    expect(deleted?.deletedAt).toEqual(NOW);

    const listed = await documents.listDocumentsByOperator({
      operatorId,
      skip: 0,
      limit: 10,
    });
    expect(listed.items).toEqual([]);
    expect(
      await AuditLog.countDocuments({
        action: "verification_document.deleted",
      }).exec(),
    ).toBe(1);

    const foreign = await documents.softDeleteDocument({
      documentId: created.id,
      operatorId: new Types.ObjectId().toString(),
      now: NOW,
      audit: {
        actorType: "user",
        actorId: operatorId,
        actorRole: "operator",
        action: "verification_document.deleted",
        entityType: "VerificationDocument",
        redactedSummary: "Verification document deleted",
      },
    });
    expect(foreign).toBeNull();
  });

  it("counts operator-profile references for safe removal", async () => {
    const operatorId = new Types.ObjectId();
    const created = await documents.createDocument(
      command({ operatorId: operatorId.toString() }),
    );
    expect(await documents.countProfileReferences(created.id)).toBe(0);

    await OperatorProfile.create({
      userId: operatorId,
      licenseNumber: "SYNTHETIC-LICENSE-1",
      departmentId: new Types.ObjectId(),
      verificationStatus: "pending",
      verificationDocumentIds: [new Types.ObjectId(created.id)],
    });
    expect(await documents.countProfileReferences(created.id)).toBe(1);
  });

  it("redacts secret-like strings in persisted audit summaries", async () => {
    const created = await documents.createDocument(
      command({
        summary:
          "Verification document uploaded; token=super-secret-token; storageKey=private/key",
      }),
    );
    const audit = await AuditLog.findOne({ entityId: created.id }).exec();
    expect(audit?.redactedSummary).not.toContain("super-secret-token");
    expect(audit?.redactedSummary).not.toContain("private/key");
    expect(audit?.redactedSummary).toContain("[REDACTED]");
  });
});
