import { describe, expect, it } from "vitest";

import {
  applyDepartmentBootstrap,
  DepartmentBootstrapError,
  planDepartmentBootstrap,
  type DepartmentBootstrapExistingRecord,
  type DepartmentBootstrapStore,
} from "../src/departments/departmentBootstrap.js";
import {
  PLATFORM_DEPARTMENTS,
  type PlatformDepartmentDefinition,
} from "../src/departments/departmentCatalog.js";
import {
  loadDepartmentBootstrapConfig,
  parseDepartmentBootstrapArgs,
} from "../src/scripts/bootstrapDepartments.js";

class InMemoryBootstrapStore implements DepartmentBootstrapStore {
  public readonly records = new Map<string, DepartmentBootstrapExistingRecord>();
  public insertCalls = 0;

  async findBySlug(
    slug: string,
  ): Promise<DepartmentBootstrapExistingRecord | null> {
    for (const record of this.records.values()) {
      if (record.slug === slug) {
        return { ...record };
      }
    }
    return null;
  }

  async findByName(
    name: string,
  ): Promise<DepartmentBootstrapExistingRecord | null> {
    const normalized = name.trim().toLowerCase();
    for (const record of this.records.values()) {
      if (record.name.toLowerCase() === normalized) {
        return { ...record };
      }
    }
    return null;
  }

  async insert(
    definition: PlatformDepartmentDefinition,
  ): Promise<"created" | "existing"> {
    this.insertCalls += 1;
    if (await this.findBySlug(definition.slug)) {
      return "existing";
    }
    this.records.set(definition.slug, {
      id: definition.slug,
      name: definition.name,
      slug: definition.slug,
    });
    return "created";
  }
}

describe("platform department catalog", () => {
  it("defines the six required real departments with unique names and slugs", () => {
    expect(PLATFORM_DEPARTMENTS.map((item) => item.name)).toEqual([
      "Cardiology",
      "Neurology",
      "Pediatrics",
      "Dermatology",
      "Orthopedics",
      "General Medicine",
    ]);
    expect(new Set(PLATFORM_DEPARTMENTS.map((item) => item.slug)).size).toBe(6);
    expect(
      PLATFORM_DEPARTMENTS.every(
        (item) =>
          item.description.length > 0 &&
          !item.name.toLowerCase().startsWith("synthetic"),
      ),
    ).toBe(true);
  });
});

describe("initial department configuration", () => {
  it("creates the six departments once and is idempotent on re-run", async () => {
    const store = new InMemoryBootstrapStore();

    const first = await applyDepartmentBootstrap(store);
    expect(first.created).toEqual(PLATFORM_DEPARTMENTS.map((item) => item.slug));
    expect(first.existing).toEqual([]);
    expect(store.records.size).toBe(6);

    const second = await applyDepartmentBootstrap(store);
    expect(second.created).toEqual([]);
    expect(second.existing).toHaveLength(6);
    expect(store.records.size).toBe(6);
    expect(store.insertCalls).toBe(6);
  });

  it("never overwrites an existing department edited by an admin", async () => {
    const store = new InMemoryBootstrapStore();
    store.records.set("cardiology", {
      id: "existing-cardiology",
      name: "Heart and Vascular Center",
      slug: "cardiology",
    });

    const plan = await planDepartmentBootstrap(store);
    expect(plan.existing).toEqual([
      {
        id: "existing-cardiology",
        name: "Heart and Vascular Center",
        slug: "cardiology",
      },
    ]);
    expect(plan.toCreate.map((item) => item.slug)).not.toContain("cardiology");

    await applyDepartmentBootstrap(store);
    expect(store.records.get("cardiology")?.name).toBe(
      "Heart and Vascular Center",
    );
  });

  it("aborts without writing when a desired name belongs to a different slug", async () => {
    const store = new InMemoryBootstrapStore();
    store.records.set("heart", {
      id: "existing-heart",
      name: "Cardiology",
      slug: "heart",
    });

    await expect(applyDepartmentBootstrap(store)).rejects.toMatchObject({
      code: "DEPARTMENT_BOOTSTRAP_CONFLICT",
    });
    expect(store.records.size).toBe(1);
    expect(store.insertCalls).toBe(0);

    const plan = await planDepartmentBootstrap(store);
    expect(plan.conflicts).toEqual([
      {
        name: "Cardiology",
        desiredSlug: "cardiology",
        existingSlug: "heart",
      },
    ]);
  });

  it("is a DepartmentBootstrapError with a stable code", async () => {
    const store = new InMemoryBootstrapStore();
    store.records.set("heart", {
      id: "existing-heart",
      name: "Cardiology",
      slug: "heart",
    });
    await expect(
      applyDepartmentBootstrap(store),
    ).rejects.toBeInstanceOf(DepartmentBootstrapError);
  });
});

describe("department bootstrap CLI configuration", () => {
  it("defaults to a read-only plan and accepts only --apply", () => {
    expect(parseDepartmentBootstrapArgs([])).toBe("plan");
    expect(parseDepartmentBootstrapArgs(["--apply"])).toBe("apply");
    expect(() => parseDepartmentBootstrapArgs(["--drop"])).toThrowError(
      DepartmentBootstrapError,
    );
    expect(() =>
      parseDepartmentBootstrapArgs(["--apply", "--plan"]),
    ).toThrowError(DepartmentBootstrapError);
  });

  it("requires the explicit enable flag and a MongoDB URI without echoing values", () => {
    expect(() => loadDepartmentBootstrapConfig({})).toThrowError(
      /DEPARTMENTS_BOOTSTRAP_ENABLED/,
    );
    expect(() =>
      loadDepartmentBootstrapConfig({
        DEPARTMENTS_BOOTSTRAP_ENABLED: "true",
        MONGODB_URI: "https://not-a-mongo-uri",
      }),
    ).toThrowError(/MONGODB_URI/);

    const config = loadDepartmentBootstrapConfig({
      DEPARTMENTS_BOOTSTRAP_ENABLED: "true",
      MONGODB_URI: "mongodb://127.0.0.1:27017/caresync_test",
    });
    expect(config.mongodbUri).toBe("mongodb://127.0.0.1:27017/caresync_test");
  });
});
