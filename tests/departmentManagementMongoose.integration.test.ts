import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import {
  applyDepartmentBootstrap,
  DepartmentBootstrapError,
} from "../src/departments/departmentBootstrap.js";
import { PLATFORM_DEPARTMENTS } from "../src/departments/departmentCatalog.js";
import { createMongooseDepartmentBootstrapStore } from "../src/departments/mongooseDepartmentBootstrapStore.js";
import { createMongooseDepartmentRepository } from "../src/departments/mongooseDepartmentRepository.js";
import { DepartmentAdminService } from "../src/departments/departmentService.js";
import { createMongooseDiscoveryRepository } from "../src/discovery/mongooseDiscoveryRepository.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { Department } from "../src/models/Department.model.js";

const TEST_DB_NAME = "caresync_department_management_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-08-01T10:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;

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
      "Refusing to run department integration test outside the isolated in-memory MongoDB test database.",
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
  const uri = replSet.getUri(TEST_DB_NAME);
  expectedMongoPort = Number(new URL(uri).port);
  await connectDatabase(uri);
}, 60_000);

afterAll(async () => {
  await disconnectDatabase();
  if (replSet) {
    await replSet.stop();
    replSet = undefined;
  }
}, 60_000);

beforeEach(async () => {
  assertIsolatedTestConnection();
  await Promise.all([Department.deleteMany({}), AuditLog.deleteMany({})]);
});

const actor = {
  actorId: new mongoose.Types.ObjectId().toHexString(),
  actorRole: "admin" as const,
};

function createService(): DepartmentAdminService {
  return new DepartmentAdminService({
    repository: createMongooseDepartmentRepository(),
    now: () => NOW,
  });
}

describe("Mongoose department management", () => {
  it("persists create/update/status changes with audit entries", async () => {
    const service = createService();

    const cardiology = await service.createDepartment(actor, {
      name: "Cardiology",
      description: "Heart and cardiovascular care",
      icon: "heart-pulse",
    });
    expect(cardiology).toMatchObject({
      name: "Cardiology",
      slug: "cardiology",
      isActive: true,
    });

    const general = await service.createDepartment(actor, {
      name: "General Medicine",
      slug: "general-medicine",
    });

    const list = await service.listDepartments({ q: "cardio" });
    expect(list.items.map((item) => item.id)).toEqual([cardiology.id]);
    expect(list.pagination.totalItems).toBe(1);

    await expect(
      service.createDepartment(actor, { name: "cardiology" }),
    ).rejects.toMatchObject({
      code: "DEPARTMENT_NAME_ALREADY_EXISTS",
    });
    await expect(
      service.createDepartment(actor, {
        name: "Heart Care",
        slug: "cardiology",
      }),
    ).rejects.toMatchObject({
      code: "DEPARTMENT_SLUG_ALREADY_EXISTS",
    });

    const updated = await service.updateDepartment(
      actor,
      cardiology.id,
      {
        name: "Heart and Vascular",
        slug: "heart-vascular",
        description: null,
      },
    );
    expect(updated).toMatchObject({
      id: cardiology.id,
      name: "Heart and Vascular",
      slug: "heart-vascular",
    });
    expect(updated.description).toBeUndefined();

    const deactivated = await service.deactivateDepartment(
      actor,
      general.id,
      { reason: "Seasonal closure" },
    );
    expect(deactivated.isActive).toBe(false);
    await expect(
      service.deactivateDepartment(actor, general.id, {}),
    ).rejects.toMatchObject({
      code: "DEPARTMENT_STATUS_INVALID_TRANSITION",
    });

    const audits = await AuditLog.find({ entityType: "Department" })
      .sort({ createdAt: 1, _id: 1 })
      .lean()
      .exec();
    expect(audits.map((audit) => audit.action)).toEqual([
      "department.created",
      "department.created",
      "department.updated",
      "department.deactivated",
    ]);
    expect(audits.every((audit) => audit.actorRole === "admin")).toBe(true);
  });

  it("does not commit a department change when its audit entry is invalid", async () => {
    const repository = createMongooseDepartmentRepository();
    const before = await Department.countDocuments({}).exec();

    await expect(
      repository.create({
        name: "Cardiology",
        slug: "cardiology",
        audit: {
          actorType: "user",
          actorId: actor.actorId,
          actorRole: "admin",
          // Exceeds the AuditLog action max length, so the audit insert fails.
          action: "x".repeat(101),
          entityType: "Department",
          redactedSummary: "Synthetic invalid audit",
        },
      }),
    ).rejects.toThrow();

    expect(await Department.countDocuments({}).exec()).toBe(before);
    expect(await AuditLog.countDocuments({}).exec()).toBe(0);
  });
});

describe("public department visibility in Mongoose", () => {
  it("lists and resolves only active departments", async () => {
    const active = await Department.create({
      name: "Cardiology",
      slug: "cardiology",
    });
    const inactive = await Department.create({
      name: "Retired Department",
      slug: "retired-department",
      isActive: false,
    });
    const discovery = createMongooseDiscoveryRepository();

    const list = await discovery.listDepartments({
      sortField: "name",
      sortDirection: "asc",
      skip: 0,
      limit: 50,
    });
    expect(list.items.map((item) => item.id)).toEqual([
      active._id.toString(),
    ]);

    expect(
      await discovery.findDepartmentById(inactive._id.toString()),
    ).toBeNull();
    expect(await discovery.findDepartmentBySlug("retired-department")).toBeNull();
    expect(
      (await discovery.findDepartmentById(active._id.toString()))?.name,
    ).toBe("Cardiology");
  });
});

describe("initial department bootstrap in Mongoose", () => {
  it("is idempotent, preserves admin edits, and refuses name conflicts", async () => {
    const store = createMongooseDepartmentBootstrapStore();

    const first = await applyDepartmentBootstrap(store);
    expect(first.created).toEqual(
      PLATFORM_DEPARTMENTS.map((item) => item.slug),
    );
    expect(first.existing).toEqual([]);

    const second = await applyDepartmentBootstrap(store);
    expect(second.created).toEqual([]);
    expect(second.existing).toHaveLength(6);
    expect(await Department.countDocuments({}).exec()).toBe(6);

    await Department.updateOne(
      { slug: "cardiology" },
      { $set: { name: "Heart and Vascular Center" } },
    ).exec();
    await applyDepartmentBootstrap(store);
    expect(
      (await Department.findOne({ slug: "cardiology" }).exec())?.name,
    ).toBe("Heart and Vascular Center");

    await Department.deleteOne({ slug: "neurology" }).exec();
    await Department.create({
      name: "Neurology",
      slug: "brain-and-nerve",
    });
    await expect(applyDepartmentBootstrap(store)).rejects.toBeInstanceOf(
      DepartmentBootstrapError,
    );
    expect(await Department.countDocuments({ slug: "neurology" }).exec()).toBe(
      0,
    );
  });
});
