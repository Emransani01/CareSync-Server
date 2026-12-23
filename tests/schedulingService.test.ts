import { beforeEach, describe, expect, it } from "vitest";

import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { SchedulingService } from "../src/scheduling/schedulingService.js";
import { AppError } from "../src/utils/appError.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");

// 2026-08-03 is a Monday. In Asia/Dhaka (+06:00), 09:00 local = 03:00Z.
const MONDAY_0900 = "2026-08-03T03:00:00.000Z";
const MONDAY_0930 = "2026-08-03T03:30:00.000Z";
const MONDAY_1000 = "2026-08-03T04:00:00.000Z";

interface TestContext {
  repository: InMemorySchedulingRepository;
  lockService: ScheduleLockService;
  service: SchedulingService;
  setNow: (date: Date) => void;
  operatorId: string;
  otherOperatorId: string;
  unverifiedOperatorId: string;
  patientId: string;
  departmentId: string;
  clinicId: string;
  unverifiedClinicId: string;
}

function buildContext(): TestContext {
  let currentNow = NOW;
  const now = () => currentNow;
  const repository = new InMemorySchedulingRepository(now);
  const departmentId = repository.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
  });
  const clinicId = repository.addClinic({
    name: "Synthetic Verified Clinic",
    city: "Dhaka",
    address: "1 Synthetic Road",
    verificationStatus: "verified",
  });
  const unverifiedClinicId = repository.addClinic({
    name: "Synthetic Pending Clinic",
    city: "Dhaka",
    address: "2 Synthetic Road",
    verificationStatus: "pending",
  });

  const operatorId = "650000000000000000000001";
  const otherOperatorId = "650000000000000000000002";
  const unverifiedOperatorId = "650000000000000000000003";
  const patientId = "650000000000000000000004";

  repository.addAccount({
    id: operatorId,
    name: "Synthetic Verified Operator",
    role: "operator",
    status: "active",
  });
  repository.addProfile({
    userId: operatorId,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus: "verified",
  });
  repository.addAccount({
    id: otherOperatorId,
    name: "Synthetic Other Operator",
    role: "operator",
    status: "active",
  });
  repository.addProfile({
    userId: otherOperatorId,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus: "verified",
  });
  repository.addAccount({
    id: unverifiedOperatorId,
    name: "Synthetic Pending Operator",
    role: "operator",
    status: "active",
  });
  repository.addProfile({
    userId: unverifiedOperatorId,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus: "pending",
  });
  repository.addAccount({
    id: patientId,
    name: "Synthetic Patient",
    role: "patient",
    status: "active",
  });

  const lockService = new ScheduleLockService({ repository, now });
  const service = new SchedulingService({
    repository,
    lockService,
    now,
  });

  return {
    repository,
    lockService,
    service,
    setNow: (date) => {
      currentNow = date;
    },
    operatorId,
    otherOperatorId,
    unverifiedOperatorId,
    patientId,
    departmentId,
    clinicId,
    unverifiedClinicId,
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<AppError> {
  const caught = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(AppError);
  const appError = caught as AppError;
  expect(appError.statusCode).toBe(statusCode);
  expect(appError.code).toBe(code);
  return appError;
}

function ruleInput(
  context: TestContext,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    clinicId: context.clinicId,
    dayOfWeek: 1,
    startMinute: 540,
    endMinute: 720,
    slotDurationMinutes: 30,
    mode: "online",
    ...overrides,
  };
}

function slotInput(
  ruleId: string,
  startsAt = MONDAY_0900,
  endsAt = MONDAY_0930,
  feePoisha = 150_000,
): Record<string, unknown> {
  return {
    availabilityRuleId: ruleId,
    startsAt,
    endsAt,
    feePoisha,
  };
}

describe("SchedulingService availability rules", () => {
  let context: TestContext;

  beforeEach(() => {
    context = buildContext();
  });

  it("creates a valid rule with Dhaka presentation and an audit entry", async () => {
    const rule = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context, { effectiveFrom: "2026-08-01T00:00:00.000Z" }),
    );

    expect(rule).toMatchObject({
      operatorId: context.operatorId,
      clinicId: context.clinicId,
      departmentId: context.departmentId,
      dayOfWeek: 1,
      startMinute: 540,
      endMinute: 720,
      startTime: "09:00",
      endTime: "12:00",
      timezone: "Asia/Dhaka",
      slotDurationMinutes: 30,
      mode: "online",
      effectiveFrom: "2026-08-01T00:00:00.000Z",
      active: true,
    });
    expect(context.repository.rules).toHaveLength(1);
    expect(context.repository.audits).toHaveLength(1);
    expect(context.repository.audits[0]).toMatchObject({
      actorType: "user",
      actorId: context.operatorId,
      actorRole: "operator",
      action: "availability_rule.created",
      entityType: "AvailabilityRule",
      entityId: rule.id,
    });
    expect(context.repository.audits[0]?.redactedSummary).not.toMatch(
      /SENTINEL|password|token/i,
    );
  });

  it("rejects unverified, missing, and non-operator accounts", async () => {
    await expectAppError(
      context.service.createAvailabilityRule(
        context.unverifiedOperatorId,
        ruleInput(context),
      ),
      403,
      "OPERATOR_NOT_VERIFIED",
    );
    await expectAppError(
      context.service.createAvailabilityRule(
        "650000000000000000000099",
        ruleInput(context),
      ),
      404,
      "OPERATOR_PROFILE_NOT_FOUND",
    );
    await expectAppError(
      context.service.createAvailabilityRule(
        context.patientId,
        ruleInput(context),
      ),
      404,
      "OPERATOR_PROFILE_NOT_FOUND",
    );
    expect(context.repository.rules).toHaveLength(0);
  });

  it("rejects clinics not associated with the operator and mismatched departments", async () => {
    await expectAppError(
      context.service.createAvailabilityRule(
        context.operatorId,
        ruleInput(context, { clinicId: context.unverifiedClinicId }),
      ),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.service.createAvailabilityRule(
        context.operatorId,
        ruleInput(context, {
          departmentId: "6500000000000000000000aa",
        }),
      ),
      400,
      "VALIDATION_ERROR",
    );

    // Association is not enough: an unverified clinic is rejected too.
    const profile = context.repository.profiles.get(context.operatorId);
    expect(profile).toBeDefined();
    profile?.clinicIds.push(context.unverifiedClinicId);
    await expectAppError(
      context.service.createAvailabilityRule(
        context.operatorId,
        ruleInput(context, { clinicId: context.unverifiedClinicId }),
      ),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("validates window and duration configuration", async () => {
    await expectAppError(
      context.service.createAvailabilityRule(
        context.operatorId,
        ruleInput(context, { startMinute: 600, endMinute: 600 }),
      ),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.service.createAvailabilityRule(
        context.operatorId,
        ruleInput(context, {
          startMinute: 540,
          endMinute: 560,
          slotDurationMinutes: 30,
        }),
      ),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.service.createAvailabilityRule(
        context.operatorId,
        ruleInput(context, {
          effectiveFrom: "2026-08-02T00:00:00.000Z",
          effectiveTo: "2026-08-01T00:00:00.000Z",
        }),
      ),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.service.createAvailabilityRule(
        context.operatorId,
        ruleInput(context, { timezone: "Invalid/Zone" }),
      ),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("prevents overlapping active rules for the same day and mode but allows adjacent or distinct modes", async () => {
    await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context),
    );
    await expectAppError(
      context.service.createAvailabilityRule(
        context.operatorId,
        ruleInput(context, { startMinute: 600, endMinute: 780 }),
      ),
      409,
      "AVAILABILITY_RULE_OVERLAP",
    );
    // Adjacent window touching at 12:00 is allowed (half-open intervals).
    const adjacent = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context, { startMinute: 720, endMinute: 840 }),
    );
    expect(adjacent.startMinute).toBe(720);
    // Same window in a different mode is allowed.
    const inPerson = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context, { mode: "in_person" }),
    );
    expect(inPerson.mode).toBe("in_person");
    // Different day is allowed.
    const tuesday = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context, { dayOfWeek: 2 }),
    );
    expect(tuesday.dayOfWeek).toBe(2);
  });

  it("updates rules, hides ownership violations, and enforces overlap on reactivation", async () => {
    const created = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context),
    );
    const updated = await context.service.updateAvailabilityRule(
      context.operatorId,
      created.id,
      { endMinute: 780, slotDurationMinutes: 30 },
    );
    expect(updated.endMinute).toBe(780);
    expect(context.repository.audits.at(-1)).toMatchObject({
      action: "availability_rule.updated",
      entityId: created.id,
    });

    await expectAppError(
      context.service.updateAvailabilityRule(
        context.otherOperatorId,
        created.id,
        { endMinute: 720 },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const deactivated = await context.service.deactivateAvailabilityRule(
      context.operatorId,
      created.id,
    );
    expect(deactivated.active).toBe(false);
    expect(context.repository.audits.at(-1)?.action).toBe(
      "availability_rule.deactivated",
    );

    // While inactive, an overlapping rule may be created.
    const overlapping = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context, { startMinute: 600, endMinute: 780 }),
    );
    // Reactivating the original would overlap the new active rule.
    await expectAppError(
      context.service.updateAvailabilityRule(
        context.operatorId,
        created.id,
        { active: true },
      ),
      409,
      "AVAILABILITY_RULE_OVERLAP",
    );

    // Deactivating the conflicting rule allows reactivation.
    await context.service.deactivateAvailabilityRule(
      context.operatorId,
      overlapping.id,
    );
    const reactivated = await context.service.updateAvailabilityRule(
      context.operatorId,
      created.id,
      { active: true },
    );
    expect(reactivated.active).toBe(true);

    // Clearing optional effective dates requires explicit nulls.
    const withDates = await context.service.updateAvailabilityRule(
      context.operatorId,
      created.id,
      {
        effectiveFrom: "2026-08-01T00:00:00.000Z",
        effectiveTo: "2026-09-01T00:00:00.000Z",
      },
    );
    expect(withDates.effectiveFrom).toBe("2026-08-01T00:00:00.000Z");
    const cleared = await context.service.updateAvailabilityRule(
      context.operatorId,
      created.id,
      { effectiveFrom: null, effectiveTo: null },
    );
    expect(cleared.effectiveFrom).toBeUndefined();
    expect(cleared.effectiveTo).toBeUndefined();
  });

  it("lists active rules by default and includes inactive rules on request", async () => {
    const online = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context),
    );
    const inPerson = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context, { mode: "in_person" }),
    );
    await context.service.deactivateAvailabilityRule(
      context.operatorId,
      inPerson.id,
    );
    const activeRules = await context.service.listAvailabilityRules(
      context.operatorId,
      {},
    );
    expect(activeRules.map((rule) => rule.id)).toEqual([online.id]);
    const allRules = await context.service.listAvailabilityRules(
      context.operatorId,
      { includeInactive: "true" },
    );
    expect(allRules.map((rule) => rule.id).sort()).toEqual(
      [online.id, inPerson.id].sort(),
    );
  });
});

describe("SchedulingService slots", () => {
  let context: TestContext;
  let onlineRuleId: string;
  let inPersonRuleId: string;

  beforeEach(async () => {
    context = buildContext();
    const online = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context),
    );
    const inPerson = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context, {
        mode: "in_person",
        startMinute: 555,
        endMinute: 735,
      }),
    );
    onlineRuleId = online.id;
    inPersonRuleId = inPerson.id;
  });

  it("creates a slot persisted in UTC with Dhaka presentation and integer poisha fee", async () => {
    const slot = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId, MONDAY_0900, MONDAY_0930, 150_050),
    );

    expect(slot).toMatchObject({
      operatorId: context.operatorId,
      clinicId: context.clinicId,
      departmentId: context.departmentId,
      availabilityRuleId: onlineRuleId,
      mode: "online",
      status: "available",
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      startsAtDhaka: "2026-08-03T09:00:00+06:00",
      endsAtDhaka: "2026-08-03T09:30:00+06:00",
      dateDhaka: "2026-08-03",
      timezone: "Asia/Dhaka",
      feePoisha: 150_050,
      fee: {
        poisha: 150_050,
        currency: "BDT",
        amount: "1,500.50",
        display: "BDT 1,500.50",
      },
    });
    expect(context.repository.slots[0]?.startsAt.toISOString()).toBe(
      MONDAY_0900,
    );
    expect(context.repository.audits.at(-1)).toMatchObject({
      action: "slot.created",
      entityType: "Slot",
      entityId: slot.id,
    });
  });

  it("rejects unaligned, wrong-duration, wrong-day, past, inactive, and foreign-rule slots", async () => {
    // Unaligned start (09:15 local is not on the 30-minute grid from 09:00).
    await expectAppError(
      context.service.createSlot(
        context.operatorId,
        slotInput(onlineRuleId, "2026-08-03T03:15:00.000Z", MONDAY_0930),
      ),
      400,
      "VALIDATION_ERROR",
    );
    // Duration does not match the rule.
    await expectAppError(
      context.service.createSlot(
        context.operatorId,
        slotInput(onlineRuleId, MONDAY_0900, MONDAY_1000),
      ),
      400,
      "VALIDATION_ERROR",
    );
    // Tuesday when the rule is for Monday.
    await expectAppError(
      context.service.createSlot(
        context.operatorId,
        slotInput(
          onlineRuleId,
          "2026-08-04T03:00:00.000Z",
          "2026-08-04T03:30:00.000Z",
        ),
      ),
      400,
      "VALIDATION_ERROR",
    );
    // Past slot.
    await expectAppError(
      context.service.createSlot(
        context.operatorId,
        slotInput(
          onlineRuleId,
          "2026-07-31T03:00:00.000Z",
          "2026-07-31T03:30:00.000Z",
        ),
      ),
      400,
      "SLOT_IN_PAST",
    );
    // Fractional poisha.
    await expectAppError(
      context.service.createSlot(
        context.operatorId,
        slotInput(onlineRuleId, MONDAY_0900, MONDAY_0930, 1500.5),
      ),
      400,
      "VALIDATION_ERROR",
    );
    // Timestamp without explicit offset.
    await expectAppError(
      context.service.createSlot(
        context.operatorId,
        slotInput(onlineRuleId, "2026-08-03T09:00:00", MONDAY_0930),
      ),
      400,
      "VALIDATION_ERROR",
    );
    // Foreign operator cannot use this operator's rule.
    await expectAppError(
      context.service.createSlot(
        context.otherOperatorId,
        slotInput(onlineRuleId),
      ),
      400,
      "VALIDATION_ERROR",
    );
    // Unverified operator cannot create slots.
    await expectAppError(
      context.service.createSlot(
        context.unverifiedOperatorId,
        slotInput(onlineRuleId),
      ),
      403,
      "OPERATOR_NOT_VERIFIED",
    );
    // Inactive rule cannot create slots.
    await context.service.deactivateAvailabilityRule(
      context.operatorId,
      onlineRuleId,
    );
    await expectAppError(
      context.service.createSlot(
        context.operatorId,
        slotInput(onlineRuleId),
      ),
      409,
      "AVAILABILITY_RULE_INACTIVE",
    );
  });

  it("enforces half-open overlap prevention and independent per-operator slots", async () => {
    await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId),
    );
    // Adjacent (touching boundary) slot is allowed.
    const adjacent = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId, MONDAY_0930, MONDAY_1000),
    );
    expect(adjacent.startsAt).toBe(MONDAY_0930);

    // Overlapping slot from a different rule/mode of the same operator is rejected.
    await expectAppError(
      context.service.createSlot(
        context.operatorId,
        slotInput(
          inPersonRuleId,
          "2026-08-03T03:15:00.000Z",
          "2026-08-03T03:45:00.000Z",
        ),
      ),
      409,
      "SLOT_OVERLAP",
    );

    // A different operator may hold a slot at the same instant.
    const otherRule = await context.service.createAvailabilityRule(
      context.otherOperatorId,
      ruleInput(context),
    );
    const otherSlot = await context.service.createSlot(
      context.otherOperatorId,
      slotInput(otherRule.id),
    );
    expect(otherSlot.operatorId).toBe(context.otherOperatorId);
  });

  it("ignores cancelled slots for overlap and allows reopening when free", async () => {
    // In-person slot 09:15-09:45 blocks an overlapping online slot.
    const inPerson = await context.service.createSlot(
      context.operatorId,
      slotInput(
        inPersonRuleId,
        "2026-08-03T03:15:00.000Z",
        "2026-08-03T03:45:00.000Z",
      ),
    );
    await expectAppError(
      context.service.createSlot(
        context.operatorId,
        slotInput(onlineRuleId),
      ),
      409,
      "SLOT_OVERLAP",
    );
    // Cancelling it releases the interval; touching grid slots can be created.
    await context.service.updateSlotStatus(context.operatorId, inPerson.id, {
      status: "cancelled",
    });
    const first = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId),
    );
    const second = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId, MONDAY_0930, MONDAY_1000),
    );
    // Reopening the cancelled in-person slot now overlaps the active slot.
    await expectAppError(
      context.service.updateSlotStatus(context.operatorId, inPerson.id, {
        status: "available",
      }),
      409,
      "SLOT_OVERLAP",
    );
    expect(first.status).toBe("available");
    expect(second.status).toBe("available");
  });

  it("updates fees and statuses with audit records and status guards", async () => {
    const slot = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId),
    );

    const repriced = await context.service.updateSlot(
      context.operatorId,
      slot.id,
      { feePoisha: 200_000 },
    );
    expect(repriced.feePoisha).toBe(200_000);
    expect(repriced.fee.amount).toBe("2,000.00");
    expect(context.repository.audits.at(-1)?.action).toBe("slot.fee_updated");

    // Ownership hiding.
    await expectAppError(
      context.service.updateSlot(context.otherOperatorId, slot.id, {
        feePoisha: 1,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const cancelled = await context.service.updateSlotStatus(
      context.operatorId,
      slot.id,
      { status: "cancelled" },
    );
    expect(cancelled.status).toBe("cancelled");
    expect(context.repository.audits.at(-1)?.action).toBe(
      "slot.status_changed",
    );

    // Cancelled slots cannot be repriced without reopening.
    await expectAppError(
      context.service.updateSlot(context.operatorId, slot.id, {
        feePoisha: 100,
      }),
      409,
      "SLOT_NOT_MODIFIABLE",
    );

    // Reopen a future cancelled slot.
    const reopened = await context.service.updateSlotStatus(
      context.operatorId,
      slot.id,
      { status: "available" },
    );
    expect(reopened.status).toBe("available");

    // Held/booked slots cannot be modified.
    const heldSlot = context.repository.slots.find(
      (entry) => entry.id === slot.id,
    );
    if (!heldSlot) {
      throw new Error("Expected slot in repository.");
    }
    heldSlot.status = "held";
    await expectAppError(
      context.service.updateSlot(context.operatorId, slot.id, {
        feePoisha: 500,
      }),
      409,
      "SLOT_NOT_MODIFIABLE",
    );
    heldSlot.status = "booked";
    await expectAppError(
      context.service.updateSlotStatus(context.operatorId, slot.id, {
        status: "cancelled",
      }),
      409,
      "SLOT_NOT_MODIFIABLE",
    );

    // Cancel and then attempt to reopen a slot in the past.
    heldSlot.status = "available";
    await context.service.updateSlotStatus(context.operatorId, slot.id, {
      status: "cancelled",
    });
    context.setNow(new Date("2026-08-03T03:00:00.000Z"));
    await expectAppError(
      context.service.updateSlotStatus(context.operatorId, slot.id, {
        status: "available",
      }),
      400,
      "SLOT_IN_PAST",
    );
  });

  it("reschedules slots and edits mode, clinic, and fee with specific audit actions", async () => {
    const secondClinicId = context.repository.addClinic({
      name: "Second Clinic",
      city: "Dhaka",
      address: "2 Second Road",
      verificationStatus: "verified",
    });
    context.repository.profiles.get(context.operatorId)?.clinicIds.push(
      secondClinicId,
    );
    const slot = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId),
    );

    const rescheduled = await context.service.updateSlot(
      context.operatorId,
      slot.id,
      { startsAt: MONDAY_0930, endsAt: MONDAY_1000 },
    );
    expect(rescheduled.startsAt).toBe(MONDAY_0930);
    expect(rescheduled.endsAt).toBe(MONDAY_1000);
    expect(context.repository.audits.at(-1)?.action).toBe("slot.rescheduled");

    const modeChanged = await context.service.updateSlot(
      context.operatorId,
      slot.id,
      { mode: "in_person" },
    );
    expect(modeChanged.mode).toBe("in_person");
    expect(context.repository.audits.at(-1)?.action).toBe("slot.mode_updated");

    const clinicChanged = await context.service.updateSlot(
      context.operatorId,
      slot.id,
      { clinicId: secondClinicId },
    );
    expect(clinicChanged.clinicId).toBe(secondClinicId);
    expect(context.repository.audits.at(-1)?.action).toBe("slot.clinic_changed");

    const repriced = await context.service.updateSlot(
      context.operatorId,
      slot.id,
      { feePoisha: 175_000 },
    );
    expect(repriced.feePoisha).toBe(175_000);
    expect(context.repository.audits.at(-1)?.action).toBe("slot.fee_updated");

    const deleted = await context.service.deleteSlot(
      context.operatorId,
      slot.id,
    );
    expect(deleted.id).toBe(slot.id);
    expect(context.repository.slots).toHaveLength(0);
    expect(context.repository.audits.at(-1)).toMatchObject({
      action: "slot.deleted",
      entityType: "Slot",
    });
  });

  it("rejects overlapping, unaligned, past, inactive-rule, unassociated-clinic, and foreign slot edits", async () => {
    const slot = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId),
    );
    await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId, MONDAY_0930, MONDAY_1000),
    );

    await expectAppError(
      context.service.updateSlot(context.operatorId, slot.id, {
        startsAt: MONDAY_0930,
        endsAt: MONDAY_1000,
      }),
      409,
      "SLOT_OVERLAP",
    );
    await expectAppError(
      context.service.updateSlot(context.operatorId, slot.id, {
        startsAt: "2026-08-03T03:15:00.000Z",
        endsAt: "2026-08-03T03:45:00.000Z",
      }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.service.updateSlot(context.operatorId, slot.id, {
        startsAt: MONDAY_0900,
        endsAt: MONDAY_1000,
      }),
      400,
      "VALIDATION_ERROR",
    );

    context.setNow(new Date("2026-08-03T03:10:00.000Z"));
    await expectAppError(
      context.service.updateSlot(context.operatorId, slot.id, {
        startsAt: "2026-08-03T02:30:00.000Z",
        endsAt: MONDAY_0900,
      }),
      400,
      "SLOT_IN_PAST",
    );

    context.setNow(new Date("2026-08-01T10:00:00.000Z"));
    const foreignClinicId = context.repository.addClinic({
      name: "Foreign Clinic",
      city: "Dhaka",
      address: "3 Foreign Road",
      verificationStatus: "verified",
    });
    await expectAppError(
      context.service.updateSlot(context.operatorId, slot.id, {
        clinicId: foreignClinicId,
      }),
      400,
      "VALIDATION_ERROR",
    );

    await context.service.deactivateAvailabilityRule(
      context.operatorId,
      onlineRuleId,
    );
    await expectAppError(
      context.service.updateSlot(context.operatorId, slot.id, {
        startsAt: MONDAY_1000,
        endsAt: "2026-08-03T04:30:00.000Z",
      }),
      409,
      "AVAILABILITY_RULE_INACTIVE",
    );

    await expectAppError(
      context.service.updateSlot(context.otherOperatorId, slot.id, {
        feePoisha: 1,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.deleteSlot(context.otherOperatorId, slot.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("validates slot update payloads strictly", async () => {
    const slot = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId),
    );
    for (const body of [
      {},
      { startsAt: "not-a-timestamp" },
      { startsAt: MONDAY_0930, endsAt: MONDAY_0900 },
      { mode: "phone" },
      { feePoisha: 1.5 },
      { status: "held" },
      { operatorId: context.otherOperatorId },
    ]) {
      await expectAppError(
        context.service.updateSlot(context.operatorId, slot.id, body),
        400,
        "VALIDATION_ERROR",
      );
    }
  });

  it("protects held and booked slots from edits and deletion", async () => {
    const slot = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId),
    );
    const stored = context.repository.slots.find(
      (entry) => entry.id === slot.id,
    );
    if (!stored) {
      throw new Error("Expected slot in repository.");
    }

    for (const status of ["held", "booked"] as const) {
      stored.status = status;
      await expectAppError(
        context.service.updateSlot(context.operatorId, slot.id, {
          startsAt: MONDAY_0930,
          endsAt: MONDAY_1000,
        }),
        409,
        "SLOT_NOT_MODIFIABLE",
      );
      await expectAppError(
        context.service.deleteSlot(context.operatorId, slot.id),
        409,
        "SLOT_NOT_MODIFIABLE",
      );
    }

    stored.status = "available";
    await context.service.updateSlotStatus(context.operatorId, slot.id, {
      status: "cancelled",
    });
    await expectAppError(
      context.service.updateSlot(context.operatorId, slot.id, {
        startsAt: MONDAY_0930,
        endsAt: MONDAY_1000,
      }),
      409,
      "SLOT_NOT_MODIFIABLE",
    );
    const deleted = await context.service.deleteSlot(
      context.operatorId,
      slot.id,
    );
    expect(deleted.status).toBe("cancelled");
    await expectAppError(
      context.service.deleteSlot(context.operatorId, slot.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("lists own slots with filters and pagination", async () => {
    const first = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId, MONDAY_0900, MONDAY_0930),
    );
    const second = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId, MONDAY_0930, MONDAY_1000),
    );

    const pageOne = await context.service.listOwnSlots(context.operatorId, {
      page: "1",
      limit: "1",
    });
    expect(pageOne.items.map((slot) => slot.id)).toEqual([first.id]);
    expect(pageOne.pagination).toEqual({
      page: 1,
      limit: 1,
      totalItems: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });

    const pageTwo = await context.service.listOwnSlots(context.operatorId, {
      page: "2",
      limit: "1",
      mode: "online",
    });
    expect(pageTwo.items.map((slot) => slot.id)).toEqual([second.id]);

    await context.service.updateSlotStatus(context.operatorId, second.id, {
      status: "cancelled",
    });
    const cancelled = await context.service.listOwnSlots(context.operatorId, {
      status: "cancelled",
    });
    expect(cancelled.items.map((slot) => slot.id)).toEqual([second.id]);

    await expectAppError(
      context.service.listOwnSlots(context.operatorId, {
        page: "0",
      }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.service.listOwnSlots(context.operatorId, {
        limit: "51",
      }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.service.listOwnSlots(context.operatorId, {
        from: "2026-08-04T00:00:00.000Z",
        to: "2026-08-03T00:00:00.000Z",
      }),
      400,
      "VALIDATION_ERROR",
    );
  });
});

describe("SchedulingService public slot discovery", () => {
  let context: TestContext;
  let onlineRuleId: string;

  beforeEach(async () => {
    context = buildContext();
    const online = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context),
    );
    onlineRuleId = online.id;
  });

  it("exposes only future available slots of active verified operators and verified clinics", async () => {
    const visible = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId),
    );
    const baseSlot = context.repository.slots[0];
    if (!baseSlot) {
      throw new Error("Expected a created slot.");
    }

    // Persisted slot for an operator whose profile is not verified.
    context.repository.slots.push({
      ...baseSlot,
      id: "6500000000000000000000ee",
      operatorId: context.unverifiedOperatorId,
    });

    // Persisted slot for a suspended operator with a verified profile.
    const suspendedId = "650000000000000000000005";
    context.repository.addAccount({
      id: suspendedId,
      name: "Synthetic Suspended Operator",
      role: "operator",
      status: "suspended",
    });
    context.repository.addProfile({
      userId: suspendedId,
      departmentId: context.departmentId,
      clinicIds: [context.clinicId],
      verificationStatus: "verified",
    });
    context.repository.slots.push({
      ...baseSlot,
      id: "6500000000000000000000ff",
      operatorId: suspendedId,
    });

    // Persisted slot at a clinic whose verification is still pending.
    context.repository.slots.push({
      ...baseSlot,
      id: "650000000000000000000011",
      operatorId: context.otherOperatorId,
      clinicId: context.unverifiedClinicId,
    });

    // Held / booked / cancelled slots for the verified operator.
    const held = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId, MONDAY_0930, MONDAY_1000),
    );
    context.repository.slots.find((slot) => slot.id === held.id)!.status =
      "held";
    const booked = await context.service.createSlot(
      context.operatorId,
      slotInput(
        onlineRuleId,
        "2026-08-03T04:00:00.000Z",
        "2026-08-03T04:30:00.000Z",
      ),
    );
    context.repository.slots.find((slot) => slot.id === booked.id)!.status =
      "booked";
    const cancelled = await context.service.createSlot(
      context.operatorId,
      slotInput(
        onlineRuleId,
        "2026-08-03T04:30:00.000Z",
        "2026-08-03T05:00:00.000Z",
      ),
    );
    await context.service.updateSlotStatus(context.operatorId, cancelled.id, {
      status: "cancelled",
    });

    const list = await context.service.listPublicSlots({});
    expect(list.items.map((slot) => slot.id)).toEqual([visible.id]);
    expect(list.pagination.totalItems).toBe(1);
    // Public DTO exposes only safe fields.
    expect(list.items[0]).toMatchObject({
      id: visible.id,
      operatorId: context.operatorId,
      clinicId: context.clinicId,
      departmentId: context.departmentId,
      mode: "online",
      status: "available",
      startsAt: MONDAY_0900,
      endsAt: MONDAY_0930,
      startsAtDhaka: "2026-08-03T09:00:00+06:00",
      endsAtDhaka: "2026-08-03T09:30:00+06:00",
      dateDhaka: "2026-08-03",
      feePoisha: 150_000,
      fee: {
        poisha: 150_000,
        currency: "BDT",
        amount: "1,500.00",
        display: "BDT 1,500.00",
      },
    });
    expect(Object.keys(list.items[0] ?? {}).sort()).toEqual(
      [
        "clinicId",
        "dateDhaka",
        "departmentId",
        "endsAt",
        "endsAtDhaka",
        "fee",
        "feePoisha",
        "id",
        "mode",
        "operatorId",
        "startsAt",
        "startsAtDhaka",
        "status",
        "timezone",
      ].sort(),
    );

    const detail = await context.service.getPublicSlot(visible.id);
    expect(detail.id).toBe(visible.id);
    await expectAppError(
      context.service.getPublicSlot(held.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.getPublicSlot("6500000000000000000000ee"),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.getPublicSlot("6500000000000000000000ff"),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.getPublicSlot("650000000000000000000011"),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      context.service.getPublicSlot("6500000000000000000000aa"),
      404,
      "RESOURCE_NOT_FOUND",
    );

    // Past slots disappear from public listing.
    context.setNow(new Date("2026-08-03T03:00:00.000Z"));
    const afterStart = await context.service.listPublicSlots({});
    expect(afterStart.items).toHaveLength(0);
  });

  it("uses Asia/Dhaka day boundaries for date filtering", async () => {
    const eveningRule = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context, {
        startMinute: 1380,
        endMinute: 1440,
        slotDurationMinutes: 30,
      }),
    );
    const tuesdayEarlyRule = await context.service.createAvailabilityRule(
      context.operatorId,
      ruleInput(context, {
        dayOfWeek: 2,
        startMinute: 0,
        endMinute: 60,
        slotDurationMinutes: 30,
      }),
    );

    const mondayMorning = await context.service.createSlot(
      context.operatorId,
      slotInput(onlineRuleId, MONDAY_0900, MONDAY_0930),
    );
    // Monday 23:30-24:00 Dhaka = 2026-08-03T17:30Z-18:00Z.
    const mondayLate = await context.service.createSlot(
      context.operatorId,
      slotInput(
        eveningRule.id,
        "2026-08-03T17:30:00.000Z",
        "2026-08-03T18:00:00.000Z",
      ),
    );
    // Tuesday 00:00-00:30 Dhaka = 2026-08-03T18:00Z-18:30Z.
    const tuesdayEarly = await context.service.createSlot(
      context.operatorId,
      slotInput(
        tuesdayEarlyRule.id,
        "2026-08-03T18:00:00.000Z",
        "2026-08-03T18:30:00.000Z",
      ),
    );
    // Tuesday 00:30-01:00 Dhaka = 2026-08-03T18:30Z-19:00Z.
    const tuesdayLate = await context.service.createSlot(
      context.operatorId,
      slotInput(
        tuesdayEarlyRule.id,
        "2026-08-03T18:30:00.000Z",
        "2026-08-03T19:00:00.000Z",
      ),
    );

    const aug3 = await context.service.listPublicSlots({
      date: "2026-08-03",
    });
    expect(aug3.items.map((slot) => slot.id)).toEqual([
      mondayMorning.id,
      mondayLate.id,
    ]);

    const aug4 = await context.service.listPublicSlots({
      date: "2026-08-04",
    });
    expect(aug4.items.map((slot) => slot.id)).toEqual([
      tuesdayEarly.id,
      tuesdayLate.id,
    ]);

    // UTC range [18:00Z, 19:00Z) is midnight-01:00 Dhaka on Aug 4.
    const fromTo = await context.service.listPublicSlots({
      from: "2026-08-03T18:00:00.000Z",
      to: "2026-08-03T19:00:00.000Z",
    });
    expect(fromTo.items.map((slot) => slot.id)).toEqual([
      tuesdayEarly.id,
      tuesdayLate.id,
    ]);

    await expectAppError(
      context.service.listPublicSlots({ date: "2026-08-03", from: "2026-08-03T00:00:00.000Z" }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      context.service.listPublicSlots({ date: "2026-02-30" }),
      400,
      "VALIDATION_ERROR",
    );
  });
});

describe("ScheduleLockService leases", () => {
  it("grants exclusive leases, enforces ownership, and supports expiry takeover", async () => {
    let currentNow = NOW;
    const repository = new InMemorySchedulingRepository(() => currentNow);
    const service = new ScheduleLockService({
      repository,
      now: () => currentNow,
      defaultLeaseMs: 30_000,
    });
    const operatorId = "650000000000000000000001";

    const lease = await service.acquireLease(operatorId);
    expect(lease.ownerToken).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(lease.expiresAt.getTime() - NOW.getTime()).toBe(30_000);

    await expectAppError(
      service.acquireLease(operatorId),
      409,
      "SCHEDULE_LOCK_BUSY",
    );

    currentNow = new Date(NOW.getTime() + 10_000);
    const renewed = await service.renewLease(operatorId, lease.ownerToken, {
      leaseMs: 60_000,
    });
    expect(renewed.expiresAt.getTime() - currentNow.getTime()).toBe(60_000);

    await expectAppError(
      service.renewLease(operatorId, "wrong-token"),
      409,
      "SCHEDULE_LOCK_NOT_OWNED",
    );
    await expectAppError(
      service.releaseLease(operatorId, "wrong-token"),
      409,
      "SCHEDULE_LOCK_NOT_OWNED",
    );

    // Another operator's lease is independent.
    const otherOperatorId = "650000000000000000000002";
    const otherLease = await service.acquireLease(otherOperatorId);
    expect(otherLease.ownerToken).not.toBe(lease.ownerToken);

    // Expire the first lease; renewal fails and a new owner can take over.
    currentNow = new Date(renewed.expiresAt.getTime() + 1);
    await expectAppError(
      service.renewLease(operatorId, lease.ownerToken),
      409,
      "SCHEDULE_LOCK_NOT_OWNED",
    );
    const takeover = await service.acquireLease(operatorId);
    expect(takeover.ownerToken).not.toBe(lease.ownerToken);
    await expectAppError(
      service.releaseLease(operatorId, lease.ownerToken),
      409,
      "SCHEDULE_LOCK_NOT_OWNED",
    );
    await service.releaseLease(operatorId, takeover.ownerToken);
    const state = await service.getLockState(operatorId);
    expect(state).toMatchObject({ active: false });

    const reacquired = await service.acquireLease(operatorId);
    expect(reacquired.ownerToken).not.toBe(takeover.ownerToken);
  });

  it("validates lease durations", async () => {
    const repository = new InMemorySchedulingRepository(() => NOW);
    const service = new ScheduleLockService({
      repository,
      now: () => NOW,
    });
    const operatorId = "650000000000000000000001";
    await expect(
      service.acquireLease(operatorId, { leaseMs: 999 }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      service.acquireLease(operatorId, { leaseMs: 5 * 60_000 + 1 }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      service.acquireLease(operatorId, { leaseMs: 1.5 }),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it("serializes concurrent acquisitions for the same operator", async () => {
    const repository = new InMemorySchedulingRepository(() => NOW);
    const service = new ScheduleLockService({
      repository,
      now: () => NOW,
    });
    const operatorId = "650000000000000000000001";
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => service.acquireLease(operatorId)),
    );
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(4);
    for (const result of rejected) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(AppError);
        expect((result.reason as AppError).code).toBe("SCHEDULE_LOCK_BUSY");
      }
    }
  });
});
