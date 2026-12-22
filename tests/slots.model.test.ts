import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Slot,
  SLOT_MODEL_NAME,
  type SlotFields,
} from "../src/models/Slot.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";

const OPERATOR_ID = new Types.ObjectId();
const CLINIC_ID = new Types.ObjectId();
const DEPARTMENT_ID = new Types.ObjectId();
const RULE_ID = new Types.ObjectId();
const STARTS_AT = new Date("2030-01-01T09:00:00.000Z");
const ENDS_AT = new Date("2030-01-01T09:30:00.000Z");

type RawInput = Partial<Record<keyof SlotFields, unknown>>;

function validInput(overrides: Partial<SlotFields> = {}): Partial<SlotFields> {
  return {
    operatorId: OPERATOR_ID,
    clinicId: CLINIC_ID,
    departmentId: DEPARTMENT_ID,
    availabilityRuleId: RULE_ID,
    startsAt: STARTS_AT,
    endsAt: ENDS_AT,
    mode: "online",
    feePoisha: 150000,
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Slot(input as Partial<SlotFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Slot model registration and conventions", () => {
  it("registers with the explicit slots collection", () => {
    expect(Slot.modelName).toBe("Slot");
    expect(SLOT_MODEL_NAME).toBe("Slot");
    expect(Slot.collection.collectionName).toBe("slots");
    expect(COLLECTION_NAMES.slots).toBe("slots");
    expect(mongoose.models.Slot).toBe(Slot);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Slot.schema.options.timestamps).toBe(true);
    expect(Slot.schema.options.versionKey).toBe(false);
    expect(Slot.schema.options.strict).toBe(true);
    expect(Slot.schema.options.autoIndex).toBe(false);
    expect(Slot.schema.path("createdAt")?.instance).toBe("Date");
    expect(Slot.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted paths", () => {
    expect(Object.keys(Slot.schema.paths).sort()).toEqual(
      [
        "operatorId",
        "clinicId",
        "departmentId",
        "availabilityRuleId",
        "startsAt",
        "endsAt",
        "mode",
        "feePoisha",
        "status",
        "heldUntil",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines duplicate-start unique index plus overlap query index", () => {
    const indexes = Slot.schema.indexes();
    const uniqueStart = indexes.find(
      ([fields]) =>
        "operatorId" in fields &&
        "startsAt" in fields &&
        !("status" in fields),
    );
    const overlap = indexes.find(
      ([fields]) =>
        "operatorId" in fields &&
        "status" in fields &&
        "startsAt" in fields &&
        "endsAt" in fields,
    );

    expect(uniqueStart?.[0]).toEqual({ operatorId: 1, startsAt: 1 });
    expect(uniqueStart?.[1]).toMatchObject({
      unique: true,
      name: "uniq_slots_operator_starts_at",
    });
    expect(overlap?.[0]).toEqual({
      operatorId: 1,
      status: 1,
      startsAt: 1,
      endsAt: 1,
    });
    expect(overlap?.[1]).toMatchObject({
      name: "idx_slots_operator_status_interval",
    });
  });

  it("defines clinic, availability-rule, and discovery fee-filter indexes and no TTL", () => {
    const indexes = Slot.schema.indexes();
    expect(
      indexes.find(
        ([fields]) =>
          "clinicId" in fields && "status" in fields && "startsAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_slots_clinic_status_starts_at" });
    expect(
      indexes.find(([fields]) => "availabilityRuleId" in fields)?.[1],
    ).toMatchObject({ name: "idx_slots_availability_rule" });
    const feeFilter = indexes.find(
      ([fields]) =>
        "status" in fields && "feePoisha" in fields && "operatorId" in fields,
    );
    expect(feeFilter?.[0]).toEqual({
      status: 1,
      feePoisha: 1,
      operatorId: 1,
    });
    expect(feeFilter?.[1]).toMatchObject({
      name: "idx_slots_status_fee_operator",
    });
    expect(
      indexes.filter(
        ([fields]) =>
          "status" in fields && "feePoisha" in fields && "operatorId" in fields,
      ),
    ).toHaveLength(1);
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("Slot fields and validation", () => {
  it("accepts a valid slot with defaults", async () => {
    const slot = new Slot(validInput());
    await expect(slot.validate()).resolves.toBeUndefined();
    expect(slot.status).toBe("available");
    expect(slot.heldUntil).toBeUndefined();
    expect(slot.feePoisha).toBe(150000);
  });

  it("requires all relationship, schedule, mode, and fee fields", async () => {
    const error = await validationErrorFor({});
    for (const field of [
      "operatorId",
      "clinicId",
      "departmentId",
      "availabilityRuleId",
      "startsAt",
      "endsAt",
      "mode",
      "feePoisha",
    ]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
  });

  it("references User, Clinic, Department, and AvailabilityRule", () => {
    expect(Slot.schema.path("operatorId")?.options.ref).toBe("User");
    expect(Slot.schema.path("clinicId")?.options.ref).toBe("Clinic");
    expect(Slot.schema.path("departmentId")?.options.ref).toBe("Department");
    expect(Slot.schema.path("availabilityRuleId")?.options.ref).toBe(
      "AvailabilityRule",
    );
  });

  it("rejects invalid ObjectId references", async () => {
    const error = await validationErrorFor({
      ...validInput(),
      operatorId: "bad",
      clinicId: "bad",
      departmentId: "bad",
      availabilityRuleId: "bad",
    });
    expect(error.errors.operatorId?.kind).toBe("ObjectId");
    expect(error.errors.clinicId?.kind).toBe("ObjectId");
    expect(error.errors.departmentId?.kind).toBe("ObjectId");
    expect(error.errors.availabilityRuleId?.kind).toBe("ObjectId");
  });

  it("requires endsAt to be later than startsAt", async () => {
    for (const endsAt of [STARTS_AT, new Date(STARTS_AT.getTime() - 1)]) {
      const error = await validationErrorFor(validInput({ endsAt }));
      expect(error.errors.endsAt?.kind).toBe("user defined");
    }
  });

  it("validates feePoisha as non-negative safe integer poisha", async () => {
    for (const feePoisha of [-1, 10.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const error = await validationErrorFor(validInput({ feePoisha }));
      expect(error.errors.feePoisha).toBeDefined();
    }
    await expect(
      new Slot(validInput({ feePoisha: 0 })).validate(),
    ).resolves.toBeUndefined();
  });

  it("validates mode and status enums", async () => {
    const mode = await validationErrorFor(
      validInput({ mode: "phone" as never }),
    );
    expect(mode.errors.mode?.kind).toBe("enum");

    const status = await validationErrorFor(
      validInput({ status: "pending" as never }),
    );
    expect(status.errors.status?.kind).toBe("enum");
  });

  it("allows an optional heldUntil without applying a default duration", async () => {
    const path = Slot.schema.path("heldUntil");
    expect(path?.options.default).toBeUndefined();

    const heldUntil = new Date("2030-01-01T08:55:00.000Z");
    const slot = new Slot(validInput({ status: "held", heldUntil }));
    await expect(slot.validate()).resolves.toBeUndefined();
    expect(slot.heldUntil?.toISOString()).toBe(heldUntil.toISOString());
  });
});
