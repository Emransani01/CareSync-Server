import { Types } from "mongoose";

import {
  SYNTHETIC_AVAILABILITY_RULES,
  SYNTHETIC_CLINICS,
  SYNTHETIC_DEPARTMENTS,
  SYNTHETIC_FIXED_TIMESTAMP_ISO,
  SYNTHETIC_OPERATOR_PROFILES,
  SYNTHETIC_SLOTS,
  SYNTHETIC_USERS,
} from "./fixtures.js";
import { loadSeedConfig, type SeedConfig } from "./seedConfig.js";
import { SeedError } from "./seedError.js";

/**
 * Dependency order for synthetic seed records.
 * Every referenced record must already have been upserted earlier in the run.
 */
export const SEED_MODEL_ORDER = [
  "Department",
  "Clinic",
  "User",
  "OperatorProfile",
  "AvailabilityRule",
  "Slot",
] as const;

export type SeedModelName = (typeof SEED_MODEL_ORDER)[number];

export interface SeedUpsertResult {
  id: Types.ObjectId;
  created: boolean;
}

/**
 * Minimal persistence boundary used by the seed runner.
 * Implementations must perform insert-only upserts and must never delete or
 * overwrite existing records.
 */
export interface SeedStore {
  upsert(
    model: SeedModelName,
    filter: Record<string, unknown>,
    document: Record<string, unknown>,
  ): Promise<SeedUpsertResult>;
}

export interface SeedModelSummary {
  model: SeedModelName;
  processed: number;
  created: number;
  existing: number;
}

export interface SeedRunSummary {
  totalProcessed: number;
  totalCreated: number;
  totalExisting: number;
  models: SeedModelSummary[];
}

export type SeedStoreFactory = (
  config: SeedConfig,
) => SeedStore | Promise<SeedStore>;

function syntheticTimestamp(): Date {
  return new Date(SYNTHETIC_FIXED_TIMESTAMP_ISO);
}

function withSyntheticTimestamps(
  document: Record<string, unknown>,
): Record<string, unknown> {
  const timestamp = syntheticTimestamp();
  return {
    ...document,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function requireResolvedId(
  ids: ReadonlyMap<string, Types.ObjectId>,
  fixtureKey: string,
  referencedModel: SeedModelName,
): Types.ObjectId {
  const id = ids.get(fixtureKey);
  if (!id) {
    throw new SeedError(
      "SEED_FIXTURE_REFERENCE_INVALID",
      `Invalid synthetic fixture reference for ${referencedModel}.`,
    );
  }
  return id;
}

function resolveIds(
  ids: ReadonlyMap<string, Types.ObjectId>,
  fixtureKeys: readonly string[],
  referencedModel: SeedModelName,
): Types.ObjectId[] {
  return fixtureKeys.map((key) =>
    requireResolvedId(ids, key, referencedModel),
  );
}

/**
 * Deterministic, insert-only synthetic seed run.
 *
 * Each fixture is upserted by a stable natural key using `$setOnInsert`
 * semantics in the persistence store. Existing records are never modified or
 * deleted, so repeated runs are idempotent and unrelated data is preserved.
 * Later fixtures reference the actual resolved `_id` returned by earlier
 * upserts rather than assuming fixed database identifiers.
 */
export async function runSyntheticSeed(
  store: SeedStore,
): Promise<SeedRunSummary> {
  const summaries: SeedModelSummary[] = [];

  const createSummary = (model: SeedModelName): SeedModelSummary => {
    const summary: SeedModelSummary = {
      model,
      processed: 0,
      created: 0,
      existing: 0,
    };
    summaries.push(summary);
    return summary;
  };

  const upsertFixture = async (
    model: SeedModelName,
    filter: Record<string, unknown>,
    document: Record<string, unknown>,
    summary: SeedModelSummary,
  ): Promise<SeedUpsertResult> => {
    const result = await store.upsert(model, filter, document);
    summary.processed += 1;
    if (result.created) {
      summary.created += 1;
    } else {
      summary.existing += 1;
    }
    return result;
  };

  const departmentIds = new Map<string, Types.ObjectId>();
  const clinicIds = new Map<string, Types.ObjectId>();
  const operatorUserIds = new Map<string, Types.ObjectId>();
  const availabilityRuleIds = new Map<string, Types.ObjectId>();

  // 1. Departments (no dependencies).
  const departmentSummary = createSummary("Department");
  for (const fixture of SYNTHETIC_DEPARTMENTS) {
    const result = await upsertFixture(
      "Department",
      { slug: fixture.slug },
      withSyntheticTimestamps({
        name: fixture.name,
        slug: fixture.slug,
        description: fixture.description,
        icon: fixture.icon,
      }),
      departmentSummary,
    );
    departmentIds.set(fixture.key, result.id);
  }

  // 2. Clinics (depend on departments).
  const clinicSummary = createSummary("Clinic");
  for (const fixture of SYNTHETIC_CLINICS) {
    const result = await upsertFixture(
      "Clinic",
      { slug: fixture.slug },
      withSyntheticTimestamps({
        name: fixture.name,
        slug: fixture.slug,
        description: fixture.description,
        address: fixture.address,
        city: fixture.city,
        location: {
          type: fixture.location.type,
          coordinates: [...fixture.location.coordinates],
        },
        departmentIds: resolveIds(
          departmentIds,
          fixture.departmentKeys,
          "Department",
        ),
        amenities: [...fixture.amenities],
        verificationStatus: "pending",
        verificationDocumentIds: [],
      }),
      clinicSummary,
    );
    clinicIds.set(fixture.key, result.id);
  }

  // 3. Users (no dependencies; credential-free synthetic identities only).
  const userSummary = createSummary("User");
  for (const fixture of SYNTHETIC_USERS) {
    const result = await upsertFixture(
      "User",
      { email: fixture.email },
      withSyntheticTimestamps({
        name: fixture.name,
        email: fixture.email,
        role: fixture.role,
        status: fixture.status,
        emailVerified: fixture.emailVerified,
      }),
      userSummary,
    );
    if (fixture.role === "operator") {
      operatorUserIds.set(fixture.key, result.id);
    }
  }

  // 4. Operator profiles (depend on operator users, departments, clinics).
  const operatorProfileSummary = createSummary("OperatorProfile");
  for (const fixture of SYNTHETIC_OPERATOR_PROFILES) {
    const userId = requireResolvedId(operatorUserIds, fixture.userKey, "User");
    const departmentId = requireResolvedId(
      departmentIds,
      fixture.departmentKey,
      "Department",
    );
    const clinicIdsForProfile = resolveIds(
      clinicIds,
      fixture.clinicKeys,
      "Clinic",
    );

    await upsertFixture(
      "OperatorProfile",
      { userId },
      withSyntheticTimestamps({
        userId,
        licenseNumber: fixture.licenseNumber,
        bio: fixture.bio,
        qualifications: [...fixture.qualifications],
        experienceYears: fixture.experienceYears,
        departmentId,
        specialtyDepartmentIds: [],
        directoryRecordType: "demo",
        directoryReviewStatus: "not_required",
        directoryReviewHistory: [],
        profileProvenance: [],
        clinicIds: clinicIdsForProfile,
        verificationStatus: fixture.verificationStatus,
        verificationDocumentIds: [],
      }),
      operatorProfileSummary,
    );
  }

  // 5. Availability rules (depend on operator users, clinics, departments).
  const availabilityRuleSummary = createSummary("AvailabilityRule");
  for (const fixture of SYNTHETIC_AVAILABILITY_RULES) {
    const operatorId = requireResolvedId(
      operatorUserIds,
      fixture.operatorKey,
      "User",
    );
    const clinicId = requireResolvedId(clinicIds, fixture.clinicKey, "Clinic");
    const departmentId = requireResolvedId(
      departmentIds,
      fixture.departmentKey,
      "Department",
    );

    const naturalKey = {
      operatorId,
      clinicId,
      departmentId,
      dayOfWeek: fixture.dayOfWeek,
      startMinute: fixture.startMinute,
      endMinute: fixture.endMinute,
      mode: fixture.mode,
    };

    const result = await upsertFixture(
      "AvailabilityRule",
      naturalKey,
      withSyntheticTimestamps({
        ...naturalKey,
        timezone: fixture.timezone,
        slotDurationMinutes: fixture.slotDurationMinutes,
        active: fixture.active,
      }),
      availabilityRuleSummary,
    );
    availabilityRuleIds.set(fixture.key, result.id);
  }

  // 6. Slots (depend on availability rules, operator users, clinics, departments).
  const slotSummary = createSummary("Slot");
  for (const fixture of SYNTHETIC_SLOTS) {
    const availabilityRuleId = requireResolvedId(
      availabilityRuleIds,
      fixture.availabilityRuleKey,
      "AvailabilityRule",
    );
    const operatorId = requireResolvedId(
      operatorUserIds,
      fixture.operatorKey,
      "User",
    );
    const clinicId = requireResolvedId(clinicIds, fixture.clinicKey, "Clinic");
    const departmentId = requireResolvedId(
      departmentIds,
      fixture.departmentKey,
      "Department",
    );
    const startsAt = new Date(fixture.startsAt);
    const endsAt = new Date(fixture.endsAt);

    await upsertFixture(
      "Slot",
      { operatorId, startsAt },
      withSyntheticTimestamps({
        operatorId,
        clinicId,
        departmentId,
        availabilityRuleId,
        startsAt,
        endsAt,
        mode: fixture.mode,
        feePoisha: fixture.feePoisha,
        status: fixture.status,
      }),
      slotSummary,
    );
  }

  const totalProcessed = summaries.reduce(
    (total, summary) => total + summary.processed,
    0,
  );
  const totalCreated = summaries.reduce(
    (total, summary) => total + summary.created,
    0,
  );
  const totalExisting = summaries.reduce(
    (total, summary) => total + summary.existing,
    0,
  );

  return {
    totalProcessed,
    totalCreated,
    totalExisting,
    models: summaries,
  };
}

/**
 * Validates all seed configuration first, then creates a store and runs the
 * seed. Configuration failures occur before the store factory or any write.
 */
export async function runSyntheticSeedFromEnvironment(
  rawEnv: NodeJS.ProcessEnv,
  storeFactory: SeedStoreFactory,
): Promise<SeedRunSummary> {
  const config = loadSeedConfig(rawEnv);
  const store = await storeFactory(config);
  return runSyntheticSeed(store);
}
