import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { createMongooseClinicalRecordRepository } from "../src/clinical/mongooseClinicalRecordRepository.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { ClinicalRecord } from "../src/models/ClinicalRecord.model.js";

const TEST_DB_NAME = "caresync_clinical_records_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-09-10T08:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let records: ReturnType<typeof createMongooseClinicalRecordRepository>;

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
      "Refusing to run clinical record integration test outside the isolated in-memory MongoDB test database.",
    );
  }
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
    ClinicalRecord.createIndexes(),
    AuditLog.createIndexes(),
  ]);
  records = createMongooseClinicalRecordRepository();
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
  assertIsolatedTestConnection();
  await Promise.all([
    ClinicalRecord.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
});

function command(
  overrides: {
    patientId?: string;
    recordedBy?: string;
    recordType?: "medical_history" | "symptom_log";
    summary?: string;
  } = {},
) {
  const patientId = overrides.patientId ?? new Types.ObjectId().toString();
  return {
    patientId,
    recordedBy: overrides.recordedBy ?? new Types.ObjectId().toString(),
    recordedByRole: "operator" as const,
    recordType: overrides.recordType ?? ("medical_history" as const),
    title: "Synthetic clinical record",
    description: "Synthetic clinical description",
    symptoms:
      overrides.recordType === "symptom_log" ? ["Headache"] : [],
    now: NOW,
    audit: {
      actorType: "user" as const,
      actorId: patientId,
      actorRole: "operator" as const,
      action: "clinical_record.created",
      entityType: "ClinicalRecord",
      redactedSummary:
        overrides.summary ?? "Clinical record created; recordType=medical_history",
    },
  };
}

describe("clinical record Mongoose repository", () => {
  it("persists records with audit pairing and lists by patient and type", async () => {
    const patientId = new Types.ObjectId().toString();
    const otherPatientId = new Types.ObjectId().toString();
    const first = await records.createRecord(command({ patientId }));
    const second = await records.createRecord(
      command({ patientId, recordType: "symptom_log" }),
    );
    await records.createRecord(command({ patientId: otherPatientId }));

    expect(await records.findRecordById(first.id)).toMatchObject({
      id: first.id,
      patientId,
      recordType: "medical_history",
    });
    expect(await records.findRecordById("not-an-id")).toBeNull();

    const all = await records.listRecordsByPatient({
      patientId,
      skip: 0,
      limit: 10,
    });
    expect(all.totalItems).toBe(2);
    expect(all.items.map((item) => item.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );

    const filtered = await records.listRecordsByPatient({
      patientId,
      recordType: "symptom_log",
      skip: 0,
      limit: 10,
    });
    expect(filtered.items.map((item) => item.id)).toEqual([second.id]);

    const page = await records.listRecordsByPatient({
      patientId,
      skip: 1,
      limit: 1,
    });
    expect(page.items).toHaveLength(1);
    expect(page.totalItems).toBe(2);

    expect(
      await AuditLog.countDocuments({ action: "clinical_record.created" }).exec(),
    ).toBe(3);
  });

  it("redacts secret-like strings in persisted audit summaries", async () => {
    const created = await records.createRecord(
      command({
        summary:
          "Clinical record created; token=super-secret-token; content=private clinical text",
      }),
    );
    const audit = await AuditLog.findOne({ entityId: created.id }).exec();
    expect(audit?.redactedSummary).not.toContain("super-secret-token");
    expect(audit?.redactedSummary).not.toContain("private clinical text");
    expect(audit?.redactedSummary).toContain("[REDACTED]");
  });
});
