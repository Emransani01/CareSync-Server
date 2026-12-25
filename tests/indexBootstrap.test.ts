import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseTopology,
} from "../src/config/database.js";
import { getHealthReadiness } from "../src/health/readiness.js";
import {
  applyIndexBootstrap,
  planIndexBootstrap,
} from "../src/indexes/indexBootstrap.js";
import { INDEX_BOOTSTRAP_MODELS } from "../src/indexes/indexCatalog.js";
import { resetIndexReadinessCache } from "../src/indexes/indexReadiness.js";
import { Appointment } from "../src/models/Appointment.model.js";
import { Department } from "../src/models/Department.model.js";
import { IdempotencyRecord } from "../src/models/IdempotencyRecord.model.js";
import { Payment } from "../src/models/Payment.model.js";
import { PaymentRecovery } from "../src/models/PaymentRecovery.model.js";
import { RefreshSession } from "../src/models/RefreshSession.model.js";
import { Refund } from "../src/models/Refund.model.js";
import { ScheduleLock } from "../src/models/ScheduleLock.model.js";
import { User } from "../src/models/User.model.js";
import { parseIndexCliMode } from "../src/scripts/bootstrapIndexes.js";

const TEST_DB_NAME = "caresync_index_bootstrap_test";

const EXPECTED_MODEL_NAMES = [
  "AIConversation",
  "Appointment",
  "AuditLog",
  "AvailabilityRule",
  "Clinic",
  "ClinicalRecord",
  "ConsultationNote",
  "Department",
  "Favorite",
  "IdempotencyRecord",
  "MedicalDocument",
  "Notification",
  "OperatorProfile",
  "Payment",
  "PaymentRecovery",
  "Prescription",
  "RefreshSession",
  "Refund",
  "Review",
  "ScheduleLock",
  "Slot",
  "SupportTicket",
  "User",
  "VerificationDocument",
];

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;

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
}, 180_000);

afterAll(async () => {
  const memoryServer = replSet;
  try {
    if (
      memoryServer &&
      expectedMongoPort > 0 &&
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME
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
  await mongoose.connection.dropDatabase();
});

function objectId(): Types.ObjectId {
  return new Types.ObjectId();
}

describe("index catalog", () => {
  it("enumerates every registered model and explicitly named schema index", () => {
    const modelNames = INDEX_BOOTSTRAP_MODELS.map((model) => model.modelName);
    const collectionNames = INDEX_BOOTSTRAP_MODELS.map(
      (model) => model.collection.collectionName,
    );
    const modelFiles = readdirSync(
      fileURLToPath(new URL("../src/models", import.meta.url)),
    )
      .filter((fileName) => fileName.endsWith(".model.ts"))
      .map((fileName) => fileName.replace(/\.model\.ts$/, ""))
      .sort();

    expect(modelNames).toEqual(EXPECTED_MODEL_NAMES);
    expect(modelFiles).toEqual([...EXPECTED_MODEL_NAMES].sort());
    expect(new Set(collectionNames).size).toBe(24);
    expect(INDEX_BOOTSTRAP_MODELS.every((model) => model.schema.options.autoIndex === false)).toBe(
      true,
    );

    const indexes = INDEX_BOOTSTRAP_MODELS.flatMap((model) =>
      model.schema.indexes().map(([fields, options]) => ({
        modelName: model.modelName,
        fields: Object.keys(fields),
        name: options.name,
        unique: options.unique === true || Array.isArray(options.unique),
        ttl: options.expireAfterSeconds !== undefined,
      })),
    );

    expect(indexes).toHaveLength(83);
    expect(indexes.filter((index) => index.unique)).toHaveLength(25);
    expect(indexes.every((index) => typeof index.name === "string" && index.name.length > 0)).toBe(
      true,
    );
    expect(indexes.filter((index) => index.ttl)).toEqual([
      expect.objectContaining({
        modelName: "RefreshSession",
        name: "ttl_refresh_sessions_expires_at",
        ttl: true,
      }),
    ]);
  });

  it("keeps idempotency financial scopes separate and without TTL or expiry fields", () => {
    const indexes = IdempotencyRecord.schema.indexes();
    expect(indexes).toEqual([
      [
        { scope: 1, userId: 1, key: 1 },
        { unique: true, name: "uniq_idempotency_scope_user_key" },
      ],
    ]);
    expect(indexes.some(([, options]) => options.expireAfterSeconds !== undefined)).toBe(false);
    expect(IdempotencyRecord.schema.path("expiresAt")).toBeUndefined();
  });
});

describe("index bootstrap planning", () => {
  it("reports every declared index as missing on an empty database without creating anything", async () => {
    const plan = await planIndexBootstrap();

    expect(plan.totals).toEqual({
      models: 24,
      declaredIndexes: 83,
      present: 0,
      missing: 83,
      conflicts: 0,
      duplicateBlockers: 0,
      retainedExisting: 0,
    });
    expect(plan.missing.every((entry) => entry.status === "missing")).toBe(true);
    expect(plan.conflicts).toEqual([]);
    expect(plan.duplicateBlockers).toEqual([]);

    const db = mongoose.connection.db;
    if (!db) {
      throw new Error("Expected a connected MongoDB database.");
    }
    const collections = await db
      .listCollections({}, { nameOnly: true })
      .toArray();
    expect(collections).toEqual([]);
  }, 30_000);
});

describe("index bootstrap apply", () => {
  it("creates all missing indexes, preserves non-declared indexes, and is repeatable", async () => {
    await User.collection.createIndex(
      { name: 1 },
      { name: "legacy_users_name_idx" },
    );

    const initialPlan = await planIndexBootstrap();
    expect(initialPlan.totals.retainedExisting).toBe(1);
    expect(initialPlan.retainedExisting).toEqual([
      {
        modelName: "User",
        collectionName: "users",
        indexName: "legacy_users_name_idx",
      },
    ]);

    const firstApply = await applyIndexBootstrap();
    expect(firstApply.status).toBe("applied");
    expect(firstApply.created).toHaveLength(83);
    expect(firstApply.plan.totals).toEqual({
      models: 24,
      declaredIndexes: 83,
      present: 83,
      missing: 0,
      conflicts: 0,
      duplicateBlockers: 0,
      retainedExisting: 1,
    });

    const userIndexes = await User.collection.listIndexes().toArray();
    expect(userIndexes.map((index) => index.name).sort()).toEqual(
      ["_id_", "legacy_users_name_idx", "uniq_users_email", "uniq_users_google_id"].sort(),
    );
    const departmentIndexes = await Department.collection
      .listIndexes()
      .toArray();
    expect(
      departmentIndexes.find((index) => index.name === "uniq_departments_name")
        ?.collation,
    ).toMatchObject({ locale: "en", strength: 2 });

    const secondPlan = await planIndexBootstrap();
    expect(secondPlan.totals.missing).toBe(0);
    expect(secondPlan.totals.conflicts).toBe(0);
    expect(secondPlan.totals.duplicateBlockers).toBe(0);

    const secondApply = await applyIndexBootstrap();
    expect(secondApply.status).toBe("ok");
    expect(secondApply.created).toEqual([]);
    expect(
      (await User.collection.listIndexes().toArray()).some(
        (index) => index.name === "legacy_users_name_idx",
      ),
    ).toBe(true);
  }, 30_000);

  it("creates sparse, partial, collation, and TTL indexes and enforces their constraints", async () => {
    const applied = await applyIndexBootstrap();
    expect(applied.status).toBe("applied");

    const userId = objectId();
    const sharedRecord = {
      userId,
      key: "shared-key",
      requestHash: "hash",
      resourceType: "Payment",
      resourceId: objectId(),
    };
    await IdempotencyRecord.create([
      { ...sharedRecord, scope: "payment.initiate" },
      { ...sharedRecord, scope: "appointment.create" },
    ]);
    await expect(
      IdempotencyRecord.create({
        ...sharedRecord,
        scope: "payment.initiate",
      }),
    ).rejects.toMatchObject({ code: 11000 });

    const pendingAppointmentId = objectId();
    const sparsePayment = {
      appointmentId: objectId(),
      patientId: objectId(),
      operatorId: objectId(),
      amountPoisha: 50000,
      currency: "BDT",
      method: "stripe",
      status: "pending",
      refundedAmountPoisha: 0,
    };
    await Payment.collection.insertMany([
      { ...sparsePayment, appointmentId: pendingAppointmentId, _id: objectId() },
      { ...sparsePayment, appointmentId: objectId(), _id: objectId() },
      { ...sparsePayment, appointmentId: objectId(), _id: objectId(), tranId: "tran-unique-1" },
    ]);
    // One pending payment per appointment is enforced by the partial unique
    // index; a later failed attempt for the same appointment is allowed.
    await expect(
      Payment.collection.insertOne({
        ...sparsePayment,
        appointmentId: pendingAppointmentId,
        _id: objectId(),
      }),
    ).rejects.toMatchObject({ code: 11000 });
    await Payment.collection.insertOne({
      ...sparsePayment,
      appointmentId: pendingAppointmentId,
      status: "failed",
      _id: objectId(),
    });
    await expect(
      Payment.collection.insertOne({
        ...sparsePayment,
        appointmentId: objectId(),
        _id: objectId(),
        tranId: "tran-unique-1",
      }),
    ).rejects.toMatchObject({ code: 11000 });

    const slotId = objectId();
    await Appointment.collection.insertOne({
      _id: objectId(),
      slotId,
      status: "pending",
    });
    await expect(
      Appointment.collection.insertOne({
        _id: objectId(),
        slotId,
        status: "confirmed",
      }),
    ).rejects.toMatchObject({ code: 11000 });
    await Appointment.collection.insertOne({
      _id: objectId(),
      slotId,
      status: "cancelled",
    });

    await Department.collection.insertOne({
      _id: objectId(),
      name: "Cardiology",
      slug: "cardiology-a",
    });
    await expect(
      Department.collection.insertOne({
        _id: objectId(),
        name: "cardiology",
        slug: "cardiology-b",
      }),
    ).rejects.toMatchObject({ code: 11000 });

    const ttlIndex = (
      await RefreshSession.collection.listIndexes().toArray()
    ).find((index) => index.name === "ttl_refresh_sessions_expires_at");
    expect(ttlIndex?.expireAfterSeconds).toBe(0);

    for (const model of [
      IdempotencyRecord,
      Payment,
      PaymentRecovery,
      Refund,
      ScheduleLock,
    ]) {
      const indexes = await model.collection.listIndexes().toArray();
      expect(
        indexes.some((index) => index.expireAfterSeconds !== undefined),
      ).toBe(false);
    }
  }, 30_000);

  it("respects partial and sparse filters during duplicate preflight", async () => {
    const slotId = objectId();
    await Appointment.collection.insertMany([
      { _id: objectId(), slotId, status: "cancelled" },
      { _id: objectId(), slotId, status: "cancelled" },
    ]);
    const sharedPayment = {
      appointmentId: objectId(),
      patientId: objectId(),
      operatorId: objectId(),
      amountPoisha: 50000,
      currency: "BDT",
      method: "stripe",
      status: "pending",
      refundedAmountPoisha: 0,
    };
    await Payment.collection.insertMany([
      { ...sharedPayment, _id: objectId() },
      { ...sharedPayment, status: "failed", _id: objectId() },
    ]);

    const plan = await planIndexBootstrap();
    expect(plan.duplicateBlockers).toEqual([]);
    expect(
      plan.missing.find(
        (entry) => entry.indexName === "uniq_appointments_active_slot",
      )?.duplicateKeyCount,
    ).toBeUndefined();
    expect(
      plan.missing.find((entry) => entry.indexName === "uniq_payments_tran_id")
        ?.duplicateKeyCount,
    ).toBeUndefined();

    const applied = await applyIndexBootstrap();
    expect(applied.status).toBe("applied");
    expect(await Appointment.collection.countDocuments({ slotId })).toBe(2);
    expect(
      await Payment.collection.countDocuments({
        appointmentId: sharedPayment.appointmentId,
      }),
    ).toBe(2);
  }, 30_000);

  it("flags duplicate pending payments for one appointment", async () => {
    const appointmentId = objectId();
    const payment = {
      appointmentId,
      patientId: objectId(),
      operatorId: objectId(),
      amountPoisha: 50000,
      currency: "BDT",
      method: "stripe",
      status: "pending",
      refundedAmountPoisha: 0,
    };
    await Payment.collection.insertMany([
      { ...payment, _id: objectId() },
      { ...payment, _id: objectId() },
    ]);

    const plan = await planIndexBootstrap();
    const blocker = plan.duplicateBlockers.find(
      (entry) =>
        entry.indexName === "uniq_payments_one_pending_per_appointment",
    );
    expect(blocker).toMatchObject({
      modelName: "Payment",
      unique: true,
      duplicateKeyCount: 1,
      duplicateDocumentCount: 2,
    });
  }, 30_000);

  it("flags duplicate active appointment slots while ignoring cancelled duplicates", async () => {
    const slotId = objectId();
    await Appointment.collection.insertMany([
      { _id: objectId(), slotId, status: "pending" },
      { _id: objectId(), slotId, status: "confirmed" },
    ]);

    const plan = await planIndexBootstrap();
    const appointmentEntry = plan.duplicateBlockers.find(
      (entry) => entry.indexName === "uniq_appointments_active_slot",
    );
    expect(appointmentEntry).toMatchObject({
      status: "missing",
      duplicateKeyCount: 1,
      duplicateDocumentCount: 2,
    });

    const applied = await applyIndexBootstrap();
    expect(applied.status).toBe("blocked");
    expect(applied.created).toEqual([]);
    expect(await Appointment.collection.countDocuments({ slotId })).toBe(2);
  }, 30_000);

  it("blocks apply with no changes when duplicate data would violate unique indexes", async () => {
    const userId = objectId();
    await IdempotencyRecord.collection.insertMany([
      {
        _id: objectId(),
        scope: "payment.initiate",
        userId,
        key: "duplicate-key",
        requestHash: "hash-a",
        resourceType: "Payment",
        resourceId: objectId(),
      },
      {
        _id: objectId(),
        scope: "payment.initiate",
        userId,
        key: "duplicate-key",
        requestHash: "hash-b",
        resourceType: "Payment",
        resourceId: objectId(),
      },
    ]);
    await Department.collection.insertMany([
      { _id: objectId(), name: "Cardiology", slug: "cardiology-a" },
      { _id: objectId(), name: "cardiology", slug: "cardiology-b" },
    ]);

    const plan = await planIndexBootstrap();
    expect(plan.conflicts).toEqual([]);
    expect(plan.totals.duplicateBlockers).toBe(2);

    const idempotencyEntry = plan.missing.find(
      (entry) => entry.indexName === "uniq_idempotency_scope_user_key",
    );
    expect(idempotencyEntry).toMatchObject({
      status: "missing",
      duplicateKeyCount: 1,
      duplicateDocumentCount: 2,
    });
    const departmentEntry = plan.missing.find(
      (entry) => entry.indexName === "uniq_departments_name",
    );
    expect(departmentEntry).toMatchObject({
      status: "missing",
      duplicateKeyCount: 1,
      duplicateDocumentCount: 2,
    });

    const applied = await applyIndexBootstrap();
    expect(applied.status).toBe("blocked");
    expect(applied.created).toEqual([]);

    expect(
      await IdempotencyRecord.collection.countDocuments({ key: "duplicate-key" }),
    ).toBe(2);
    expect(await Department.collection.countDocuments({})).toBe(2);
    await expect(
      User.collection.listIndexes().toArray(),
    ).rejects.toMatchObject({
      code: 26,
    });
  }, 30_000);

  it("blocks apply without modifying an existing index whose name conflicts", async () => {
    await User.collection.createIndex(
      { email: 1 },
      { name: "uniq_users_email", unique: false },
    );

    const plan = await planIndexBootstrap();
    const conflict = plan.conflicts.find(
      (entry) => entry.indexName === "uniq_users_email",
    );
    expect(conflict).toMatchObject({
      modelName: "User",
      collectionName: "users",
      indexName: "uniq_users_email",
      status: "conflict",
    });
    expect(plan.totals.conflicts).toBe(1);

    const applied = await applyIndexBootstrap();
    expect(applied.status).toBe("blocked");
    expect(applied.created).toEqual([]);

    const indexes = await User.collection.listIndexes().toArray();
    expect(indexes).toHaveLength(2);
    const existing = indexes.find((index) => index.name === "uniq_users_email");
    expect(existing?.unique).not.toBe(true);
  }, 30_000);

  it("blocks apply without modifying an existing index that uses the same keys under another name", async () => {
    await User.collection.createIndex(
      { email: 1 },
      { name: "legacy_users_email_idx", unique: true },
    );

    const plan = await planIndexBootstrap();
    const conflict = plan.conflicts.find(
      (entry) => entry.indexName === "uniq_users_email",
    );
    expect(conflict?.status).toBe("conflict");
    expect(conflict?.reason).toContain("same key pattern");

    const applied = await applyIndexBootstrap();
    expect(applied.status).toBe("blocked");
    expect(applied.created).toEqual([]);

    const indexes = await User.collection.listIndexes().toArray();
    expect(indexes.map((index) => index.name).sort()).toEqual(
      ["_id_", "legacy_users_email_idx"].sort(),
    );
  }, 30_000);
});

describe("health readiness integration", () => {
  it("detects replica-set topology and gates readiness on read-only index verification", async () => {
    expect(await getDatabaseTopology()).toEqual({
      topology: "replica_set",
      writablePrimary: true,
    });

    resetIndexReadinessCache();
    const before = await getHealthReadiness();
    expect(before).toMatchObject({
      database: "connected",
      topology: { topology: "replica_set", writablePrimary: true },
      indexes: { status: "missing", missing: 83 },
      ready: false,
    });

    const applied = await applyIndexBootstrap();
    expect(applied.status).toBe("applied");
    expect(applied.created).toHaveLength(83);

    resetIndexReadinessCache();
    const after = await getHealthReadiness();
    expect(after).toMatchObject({
      database: "connected",
      topology: { topology: "replica_set", writablePrimary: true },
      indexes: {
        status: "ready",
        declaredIndexes: 83,
        present: 83,
        missing: 0,
        conflicts: 0,
        duplicateBlockers: 0,
      },
      ready: true,
    });
  }, 60_000);
});

describe("index bootstrap CLI arguments", () => {
  it("parses read-only and apply modes and rejects unsupported arguments", () => {
    expect(parseIndexCliMode([])).toBe("plan");
    expect(parseIndexCliMode(["--plan"])).toBe("plan");
    expect(parseIndexCliMode(["--dry-run"])).toBe("plan");
    expect(parseIndexCliMode(["--verify"])).toBe("verify");
    expect(parseIndexCliMode(["--apply"])).toBe("apply");
    expect(() => parseIndexCliMode(["--apply", "--verify"])).toThrow(
      /only one of --plan, --verify, or --apply/,
    );
    expect(() => parseIndexCliMode(["--drop"])).toThrow(
      /Unsupported argument/,
    );
  });
});
