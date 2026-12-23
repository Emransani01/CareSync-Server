import {
  PLATFORM_DEPARTMENTS,
  type PlatformDepartmentDefinition,
} from "./departmentCatalog.js";

export interface DepartmentBootstrapExistingRecord {
  id: string;
  name: string;
  slug: string;
}

/**
 * Minimal persistence boundary for the initial department configuration.
 * Tests use an in-memory implementation; the CLI wires the Mongoose one.
 */
export interface DepartmentBootstrapStore {
  findBySlug(slug: string): Promise<DepartmentBootstrapExistingRecord | null>;
  /** Case-insensitive exact name lookup matching the model's collation. */
  findByName(name: string): Promise<DepartmentBootstrapExistingRecord | null>;
  /** Insert-only: an existing slug must never be overwritten. */
  insert(
    definition: PlatformDepartmentDefinition,
  ): Promise<"created" | "existing">;
}

export interface DepartmentBootstrapConflict {
  name: string;
  desiredSlug: string;
  existingSlug: string;
}

export interface DepartmentBootstrapPlan {
  toCreate: PlatformDepartmentDefinition[];
  existing: DepartmentBootstrapExistingRecord[];
  conflicts: DepartmentBootstrapConflict[];
}

export interface DepartmentBootstrapSummary {
  created: string[];
  existing: string[];
}

export type DepartmentBootstrapErrorCode =
  | "DEPARTMENT_BOOTSTRAP_CONFLICT"
  | "DEPARTMENT_BOOTSTRAP_FAILED";

export class DepartmentBootstrapError extends Error {
  public readonly code: DepartmentBootstrapErrorCode;

  constructor(code: DepartmentBootstrapErrorCode, message: string) {
    super(message);
    this.name = "DepartmentBootstrapError";
    this.code = code;
  }
}

/**
 * Computes what the idempotent bootstrap would do without writing anything.
 *
 * - An existing slug is preserved exactly, even if an admin renamed the
 *   department: records are never overwritten.
 * - A different slug already using the desired name is a conflict, because
 *   inserting would violate the case-insensitive unique name index.
 */
export async function planDepartmentBootstrap(
  store: DepartmentBootstrapStore,
  definitions: readonly PlatformDepartmentDefinition[] = PLATFORM_DEPARTMENTS,
): Promise<DepartmentBootstrapPlan> {
  const plan: DepartmentBootstrapPlan = {
    toCreate: [],
    existing: [],
    conflicts: [],
  };

  for (const definition of definitions) {
    const bySlug = await store.findBySlug(definition.slug);
    if (bySlug) {
      plan.existing.push(bySlug);
      continue;
    }
    const byName = await store.findByName(definition.name);
    if (byName) {
      plan.conflicts.push({
        name: definition.name,
        desiredSlug: definition.slug,
        existingSlug: byName.slug,
      });
      continue;
    }
    plan.toCreate.push(definition);
  }

  return plan;
}

/**
 * Applies the bootstrap idempotently. If any name conflict exists, nothing is
 * written, so a failed run cannot leave a half-configured catalog. Re-running
 * after a partial external failure simply creates what is still missing.
 */
export async function applyDepartmentBootstrap(
  store: DepartmentBootstrapStore,
  definitions: readonly PlatformDepartmentDefinition[] = PLATFORM_DEPARTMENTS,
): Promise<DepartmentBootstrapSummary> {
  const plan = await planDepartmentBootstrap(store, definitions);
  if (plan.conflicts.length > 0) {
    const names = plan.conflicts
      .map(
        (conflict) =>
          `${conflict.name} (desired slug "${conflict.desiredSlug}", existing slug "${conflict.existingSlug}")`,
      )
      .join("; ");
    throw new DepartmentBootstrapError(
      "DEPARTMENT_BOOTSTRAP_CONFLICT",
      `Department name conflicts must be resolved by an admin before bootstrapping: ${names}`,
    );
  }

  const created: string[] = [];
  const existing: string[] = [];
  for (const definition of plan.toCreate) {
    const result = await store.insert(definition);
    if (result === "created") {
      created.push(definition.slug);
    } else {
      // A concurrent run inserted the same slug first; it is now existing.
      existing.push(definition.slug);
    }
  }

  return {
    created,
    existing: [...plan.existing.map((record) => record.slug), ...existing],
  };
}
