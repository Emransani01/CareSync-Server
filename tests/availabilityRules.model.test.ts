import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  AvailabilityRule,
  AVAILABILITY_RULE_MODEL_NAME,
  type AvailabilityRuleFields,
} from "../src/models/AvailabilityRule.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";

const OPERATOR_ID = new Types.ObjectId();
const CLINIC_ID = new Types.ObjectId();
const DEPARTMENT_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof AvailabilityRuleFields, unknown>>;

function validInput(
  overrides: Partial<AvailabilityRuleFields> = {},
): Partial<AvailabilityRuleFields> {
  return {
    operatorId: OPERATOR_ID,
    clinicId: CLINIC_ID,
    departmentId: DEPARTMENT_ID,
    dayOfWeek: 1,
    startMinute: 540,
    endMinute: 1020,
    slotDurationMinutes: 30,
    mode: "in_person",
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new AvailabilityRule(
    input as Partial<AvailabilityRuleFields>,
  )
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("AvailabilityRule model registration and conventions", () => {
  it("registers with the explicit availability_rules collection", () => {
    expect(AvailabilityRule.modelName).toBe("AvailabilityRule");
    expect(AVAILABILITY_RULE_MODEL_NAME).toBe("AvailabilityRule");
    expect(AvailabilityRule.collection.collectionName).toBe(
      "availability_rules",
    );
    expect(COLLECTION_NAMES.availabilityRules).toBe("availability_rules");
    expect(mongoose.models.AvailabilityRule).toBe(AvailabilityRule);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(AvailabilityRule.schema.options.timestamps).toBe(true);
    expect(AvailabilityRule.schema.options.versionKey).toBe(false);
    expect(AvailabilityRule.schema.options.strict).toBe(true);
    expect(AvailabilityRule.schema.options.autoIndex).toBe(false);
    expect(AvailabilityRule.schema.path("createdAt")?.instance).toBe("Date");
    expect(AvailabilityRule.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted paths", () => {
    expect(Object.keys(AvailabilityRule.schema.paths).sort()).toEqual(
      [
        "operatorId",
        "clinicId",
        "departmentId",
        "dayOfWeek",
        "startMinute",
        "endMinute",
        "timezone",
        "slotDurationMinutes",
        "mode",
        "effectiveFrom",
        "effectiveTo",
        "active",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("defines operator/clinic/day/mode and clinic/day/active indexes with no TTL", () => {
    const indexes = AvailabilityRule.schema.indexes();
    const first = indexes.find(
      ([fields]) =>
        "operatorId" in fields && "clinicId" in fields && "mode" in fields,
    );
    const second = indexes.find(
      ([fields]) =>
        "clinicId" in fields && "dayOfWeek" in fields && "active" in fields,
    );

    expect(first?.[0]).toEqual({
      operatorId: 1,
      clinicId: 1,
      dayOfWeek: 1,
      mode: 1,
    });
    expect(first?.[1]).toMatchObject({
      name: "idx_availability_rules_operator_clinic_day_mode",
    });
    expect(second?.[0]).toEqual({ clinicId: 1, dayOfWeek: 1, active: 1 });
    expect(second?.[1]).toMatchObject({
      name: "idx_availability_rules_clinic_day_active",
    });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("AvailabilityRule fields and validation", () => {
  it("accepts a valid rule with defaults", async () => {
    const rule = new AvailabilityRule(validInput());
    await expect(rule.validate()).resolves.toBeUndefined();
    expect(rule.timezone).toBe("Asia/Dhaka");
    expect(rule.active).toBe(true);
    expect(rule.effectiveFrom).toBeUndefined();
    expect(rule.effectiveTo).toBeUndefined();
  });

  it("requires operator, clinic, department, schedule fields, mode, and duration", async () => {
    const error = await validationErrorFor({});
    for (const field of [
      "operatorId",
      "clinicId",
      "departmentId",
      "dayOfWeek",
      "startMinute",
      "endMinute",
      "slotDurationMinutes",
      "mode",
    ]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
  });

  it("references User, Clinic, and Department", () => {
    expect(AvailabilityRule.schema.path("operatorId")?.options.ref).toBe("User");
    expect(AvailabilityRule.schema.path("clinicId")?.options.ref).toBe("Clinic");
    expect(AvailabilityRule.schema.path("departmentId")?.options.ref).toBe(
      "Department",
    );
  });

  it("rejects invalid ObjectId references", async () => {
    const error = await validationErrorFor({
      ...validInput(),
      operatorId: "bad",
      clinicId: "bad",
      departmentId: "bad",
    });
    expect(error.errors.operatorId?.kind).toBe("ObjectId");
    expect(error.errors.clinicId?.kind).toBe("ObjectId");
    expect(error.errors.departmentId?.kind).toBe("ObjectId");
  });

  it("validates dayOfWeek and minute ranges as integers", async () => {
    const range = await validationErrorFor(
      validInput({ dayOfWeek: 7, startMinute: -1, endMinute: 1441 }),
    );
    expect(range.errors.dayOfWeek?.kind).toBe("max");
    expect(range.errors.startMinute?.kind).toBe("min");
    expect(range.errors.endMinute?.kind).toBe("max");

    const nonInteger = await validationErrorFor(
      validInput({
        dayOfWeek: 1.5,
        startMinute: 10.5,
        endMinute: 20.5,
        slotDurationMinutes: 10.5,
      }),
    );
    expect(nonInteger.errors.dayOfWeek?.kind).toBe("user defined");
    expect(nonInteger.errors.startMinute?.kind).toBe("user defined");
    expect(nonInteger.errors.endMinute?.kind).toBe("user defined");
    expect(nonInteger.errors.slotDurationMinutes?.kind).toBe("user defined");
  });

  it("requires endMinute to be later than startMinute", async () => {
    for (const endMinute of [540, 539]) {
      const error = await validationErrorFor(validInput({ endMinute }));
      expect(error.errors.endMinute?.kind).toBe("user defined");
    }
  });

  it("requires effectiveTo to be later than effectiveFrom", async () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    const error = await validationErrorFor(
      validInput({
        effectiveFrom: from,
        effectiveTo: new Date("2026-01-01T00:00:00.000Z"),
      }),
    );
    expect(error.errors.effectiveTo?.kind).toBe("user defined");

    const valid = new AvailabilityRule(
      validInput({
        effectiveFrom: from,
        effectiveTo: new Date("2026-02-01T00:00:00.000Z"),
      }),
    );
    await expect(valid.validate()).resolves.toBeUndefined();
  });

  it("rejects unsupported consultation modes", async () => {
    const error = await validationErrorFor(
      validInput({ mode: "phone" as never }),
    );
    expect(error.errors.mode?.kind).toBe("enum");
  });
});
