import { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  SYNTHETIC_AVAILABILITY_RULES,
  SYNTHETIC_CLINICS,
  SYNTHETIC_DEPARTMENTS,
  SYNTHETIC_OPERATOR_PROFILES,
  SYNTHETIC_SLOTS,
  SYNTHETIC_USERS,
} from "../src/seed/fixtures.js";
import { SeedError } from "../src/seed/seedError.js";
import {
  runSyntheticSeed,
  runSyntheticSeedFromEnvironment,
  SEED_MODEL_ORDER,
  type SeedStore,
} from "../src/seed/seedRunner.js";
import { InMemorySeedStore } from "./helpers/inMemorySeedStore.js";

const EXPECTED_MODEL_COUNTS = {
  Department: SYNTHETIC_DEPARTMENTS.length,
  Clinic: SYNTHETIC_CLINICS.length,
  User: SYNTHETIC_USERS.length,
  OperatorProfile: SYNTHETIC_OPERATOR_PROFILES.length,
  AvailabilityRule: SYNTHETIC_AVAILABILITY_RULES.length,
  Slot: SYNTHETIC_SLOTS.length,
} as const;

const TOTAL_FIXTURES = Object.values(EXPECTED_MODEL_COUNTS).reduce(
  (total, count) => total + count,
  0,
);

function findBy(
  records: ReadonlyArray<Record<string, unknown>>,
  field: string,
  value: unknown,
): Record<string, unknown> {
  const matching = records.filter((record) => record[field] === value);
  expect(matching).toHaveLength(1);
  return matching[0] as Record<string, unknown>;
}

function recordId(record: Record<string, unknown>): Types.ObjectId {
  expect(record._id).toBeInstanceOf(Types.ObjectId);
  return record._id as Types.ObjectId;
}

function expectIdList(
  value: unknown,
  expected: readonly Types.ObjectId[],
): void {
  expect(Array.isArray(value)).toBe(true);
  const ids = value as Types.ObjectId[];
  expect(ids).toHaveLength(expected.length);
  ids.forEach((id, index) => {
    expect(id).toBeInstanceOf(Types.ObjectId);
    expect(id.equals(expected[index] as Types.ObjectId)).toBe(true);
  });
}

function snapshotRecords(
  store: InMemorySeedStore,
): Record<string, string> {
  return Object.fromEntries(
    SEED_MODEL_ORDER.map((model) => [
      model,
      JSON.stringify(store.records(model)),
    ]),
  );
}

describe("synthetic seed runner", () => {
  it("upserts all fixtures once in dependency order with accurate summaries", async () => {
    const store = new InMemorySeedStore();

    const summary = await runSyntheticSeed(store);

    expect(summary.totalProcessed).toBe(TOTAL_FIXTURES);
    expect(summary.totalCreated).toBe(TOTAL_FIXTURES);
    expect(summary.totalExisting).toBe(0);
    expect(summary.models).toEqual(
      SEED_MODEL_ORDER.map((model) => ({
        model,
        processed: EXPECTED_MODEL_COUNTS[model],
        created: EXPECTED_MODEL_COUNTS[model],
        existing: 0,
      })),
    );

    const expectedSequence = SEED_MODEL_ORDER.flatMap((model) =>
      Array.from({ length: EXPECTED_MODEL_COUNTS[model] }, () => model),
    );
    expect(store.upsertCalls.map((call) => call.model)).toEqual(
      expectedSequence,
    );

    for (const model of SEED_MODEL_ORDER) {
      expect(store.count(model)).toBe(EXPECTED_MODEL_COUNTS[model]);
    }
    expect(store.totalCount()).toBe(TOTAL_FIXTURES);
  });

  it("resolves fixture references to persisted record ids in later models", async () => {
    const store = new InMemorySeedStore();
    await runSyntheticSeed(store);

    const departments = store.records("Department");
    const clinics = store.records("Clinic");
    const users = store.records("User");
    const profiles = store.records("OperatorProfile");
    const rules = store.records("AvailabilityRule");
    const slots = store.records("Slot");

    const cardiologyId = recordId(
      findBy(departments, "slug", "synthetic-cardiology"),
    );
    const generalMedicineId = recordId(
      findBy(departments, "slug", "synthetic-general-medicine"),
    );
    const dhanmondi = findBy(
      clinics,
      "slug",
      "synthetic-demo-clinic-dhanmondi",
    );
    const uttara = findBy(clinics, "slug", "synthetic-demo-clinic-uttara");
    const dhanmondiId = recordId(dhanmondi);
    const uttaraId = recordId(uttara);

    expectIdList(dhanmondi.departmentIds, [cardiologyId, generalMedicineId]);
    expectIdList(uttara.departmentIds, [generalMedicineId]);

    const operatorOne = findBy(
      users,
      "email",
      "synthetic.operator.one@caresync.example",
    );
    const operatorTwo = findBy(
      users,
      "email",
      "synthetic.operator.two@caresync.example",
    );
    const patientOne = findBy(
      users,
      "email",
      "synthetic.patient.one@caresync.example",
    );
    const operatorOneId = recordId(operatorOne);
    const operatorTwoId = recordId(operatorTwo);
    expect(recordId(patientOne)).toBeInstanceOf(Types.ObjectId);

    for (const user of users) {
      expect(user.passwordHash).toBeUndefined();
      expect(user.googleId).toBeUndefined();
    }

    const profileOne = findBy(
      profiles,
      "licenseNumber",
      "SYNTHETIC-LIC-0001",
    );
    const profileTwo = findBy(
      profiles,
      "licenseNumber",
      "SYNTHETIC-LIC-0002",
    );
    expect((profileOne.userId as Types.ObjectId).equals(operatorOneId)).toBe(
      true,
    );
    expect(
      (profileOne.departmentId as Types.ObjectId).equals(cardiologyId),
    ).toBe(true);
    expectIdList(profileOne.clinicIds, [dhanmondiId]);

    expect((profileTwo.userId as Types.ObjectId).equals(operatorTwoId)).toBe(
      true,
    );
    expect(
      (profileTwo.departmentId as Types.ObjectId).equals(generalMedicineId),
    ).toBe(true);
    expectIdList(profileTwo.clinicIds, [dhanmondiId, uttaraId]);

    const mondayRule = findBy(rules, "dayOfWeek", 1);
    expect((mondayRule.operatorId as Types.ObjectId).equals(operatorOneId)).toBe(
      true,
    );
    expect((mondayRule.clinicId as Types.ObjectId).equals(dhanmondiId)).toBe(
      true,
    );
    expect(
      (mondayRule.departmentId as Types.ObjectId).equals(cardiologyId),
    ).toBe(true);

    for (const slot of slots) {
      expect(slot.operatorId).toBeInstanceOf(Types.ObjectId);
      expect(slot.clinicId).toBeInstanceOf(Types.ObjectId);
      expect(slot.departmentId).toBeInstanceOf(Types.ObjectId);
      expect(slot.availabilityRuleId).toBeInstanceOf(Types.ObjectId);

      const matchingRule = rules.find(
        (rule) =>
          (rule._id as Types.ObjectId).equals(
            slot.availabilityRuleId as Types.ObjectId,
          ),
      );
      expect(matchingRule).toBeDefined();
      expect(
        (slot.operatorId as Types.ObjectId).equals(
          matchingRule?.operatorId as Types.ObjectId,
        ),
      ).toBe(true);
      expect(
        (slot.clinicId as Types.ObjectId).equals(
          matchingRule?.clinicId as Types.ObjectId,
        ),
      ).toBe(true);
      expect(
        (slot.departmentId as Types.ObjectId).equals(
          matchingRule?.departmentId as Types.ObjectId,
        ),
      ).toBe(true);
    }
  });

  it("is idempotent across repeated runs without duplicates or count increases", async () => {
    const store = new InMemorySeedStore();

    const first = await runSyntheticSeed(store);
    expect(first.totalCreated).toBe(TOTAL_FIXTURES);

    const countsAfterFirst = Object.fromEntries(
      SEED_MODEL_ORDER.map((model) => [model, store.count(model)]),
    );
    const snapshotAfterFirst = snapshotRecords(store);

    const second = await runSyntheticSeed(store);
    expect(second.totalProcessed).toBe(TOTAL_FIXTURES);
    expect(second.totalCreated).toBe(0);
    expect(second.totalExisting).toBe(TOTAL_FIXTURES);
    expect(second.models).toEqual(
      SEED_MODEL_ORDER.map((model) => ({
        model,
        processed: EXPECTED_MODEL_COUNTS[model],
        created: 0,
        existing: EXPECTED_MODEL_COUNTS[model],
      })),
    );

    const third = await runSyntheticSeed(store);
    expect(third.totalCreated).toBe(0);
    expect(third.totalExisting).toBe(TOTAL_FIXTURES);

    const countsAfterThird = Object.fromEntries(
      SEED_MODEL_ORDER.map((model) => [model, store.count(model)]),
    );
    const snapshotAfterThird = snapshotRecords(store);

    expect(countsAfterThird).toEqual(countsAfterFirst);
    expect(snapshotAfterThird).toEqual(snapshotAfterFirst);
    expect(store.totalCount()).toBe(TOTAL_FIXTURES);
  });

  it("does not overwrite existing matching records or delete unrelated records", async () => {
    const store = new InMemorySeedStore();

    const fixedCreatedAt = new Date("2024-05-06T07:08:09.000Z");
    const fixedUpdatedAt = new Date("2024-06-07T08:09:10.000Z");

    const existingDepartmentId = store.preload("Department", {
      name: "Existing Local Cardiology Name",
      slug: "synthetic-cardiology",
      description: "Pre-existing local record that must not be overwritten.",
      icon: "existing-icon",
      createdAt: fixedCreatedAt,
      updatedAt: fixedUpdatedAt,
    });
    const existingOperatorOneId = store.preload("User", {
      name: "Existing Local Operator One",
      email: "synthetic.operator.one@caresync.example",
      role: "operator",
      status: "active",
      emailVerified: true,
      createdAt: fixedCreatedAt,
      updatedAt: fixedUpdatedAt,
    });
    const existingSlotStartsAt = new Date("2030-01-07T03:00:00.000Z");
    const preloadedSlotId = store.preload("Slot", {
      operatorId: existingOperatorOneId,
      clinicId: new Types.ObjectId(),
      departmentId: new Types.ObjectId(),
      availabilityRuleId: new Types.ObjectId(),
      startsAt: existingSlotStartsAt,
      endsAt: new Date("2030-01-07T03:45:00.000Z"),
      mode: "in_person",
      feePoisha: 999900,
      status: "booked",
      createdAt: fixedCreatedAt,
      updatedAt: fixedUpdatedAt,
    });

    const unrelatedDepartmentId = store.preload("Department", {
      name: "Unrelated Existing Department",
      slug: "unrelated-existing-department",
      createdAt: fixedCreatedAt,
      updatedAt: fixedUpdatedAt,
    });
    const unrelatedClinicId = store.preload("Clinic", {
      name: "Unrelated Existing Clinic",
      slug: "unrelated-existing-clinic",
      address: "Unrelated Address",
      city: "Dhaka",
      departmentIds: [unrelatedDepartmentId],
      amenities: ["Unrelated Amenity"],
      verificationStatus: "verified",
      createdAt: fixedCreatedAt,
      updatedAt: fixedUpdatedAt,
    });
    const unrelatedUserId = store.preload("User", {
      name: "Unrelated Existing Person",
      email: "unrelated.person@example.org",
      role: "admin",
      status: "active",
      emailVerified: true,
      createdAt: fixedCreatedAt,
      updatedAt: fixedUpdatedAt,
    });

    const findById = (
      model: Parameters<InMemorySeedStore["records"]>[0],
      id: Types.ObjectId,
    ): Record<string, unknown> | undefined =>
      store
        .records(model)
        .find((record) => recordId(record).equals(id));

    const snapshotUnrelated = (): string =>
      JSON.stringify({
        department: findById("Department", unrelatedDepartmentId),
        clinic: findById("Clinic", unrelatedClinicId),
        user: findById("User", unrelatedUserId),
        otherUser: findById("User", existingOperatorOneId),
        slot: findById("Slot", preloadedSlotId),
      });

    const unrelatedSnapshotBefore = snapshotUnrelated();

    const summary = await runSyntheticSeed(store);

    // Three matching fixtures already existed: one Department, one User, and
    // one Slot with the same natural key (operator + start time).
    expect(summary.totalProcessed).toBe(TOTAL_FIXTURES);
    expect(summary.totalCreated).toBe(TOTAL_FIXTURES - 3);
    expect(summary.totalExisting).toBe(3);
    expect(summary.models[0]).toEqual({
      model: "Department",
      processed: SYNTHETIC_DEPARTMENTS.length,
      created: SYNTHETIC_DEPARTMENTS.length - 1,
      existing: 1,
    });
    expect(summary.models.find((item) => item.model === "User")).toEqual({
      model: "User",
      processed: SYNTHETIC_USERS.length,
      created: SYNTHETIC_USERS.length - 1,
      existing: 1,
    });
    expect(summary.models.find((item) => item.model === "Slot")).toEqual({
      model: "Slot",
      processed: SYNTHETIC_SLOTS.length,
      created: SYNTHETIC_SLOTS.length - 1,
      existing: 1,
    });

    const department = findBy(
      store.records("Department"),
      "slug",
      "synthetic-cardiology",
    );
    expect(recordId(department).equals(existingDepartmentId)).toBe(true);
    expect(department.name).toBe("Existing Local Cardiology Name");
    expect(department.icon).toBe("existing-icon");
    expect(department.description).toBe(
      "Pre-existing local record that must not be overwritten.",
    );
    expect((department.createdAt as Date).getTime()).toBe(
      fixedCreatedAt.getTime(),
    );
    expect((department.updatedAt as Date).getTime()).toBe(
      fixedUpdatedAt.getTime(),
    );

    const existingUser = findBy(
      store.records("User"),
      "email",
      "synthetic.operator.one@caresync.example",
    );
    expect(recordId(existingUser).equals(existingOperatorOneId)).toBe(true);
    expect(existingUser.name).toBe("Existing Local Operator One");
    expect(existingUser.emailVerified).toBe(true);
    expect((existingUser.updatedAt as Date).getTime()).toBe(
      fixedUpdatedAt.getTime(),
    );

    // Newly created records reference the existing ids rather than assuming
    // that the seed created the matching records.
    const operatorOneProfile = findBy(
      store.records("OperatorProfile"),
      "licenseNumber",
      "SYNTHETIC-LIC-0001",
    );
    expect(
      (operatorOneProfile.userId as Types.ObjectId).equals(
        existingOperatorOneId,
      ),
    ).toBe(true);
    const dhanmondi = findBy(
      store.records("Clinic"),
      "slug",
      "synthetic-demo-clinic-dhanmondi",
    );
    expect(
      (dhanmondi.departmentIds as Types.ObjectId[]).some((id) =>
        id.equals(existingDepartmentId),
      ),
    ).toBe(true);

    // The pre-existing slot for the same operator/start time was left intact
    // and avoided creating a duplicate.
    const matchingSlots = store
      .records("Slot")
      .filter(
        (slot) =>
          (slot.operatorId as Types.ObjectId).equals(existingOperatorOneId) &&
          (slot.startsAt as Date).getTime() === existingSlotStartsAt.getTime(),
      );
    expect(matchingSlots).toHaveLength(1);
    expect(matchingSlots[0]?._id).toEqual(preloadedSlotId);
    expect(matchingSlots[0]?.feePoisha).toBe(999900);
    expect(matchingSlots[0]?.status).toBe("booked");

    // Counts reflect 6 preloaded records (3 matching + 3 unrelated) and the
    // newly created fixtures; nothing was deleted.
    expect(store.totalCount()).toBe(6 + TOTAL_FIXTURES - 3);
    expect(snapshotUnrelated()).toBe(unrelatedSnapshotBefore);
  });

  it("rejects invalid resolved references with a safe SeedError", async () => {
    let callCount = 0;
    const brokenStore: SeedStore = {
      async upsert() {
        callCount += 1;
        return {
          id: undefined as unknown as Types.ObjectId,
          created: true,
        };
      },
    };

    await expect(runSyntheticSeed(brokenStore)).rejects.toMatchObject({
      name: "SeedError",
      code: "SEED_FIXTURE_REFERENCE_INVALID",
    });
    expect(callCount).toBe(SYNTHETIC_DEPARTMENTS.length);
  });

  it("passes validated configuration to the store factory and runs the seed", async () => {
    const store = new InMemorySeedStore();
    let receivedConfig: unknown;

    const summary = await runSyntheticSeedFromEnvironment(
      {
        NODE_ENV: "test",
        SEED_ENABLED: "true",
        MONGODB_URI: "mongodb://127.0.0.1:27017/caresync_seed_runner_test",
      },
      (config) => {
        receivedConfig = config;
        return store;
      },
    );

    expect(receivedConfig).toEqual({
      nodeEnv: "test",
      mongodbUri: "mongodb://127.0.0.1:27017/caresync_seed_runner_test",
      mongodbDbName: "caresync",
    });
    expect(summary.totalCreated).toBe(TOTAL_FIXTURES);
    expect(store.totalCount()).toBe(TOTAL_FIXTURES);
  });

  it("propagates a store failure as a safe error without reporting success", async () => {
    const failingStore: SeedStore = {
      async upsert() {
        throw new SeedError("SEED_UPSERT_FAILED", "Synthetic test failure.");
      },
    };

    await expect(runSyntheticSeed(failingStore)).rejects.toMatchObject({
      name: "SeedError",
      code: "SEED_UPSERT_FAILED",
      message: "Synthetic test failure.",
    });
  });
});
