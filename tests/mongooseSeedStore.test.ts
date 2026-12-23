import { Types } from "mongoose";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AvailabilityRule } from "../src/models/AvailabilityRule.model.js";
import { Clinic } from "../src/models/Clinic.model.js";
import { Department } from "../src/models/Department.model.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { Slot } from "../src/models/Slot.model.js";
import { User } from "../src/models/User.model.js";
import { createMongooseSeedStore } from "../src/seed/mongooseSeedStore.js";
import type { SeedModelName } from "../src/seed/seedRunner.js";

type MockableModel = {
  updateOne: (...args: unknown[]) => unknown;
  findOne: (...args: unknown[]) => unknown;
};

function mockModelPersistence(
  model: MockableModel,
  persistedId: Types.ObjectId,
  upsertedCount: number,
): {
  updateOne: ReturnType<typeof vi.spyOn>;
  findOne: ReturnType<typeof vi.spyOn>;
} {
  const updateOne = vi.spyOn(model, "updateOne").mockResolvedValue({
    upsertedCount,
    upsertedId: upsertedCount === 1 ? persistedId : null,
  } as never);
  const findOne = vi.spyOn(model, "findOne").mockReturnValue({
    lean: () => ({
      exec: async () => ({ _id: persistedId }),
    }),
  } as never);

  return { updateOne, findOne };
}

function expectInsertOnlyCall(
  updateOneSpy: ReturnType<typeof vi.spyOn>,
  filter: Record<string, unknown>,
  document: Record<string, unknown>,
): void {
  expect(updateOneSpy).toHaveBeenCalledTimes(1);
  const call = updateOneSpy.mock.calls[0] as unknown[] | undefined;
  expect(call?.[0]).toEqual(filter);
  expect(call?.[1]).toEqual({ $setOnInsert: document });
  expect(Object.keys(call?.[1] as Record<string, unknown>)).toEqual([
    "$setOnInsert",
  ]);
  expect(call?.[2]).toMatchObject({
    upsert: true,
    timestamps: false,
    runValidators: true,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Mongoose synthetic seed store", () => {
  it("validates and upserts every supported model using $setOnInsert only", async () => {
    const store = createMongooseSeedStore();
    const ids = {
      departmentId: new Types.ObjectId(),
      clinicId: new Types.ObjectId(),
      operatorId: new Types.ObjectId(),
      availabilityRuleId: new Types.ObjectId(),
    };

    const cases: Array<{
      name: SeedModelName;
      model: MockableModel;
      filter: Record<string, unknown>;
      document: Record<string, unknown>;
    }> = [
      {
        name: "Department",
        model: Department,
        filter: { slug: "synthetic-test-department" },
        document: {
          name: "Synthetic Test Department",
          slug: "synthetic-test-department",
        },
      },
      {
        name: "Clinic",
        model: Clinic,
        filter: { slug: "synthetic-test-clinic" },
        document: {
          name: "Synthetic Test Clinic",
          slug: "synthetic-test-clinic",
          address: "Synthetic Address",
          city: "Dhaka",
          location: { type: "Point", coordinates: [90.38, 23.75] },
          departmentIds: [ids.departmentId],
          verificationStatus: "pending",
        },
      },
      {
        name: "User",
        model: User,
        filter: { email: "synthetic.test@caresync.example" },
        document: {
          name: "Synthetic Test User",
          email: "synthetic.test@caresync.example",
          role: "operator",
          status: "active",
          emailVerified: false,
        },
      },
      {
        name: "OperatorProfile",
        model: OperatorProfile,
        filter: { userId: ids.operatorId },
        document: {
          userId: ids.operatorId,
          licenseNumber: "SYNTHETIC-LIC-TEST",
          departmentId: ids.departmentId,
          clinicIds: [ids.clinicId],
          verificationStatus: "pending",
        },
      },
      {
        name: "AvailabilityRule",
        model: AvailabilityRule,
        filter: { operatorId: ids.operatorId, dayOfWeek: 1 },
        document: {
          operatorId: ids.operatorId,
          clinicId: ids.clinicId,
          departmentId: ids.departmentId,
          dayOfWeek: 1,
          startMinute: 540,
          endMinute: 720,
          timezone: "Asia/Dhaka",
          slotDurationMinutes: 30,
          mode: "in_person",
          active: true,
        },
      },
      {
        name: "Slot",
        model: Slot,
        filter: { operatorId: ids.operatorId, startsAt: new Date("2030-01-07T03:00:00.000Z") },
        document: {
          operatorId: ids.operatorId,
          clinicId: ids.clinicId,
          departmentId: ids.departmentId,
          availabilityRuleId: ids.availabilityRuleId,
          startsAt: new Date("2030-01-07T03:00:00.000Z"),
          endsAt: new Date("2030-01-07T03:30:00.000Z"),
          mode: "in_person",
          feePoisha: 150000,
          status: "available",
        },
      },
    ];

    for (const testCase of cases) {
      const persistedId = new Types.ObjectId();
      const { updateOne, findOne } = mockModelPersistence(
        testCase.model,
        persistedId,
        1,
      );

      const result = await store.upsert(
        testCase.name,
        testCase.filter,
        testCase.document,
      );

      expect(result.created).toBe(true);
      expect(result.id.equals(persistedId)).toBe(true);
      expectInsertOnlyCall(updateOne, testCase.filter, testCase.document);
      expect(findOne).toHaveBeenCalledWith(testCase.filter, { _id: 1 });

      vi.restoreAllMocks();
    }
  });

  it("reports created: false for an existing record without modifying it", async () => {
    const store = createMongooseSeedStore();
    const persistedId = new Types.ObjectId();
    const filter = { slug: "synthetic-existing-department" };
    const document = {
      name: "Synthetic Existing Department",
      slug: "synthetic-existing-department",
    };
    const { updateOne } = mockModelPersistence(
      Department,
      persistedId,
      0,
    );

    const result = await store.upsert("Department", filter, document);

    expect(result.created).toBe(false);
    expect(result.id.equals(persistedId)).toBe(true);
    expectInsertOnlyCall(updateOne, filter, document);
  });

  it("validates against the real schema before calling updateOne", async () => {
    const store = createMongooseSeedStore();
    const { updateOne } = mockModelPersistence(
      Department,
      new Types.ObjectId(),
      1,
    );

    await expect(
      store.upsert(
        "Department",
        { slug: "not a valid slug" },
        { name: "", slug: "not a valid slug" },
      ),
    ).rejects.toThrow();

    expect(updateOne).not.toHaveBeenCalled();
  });
});
