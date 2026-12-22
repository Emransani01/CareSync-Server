import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createMongoosePrescriptionRepository } from "../src/clinical/mongoosePrescriptionRepository.js";
import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { Prescription } from "../src/models/Prescription.model.js";

const TEST_DB_NAME = "caresync_prescriptions_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-09-10T08:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let prescriptions: ReturnType<typeof createMongoosePrescriptionRepository>;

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
      "Refusing to run prescription integration test outside the isolated in-memory MongoDB test database.",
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
    Prescription.createIndexes(),
    AuditLog.createIndexes(),
  ]);
  prescriptions = createMongoosePrescriptionRepository();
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
    Prescription.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
});

function command(
  overrides: {
    appointmentId?: string;
    patientId?: string;
    operatorId?: string;
    summary?: string;
  } = {},
) {
  const patientId = overrides.patientId ?? new Types.ObjectId().toString();
  const operatorId = overrides.operatorId ?? new Types.ObjectId().toString();
  return {
    appointmentId:
      overrides.appointmentId ?? new Types.ObjectId().toString(),
    patientId,
    operatorId,
    clinicId: new Types.ObjectId().toString(),
    departmentId: new Types.ObjectId().toString(),
    diagnosis: "Synthetic diagnosis",
    medications: [
      { name: "Amoxicillin", dosage: "500 mg", frequency: "Twice daily" },
    ],
    advice: "Synthetic advice",
    issuedAt: NOW,
    audit: {
      actorType: "user" as const,
      actorId: operatorId,
      actorRole: "operator" as const,
      action: "prescription.issued",
      entityType: "Prescription",
      redactedSummary:
        overrides.summary ?? "Prescription issued; medicationCount=1",
    },
  };
}

describe("prescription Mongoose repository", () => {
  it("persists prescriptions and lists them by patient or operator", async () => {
    const patientId = new Types.ObjectId().toString();
    const operatorId = new Types.ObjectId().toString();
    const appointmentId = new Types.ObjectId().toString();
    const first = await prescriptions.createPrescription(
      command({ patientId, operatorId, appointmentId }),
    );
    const second = await prescriptions.createPrescription(
      command({ patientId, operatorId }),
    );
    await prescriptions.createPrescription(command({}));

    expect(await prescriptions.findPrescriptionById(first.id)).toMatchObject({
      id: first.id,
      patientId,
      operatorId,
      appointmentId,
      medications: [
        { name: "Amoxicillin", dosage: "500 mg", frequency: "Twice daily" },
      ],
    });
    expect(await prescriptions.findPrescriptionById("not-an-id")).toBeNull();

    const byPatient = await prescriptions.listPrescriptionsByPatient({
      patientId,
      skip: 0,
      limit: 10,
    });
    expect(byPatient.totalItems).toBe(2);
    expect(byPatient.items.map((item) => item.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );

    const byOperator = await prescriptions.listPrescriptionsByOperator({
      operatorId,
      skip: 0,
      limit: 10,
    });
    expect(byOperator.totalItems).toBe(2);

    const filtered = await prescriptions.listPrescriptionsByOperator({
      operatorId,
      appointmentId,
      skip: 0,
      limit: 10,
    });
    expect(filtered.items.map((item) => item.id)).toEqual([first.id]);

    const page = await prescriptions.listPrescriptionsByPatient({
      patientId,
      skip: 1,
      limit: 1,
    });
    expect(page.items).toHaveLength(1);
    expect(page.totalItems).toBe(2);

    expect(
      await AuditLog.countDocuments({ action: "prescription.issued" }).exec(),
    ).toBe(3);
  });

  it("redacts secret-like strings in persisted audit summaries", async () => {
    const created = await prescriptions.createPrescription(
      command({
        summary:
          "Prescription issued; token=super-secret-token; content=private medication text",
      }),
    );
    const audit = await AuditLog.findOne({ entityId: created.id }).exec();
    expect(audit?.redactedSummary).not.toContain("super-secret-token");
    expect(audit?.redactedSummary).not.toContain("private medication text");
    expect(audit?.redactedSummary).toContain("[REDACTED]");
  });
});
