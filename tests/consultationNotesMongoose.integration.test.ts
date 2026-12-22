import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createMongooseConsultationNoteRepository } from "../src/clinical/mongooseConsultationNoteRepository.js";
import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { ConsultationNote } from "../src/models/ConsultationNote.model.js";

const TEST_DB_NAME = "caresync_consultation_notes_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-09-10T08:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let notes: ReturnType<typeof createMongooseConsultationNoteRepository>;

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
      "Refusing to run consultation note integration test outside the isolated in-memory MongoDB test database.",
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
    ConsultationNote.createIndexes(),
    AuditLog.createIndexes(),
  ]);
  notes = createMongooseConsultationNoteRepository();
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
    ConsultationNote.deleteMany({}),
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
    content: "Synthetic consultation note content.",
    now: NOW,
    audit: {
      actorType: "user" as const,
      actorId: operatorId,
      actorRole: "operator" as const,
      action: "consultation_note.created",
      entityType: "ConsultationNote",
      redactedSummary:
        overrides.summary ?? "Consultation note created; contentLength=34",
    },
  };
}

describe("consultation note Mongoose repository", () => {
  it("persists one note per appointment with audit pairing and ownership-scoped updates", async () => {
    const patientId = new Types.ObjectId().toString();
    const operatorId = new Types.ObjectId().toString();
    const appointmentId = new Types.ObjectId().toString();
    const created = await notes.createNote(
      command({ patientId, operatorId, appointmentId }),
    );
    expect(created).not.toBeNull();
    const note = created!;
    expect(await notes.findNoteByAppointmentId(appointmentId)).toMatchObject({
      id: note.id,
      patientId,
      operatorId,
    });

    // Duplicate appointment note is rejected by the unique index.
    expect(
      await notes.createNote(command({ patientId, operatorId, appointmentId })),
    ).toBeNull();

    const foreignUpdate = await notes.updateNote({
      noteId: note.id,
      operatorId: new Types.ObjectId().toString(),
      content: "Injected",
      now: NOW,
      audit: {
        actorType: "user",
        actorId: operatorId,
        actorRole: "operator",
        action: "consultation_note.updated",
        entityType: "ConsultationNote",
        entityId: note.id,
        redactedSummary: "Consultation note updated",
      },
    });
    expect(foreignUpdate).toBeNull();

    const updated = await notes.updateNote({
      noteId: note.id,
      operatorId,
      content: "Updated note content.",
      now: NOW,
      audit: {
        actorType: "user",
        actorId: operatorId,
        actorRole: "operator",
        action: "consultation_note.updated",
        entityType: "ConsultationNote",
        entityId: note.id,
        redactedSummary: "Consultation note updated",
      },
    });
    expect(updated?.content).toBe("Updated note content.");

    const byPatient = await notes.listNotesByPatient({
      patientId,
      skip: 0,
      limit: 10,
    });
    expect(byPatient.items.map((item) => item.id)).toEqual([note.id]);
    const byOperator = await notes.listNotesByOperator({
      operatorId,
      appointmentId,
      skip: 0,
      limit: 10,
    });
    expect(byOperator.items.map((item) => item.id)).toEqual([note.id]);

    expect(await notes.findNoteById("not-an-id")).toBeNull();
    expect(
      await AuditLog.countDocuments({ entityId: new Types.ObjectId(note.id) })
        .exec(),
    ).toBe(2);
  });

  it("redacts secret-like strings in persisted audit summaries", async () => {
    const created = await notes.createNote(
      command({
        summary:
          "Consultation note created; token=super-secret-token; content=private clinical text",
      }),
    );
    const audit = await AuditLog.findOne({ entityId: created?.id }).exec();
    expect(audit?.redactedSummary).not.toContain("super-secret-token");
    expect(audit?.redactedSummary).not.toContain("private clinical text");
    expect(audit?.redactedSummary).toContain("[REDACTED]");
  });
});
