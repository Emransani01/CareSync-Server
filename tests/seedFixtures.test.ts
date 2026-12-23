import { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import { AvailabilityRule } from "../src/models/AvailabilityRule.model.js";
import { Clinic } from "../src/models/Clinic.model.js";
import { Department } from "../src/models/Department.model.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { Slot } from "../src/models/Slot.model.js";
import { User } from "../src/models/User.model.js";
import {
  SYNTHETIC_AVAILABILITY_RULES,
  SYNTHETIC_CLINICS,
  SYNTHETIC_DEPARTMENTS,
  SYNTHETIC_EMAIL_DOMAIN,
  SYNTHETIC_LICENSE_PREFIX,
  SYNTHETIC_OPERATOR_PROFILES,
  SYNTHETIC_SLOTS,
  SYNTHETIC_USERS,
} from "../src/seed/fixtures.js";
import { SEED_MODEL_ORDER } from "../src/seed/seedRunner.js";

function expectUnique(values: readonly string[]): void {
  expect(new Set(values).size).toBe(values.length);
}

function collectKeys(value: unknown, collected: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectKeys(item, collected);
    }
    return collected;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      collected.push(key);
      collectKeys(nested, collected);
    }
  }
  return collected;
}

describe("synthetic seed fixtures", () => {
  it("defines the approved dependency order and expected fixture counts", () => {
    expect(SEED_MODEL_ORDER).toEqual([
      "Department",
      "Clinic",
      "User",
      "OperatorProfile",
      "AvailabilityRule",
      "Slot",
    ]);
    expect(SYNTHETIC_DEPARTMENTS).toHaveLength(2);
    expect(SYNTHETIC_CLINICS).toHaveLength(2);
    expect(SYNTHETIC_USERS).toHaveLength(3);
    expect(SYNTHETIC_OPERATOR_PROFILES).toHaveLength(2);
    expect(SYNTHETIC_AVAILABILITY_RULES).toHaveLength(3);
    expect(SYNTHETIC_SLOTS).toHaveLength(4);

    expectUnique(SYNTHETIC_DEPARTMENTS.map((item) => item.key));
    expectUnique(SYNTHETIC_DEPARTMENTS.map((item) => item.slug));
    expectUnique(SYNTHETIC_CLINICS.map((item) => item.key));
    expectUnique(SYNTHETIC_CLINICS.map((item) => item.slug));
    expectUnique(SYNTHETIC_USERS.map((item) => item.key));
    expectUnique(SYNTHETIC_USERS.map((item) => item.email));
    expectUnique(SYNTHETIC_OPERATOR_PROFILES.map((item) => item.key));
    expectUnique(SYNTHETIC_OPERATOR_PROFILES.map((item) => item.userKey));
    expectUnique(
      SYNTHETIC_OPERATOR_PROFILES.map((item) => item.licenseNumber),
    );
    expectUnique(SYNTHETIC_AVAILABILITY_RULES.map((item) => item.key));
    expectUnique(SYNTHETIC_SLOTS.map((item) => item.key));
    expectUnique(
      SYNTHETIC_SLOTS.map((item) => `${item.operatorKey}|${item.startsAt}`),
    );
  });

  it("validates every synthetic fixture against the existing Mongoose models", async () => {
    const departmentIds = new Map(
      SYNTHETIC_DEPARTMENTS.map((item) => [item.key, new Types.ObjectId()]),
    );
    const clinicIds = new Map(
      SYNTHETIC_CLINICS.map((item) => [item.key, new Types.ObjectId()]),
    );
    const userIds = new Map(
      SYNTHETIC_USERS.map((item) => [item.key, new Types.ObjectId()]),
    );
    const ruleIds = new Map(
      SYNTHETIC_AVAILABILITY_RULES.map((item) => [
        item.key,
        new Types.ObjectId(),
      ]),
    );

    for (const fixture of SYNTHETIC_DEPARTMENTS) {
      await expect(
        new Department({
          name: fixture.name,
          slug: fixture.slug,
          description: fixture.description,
          icon: fixture.icon,
        }).validate(),
      ).resolves.toBeUndefined();
    }

    for (const fixture of SYNTHETIC_CLINICS) {
      await expect(
        new Clinic({
          name: fixture.name,
          slug: fixture.slug,
          description: fixture.description,
          address: fixture.address,
          city: fixture.city,
          location: {
            type: fixture.location.type,
            coordinates: [...fixture.location.coordinates],
          },
          departmentIds: fixture.departmentKeys.map((key) =>
            departmentIds.get(key),
          ),
          amenities: [...fixture.amenities],
          verificationStatus: "pending",
          verificationDocumentIds: [],
        }).validate(),
      ).resolves.toBeUndefined();
    }

    for (const fixture of SYNTHETIC_USERS) {
      await expect(
        new User({
          name: fixture.name,
          email: fixture.email,
          role: fixture.role,
          status: fixture.status,
          emailVerified: fixture.emailVerified,
        }).validate(),
      ).resolves.toBeUndefined();
    }

    for (const fixture of SYNTHETIC_OPERATOR_PROFILES) {
      await expect(
        new OperatorProfile({
          userId: userIds.get(fixture.userKey),
          licenseNumber: fixture.licenseNumber,
          bio: fixture.bio,
          qualifications: [...fixture.qualifications],
          experienceYears: fixture.experienceYears,
          departmentId: departmentIds.get(fixture.departmentKey),
          clinicIds: fixture.clinicKeys.map((key) => clinicIds.get(key)),
          verificationStatus: fixture.verificationStatus,
          verificationDocumentIds: [],
        }).validate(),
      ).resolves.toBeUndefined();
    }

    for (const fixture of SYNTHETIC_AVAILABILITY_RULES) {
      await expect(
        new AvailabilityRule({
          operatorId: userIds.get(fixture.operatorKey),
          clinicId: clinicIds.get(fixture.clinicKey),
          departmentId: departmentIds.get(fixture.departmentKey),
          dayOfWeek: fixture.dayOfWeek,
          startMinute: fixture.startMinute,
          endMinute: fixture.endMinute,
          timezone: fixture.timezone,
          slotDurationMinutes: fixture.slotDurationMinutes,
          mode: fixture.mode,
          active: fixture.active,
        }).validate(),
      ).resolves.toBeUndefined();
    }

    for (const fixture of SYNTHETIC_SLOTS) {
      await expect(
        new Slot({
          operatorId: userIds.get(fixture.operatorKey),
          clinicId: clinicIds.get(fixture.clinicKey),
          departmentId: departmentIds.get(fixture.departmentKey),
          availabilityRuleId: ruleIds.get(fixture.availabilityRuleKey),
          startsAt: new Date(fixture.startsAt),
          endsAt: new Date(fixture.endsAt),
          mode: fixture.mode,
          feePoisha: fixture.feePoisha,
          status: fixture.status,
        }).validate(),
      ).resolves.toBeUndefined();
    }
  });

  it("keeps fixture references and dependency relationships valid", () => {
    const departmentKeys = new Set(SYNTHETIC_DEPARTMENTS.map((d) => d.key));
    const clinicKeys = new Set(SYNTHETIC_CLINICS.map((c) => c.key));
    const operatorUsers = SYNTHETIC_USERS.filter(
      (user) => user.role === "operator",
    );
    const operatorUserKeys = new Set(operatorUsers.map((user) => user.key));
    const profilesByUserKey = new Map(
      SYNTHETIC_OPERATOR_PROFILES.map((profile) => [
        profile.userKey,
        profile,
      ]),
    );

    // Departments and clinics.
    for (const clinic of SYNTHETIC_CLINICS) {
      expect(clinic.departmentKeys.length).toBeGreaterThan(0);
      for (const departmentKey of clinic.departmentKeys) {
        expect(departmentKeys.has(departmentKey)).toBe(true);
      }
      expect(new Set(clinic.amenities).size).toBe(clinic.amenities.length);
    }

    // Users and operator profiles.
    expect(new Set(operatorUsers.map((user) => user.key))).toEqual(
      new Set(profilesByUserKey.keys()),
    );
    for (const profile of SYNTHETIC_OPERATOR_PROFILES) {
      expect(operatorUserKeys.has(profile.userKey)).toBe(true);
      expect(departmentKeys.has(profile.departmentKey)).toBe(true);
      expect(profile.clinicKeys.length).toBeGreaterThan(0);
      for (const clinicKey of profile.clinicKeys) {
        expect(clinicKeys.has(clinicKey)).toBe(true);
      }
      expect(Number.isInteger(profile.experienceYears)).toBe(true);
      expect(profile.experienceYears).toBeGreaterThanOrEqual(0);
    }

    // Availability rules reference synthetic operators, clinics, departments,
    // and match the operator profile's department/clinic affiliations.
    const rulesByKey = new Map(
      SYNTHETIC_AVAILABILITY_RULES.map((rule) => [rule.key, rule]),
    );
    for (const rule of SYNTHETIC_AVAILABILITY_RULES) {
      const profile = profilesByUserKey.get(rule.operatorKey);
      expect(profile).toBeDefined();
      expect(departmentKeys.has(rule.departmentKey)).toBe(true);
      expect(clinicKeys.has(rule.clinicKey)).toBe(true);
      expect(rule.departmentKey).toBe(profile?.departmentKey);
      expect(profile?.clinicKeys).toContain(rule.clinicKey);
      expect(Number.isInteger(rule.dayOfWeek)).toBe(true);
      expect(rule.dayOfWeek).toBeGreaterThanOrEqual(0);
      expect(rule.dayOfWeek).toBeLessThanOrEqual(6);
      expect(rule.startMinute).toBeLessThan(rule.endMinute);
      expect(Number.isInteger(rule.slotDurationMinutes)).toBe(true);
      expect(rule.slotDurationMinutes).toBeGreaterThan(0);
      expect(rule.endMinute - rule.startMinute).toBeGreaterThanOrEqual(
        rule.slotDurationMinutes,
      );
    }

    // Slots reference an existing rule and match its operator, clinic,
    // department, mode, duration, and Dhaka local-time window.
    const dhakaOffsetMs = 6 * 60 * 60 * 1000;
    for (const slot of SYNTHETIC_SLOTS) {
      const rule = rulesByKey.get(slot.availabilityRuleKey);
      expect(rule).toBeDefined();
      expect(slot.operatorKey).toBe(rule?.operatorKey);
      expect(slot.clinicKey).toBe(rule?.clinicKey);
      expect(slot.departmentKey).toBe(rule?.departmentKey);
      expect(slot.mode).toBe(rule?.mode);

      const startsAt = new Date(slot.startsAt);
      const endsAt = new Date(slot.endsAt);
      expect(Number.isNaN(startsAt.getTime())).toBe(false);
      expect(Number.isNaN(endsAt.getTime())).toBe(false);
      expect(endsAt.getTime()).toBeGreaterThan(startsAt.getTime());
      expect(endsAt.getTime() - startsAt.getTime()).toBe(
        (rule?.slotDurationMinutes ?? 0) * 60_000,
      );

      const localStart = new Date(startsAt.getTime() + dhakaOffsetMs);
      const localMinute =
        localStart.getUTCHours() * 60 + localStart.getUTCMinutes();
      expect(localStart.getUTCDay()).toBe(rule?.dayOfWeek);
      expect(localMinute).toBeGreaterThanOrEqual(rule?.startMinute ?? -1);
      expect(
        localMinute + (rule?.slotDurationMinutes ?? 0),
      ).toBeLessThanOrEqual(rule?.endMinute ?? -1);

      expect(Number.isSafeInteger(slot.feePoisha)).toBe(true);
      expect(slot.feePoisha).toBeGreaterThanOrEqual(0);
      expect(slot.status).toBe("available");
    }
  });

  it("clearly marks all fixture data as synthetic and contains no credentials or real patient data", () => {
    const allFixtures = {
      departments: SYNTHETIC_DEPARTMENTS,
      clinics: SYNTHETIC_CLINICS,
      users: SYNTHETIC_USERS,
      operatorProfiles: SYNTHETIC_OPERATOR_PROFILES,
      availabilityRules: SYNTHETIC_AVAILABILITY_RULES,
      slots: SYNTHETIC_SLOTS,
    };

    const serialized = JSON.stringify(allFixtures);
    expect(serialized).not.toMatch(/mongodb(\+srv)?:\/\//i);
    expect(serialized).not.toMatch(/passwordHash|password|client_secret/i);
    expect(serialized).not.toMatch(/api[_-]?key|private[_-]?key|bearer\s/i);
    expect(serialized).not.toMatch(/sk-[A-Za-z0-9]{8,}|AIza[0-9A-Za-z_-]{10,}/);

    const forbiddenKeyPattern =
      /(password|passwd|secret|token|api[_-]?key|credential|private[_-]?key|jwt|cookie|authorization|credit[_-]?card)/i;
    const fixtureKeys = collectKeys(allFixtures);
    expect(
      fixtureKeys.filter((key) => forbiddenKeyPattern.test(key)),
    ).toEqual([]);

    for (const department of SYNTHETIC_DEPARTMENTS) {
      expect(department.name.startsWith("Synthetic ")).toBe(true);
      expect(department.slug.startsWith("synthetic-")).toBe(true);
    }

    for (const clinic of SYNTHETIC_CLINICS) {
      expect(clinic.name.startsWith("Synthetic ")).toBe(true);
      expect(clinic.slug.startsWith("synthetic-")).toBe(true);
      expect(clinic.address.startsWith("Synthetic ")).toBe(true);
    }

    for (const user of SYNTHETIC_USERS) {
      expect(user.name.startsWith("Synthetic ")).toBe(true);
      expect(user.email.endsWith(`@${SYNTHETIC_EMAIL_DOMAIN}`)).toBe(true);
      expect(user.emailVerified).toBe(false);
      expect(["operator", "patient"]).toContain(user.role);
      expect(Object.keys(user).sort()).toEqual(
        ["email", "emailVerified", "key", "name", "role", "status"].sort(),
      );
    }

    for (const profile of SYNTHETIC_OPERATOR_PROFILES) {
      expect(profile.licenseNumber.startsWith(SYNTHETIC_LICENSE_PREFIX)).toBe(
        true,
      );
      expect(profile.verificationStatus).toBe("pending");
      for (const qualification of profile.qualifications) {
        expect(qualification.startsWith("Synthetic ")).toBe(true);
      }
    }
  });
});
