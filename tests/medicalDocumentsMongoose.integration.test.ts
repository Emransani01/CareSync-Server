import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { createMongooseMedicalDocumentRepository } from "../src/documents/mongooseMedicalDocumentRepository.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { MedicalDocument } from "../src/models/MedicalDocument.model.js";

const TEST_DB_NAME = "caresync_documents_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-09-01T08:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let documents: ReturnType<typeof createMongooseMedicalDocumentRepository>;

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
      "Refusing to run medical document integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await Promise.all([
    MedicalDocument.deleteMany({}),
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
  await Promise.all([MedicalDocument.createIndexes(), AuditLog.createIndexes()]);
  documents = createMongooseMedicalDocumentRepository();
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
    patientId?: string;
    appointmentId?: string;
    storageKey?: string;
    action?: string;
    summary?: string;
  } = {},
) {
  const patientId = overrides.patientId ?? new Types.ObjectId().toString();
  return {
    patientId,
    ...(overrides.appointmentId !== undefined
      ? { appointmentId: overrides.appointmentId }
      : {}),
    uploadedBy: patientId,
    documentType: "lab_report" as const,
    title: "Synthetic lab report",
    mimeType: "application/pdf",
    storageProvider: "mock-private-storage",
    storageKey:
      overrides.storageKey ?? `mock-private/${new Types.ObjectId().toString()}`,
    sizeBytes: 42,
    checksumSha256: "a".repeat(64),
    fileName: "synthetic.pdf",
    now: NOW,
    audit: {
      actorType: "user" as const,
      actorId: patientId,
      actorRole: "patient" as const,
      action: overrides.action ?? "medical_document.uploaded",
      entityType: "MedicalDocument",
      redactedSummary:
        overrides.summary ?? "Medical document uploaded; documentType=lab_report",
    },
  };
}

describe("private medical document Mongoose repository", () => {
  it("persists private references, lists owned non-deleted metadata, and pairs writes with audit in transactions", async () => {
    const patientId = new Types.ObjectId().toString();
    const otherPatientId = new Types.ObjectId().toString();
    const appointmentId = new Types.ObjectId().toString();
    const created = await documents.createDocument({
      ...command({ patientId, appointmentId }),
      description: "Synthetic description",
    });

    const stored = await MedicalDocument.findById(created.id)
      .select("+storageKey")
      .exec();
    expect(stored?.storageKey).toBe(created.storageKey);
    expect(stored?.appointmentId?.toString()).toBe(appointmentId);
    expect(stored?.checksumSha256).toBe("a".repeat(64));
    expect(await AuditLog.countDocuments({ entityId: created.id })).toBe(1);

    const other = await documents.createDocument(command({ patientId: otherPatientId }));
    expect(other.patientId).toBe(otherPatientId);
    const second = await documents.createDocument(command({ patientId }));

    const listed = await documents.listDocumentsByPatient({
      patientId,
      skip: 0,
      limit: 10,
    });
    expect(listed.totalItems).toBe(2);
    expect(listed.items.map((entry) => entry.id).sort()).toEqual(
      [created.id, second.id].sort(),
    );
    expect(listed.items.every((entry) => entry.storageKey.startsWith("mock-private/"))).toBe(
      true,
    );

    const deleted = await documents.softDeleteDocument({
      documentId: created.id,
      patientId,
      now: new Date(NOW.getTime() + 1000),
      audit: {
        actorType: "user",
        actorId: patientId,
        actorRole: "patient",
        action: "medical_document.deleted",
        entityType: "MedicalDocument",
        redactedSummary: "Medical document soft-deleted",
      },
    });
    expect(deleted?.deletedAt?.toISOString()).toBe("2026-09-01T08:00:01.000Z");
    expect(
      await AuditLog.countDocuments({
        entityId: created.id,
        action: "medical_document.deleted",
      }),
    ).toBe(1);

    const afterDelete = await documents.listDocumentsByPatient({
      patientId,
      skip: 0,
      limit: 10,
    });
    expect(afterDelete.items.map((entry) => entry.id)).toEqual([second.id]);
    expect(
      await documents.softDeleteDocument({
        documentId: created.id,
        patientId: otherPatientId,
        now: NOW,
        audit: {
          actorType: "user",
          actorId: otherPatientId,
          actorRole: "patient",
          action: "medical_document.deleted",
          entityType: "MedicalDocument",
          redactedSummary: "Medical document soft-deleted",
        },
      }),
    ).toBeNull();
    expect(await AuditLog.countDocuments({ action: "medical_document.deleted" })).toBe(1);
  });

  it("rolls back document creation and deletion when audit persistence fails", async () => {
    const patientId = new Types.ObjectId().toString();
    await expect(
      documents.createDocument(
        command({
          patientId,
          action: "x".repeat(101),
          summary: "Synthetic invalid audit action length",
        }),
      ),
    ).rejects.toThrow();
    expect(await MedicalDocument.countDocuments({})).toBe(0);
    expect(await AuditLog.countDocuments({})).toBe(0);

    const created = await documents.createDocument(command({ patientId }));
    await expect(
      documents.softDeleteDocument({
        documentId: created.id,
        patientId,
        now: new Date(NOW.getTime() + 1000),
        audit: {
          actorType: "user",
          actorId: patientId,
          actorRole: "patient",
          action: "x".repeat(101),
          entityType: "MedicalDocument",
          redactedSummary: "Synthetic invalid audit action length",
        },
      }),
    ).rejects.toThrow();

    const stillActive = await MedicalDocument.findById(created.id).exec();
    expect(stillActive?.deletedAt).toBeUndefined();
    expect(await AuditLog.countDocuments({ action: "medical_document.uploaded" })).toBe(1);
    expect(await AuditLog.countDocuments({ action: "medical_document.deleted" })).toBe(0);
  });

  it("redacts secret-like strings in persisted audit summaries", async () => {
    const patientId = new Types.ObjectId().toString();
    const created = await documents.createDocument(
      command({
        patientId,
        summary: "Medical document uploaded; token=super-secret-token; storageKey=private/key",
      }),
    );
    const audit = await AuditLog.findOne({ entityId: created.id }).exec();
    expect(audit?.redactedSummary).not.toContain("super-secret-token");
    expect(audit?.redactedSummary).not.toContain("private/key");
    expect(audit?.redactedSummary).toContain("[REDACTED]");
  });
});
