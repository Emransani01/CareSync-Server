import mongoose from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Department,
  DEPARTMENT_MODEL_NAME,
  type DepartmentFields,
} from "../src/models/Department.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { normalizeSlug } from "../src/models/shared/slug.js";
import { mapMongooseError } from "../src/utils/mongooseErrorMapper.js";

type RawDepartmentInput = Partial<Record<keyof DepartmentFields, unknown>>;

function validDepartmentInput(
  overrides: Partial<DepartmentFields> = {},
): Partial<DepartmentFields> {
  return {
    name: "Cardiology",
    slug: "cardiology",
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawDepartmentInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Department(input as Partial<DepartmentFields>)
    .validate()
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Department model registration and conventions", () => {
  it("registers the singular Department model with the explicit departments collection", () => {
    expect(Department.modelName).toBe("Department");
    expect(DEPARTMENT_MODEL_NAME).toBe("Department");
    expect(Department.collection.collectionName).toBe("departments");
    expect(COLLECTION_NAMES.departments).toBe("departments");
    expect(mongoose.models.Department).toBe(Department);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Department.schema.options.timestamps).toBe(true);
    expect(Department.schema.options.versionKey).toBe(false);
    expect(Department.schema.options.strict).toBe(true);
    expect(Department.schema.options.autoIndex).toBe(false);
    expect(Department.schema.path("createdAt")?.instance).toBe("Date");
    expect(Department.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only approved application paths and generated paths", () => {
    const allowedSchemaPaths = [
      "name",
      "slug",
      "description",
      "icon",
      "isActive",
      "_id",
      "createdAt",
      "updatedAt",
    ].sort();

    expect(Object.keys(Department.schema.paths).sort()).toEqual(
      allowedSchemaPaths,
    );
  });

  it("defines unique name and slug indexes with stable names", () => {
    const indexes = Department.schema.indexes();
    const nameIndexes = indexes.filter(([fields]) => "name" in fields);
    const slugIndexes = indexes.filter(([fields]) => "slug" in fields);

    expect(nameIndexes).toHaveLength(1);
    expect(nameIndexes[0]?.[0]).toEqual({ name: 1 });
    expect(nameIndexes[0]?.[1]).toMatchObject({
      unique: true,
      name: "uniq_departments_name",
      collation: { locale: "en", strength: 2 },
    });

    expect(slugIndexes).toHaveLength(1);
    expect(slugIndexes[0]?.[0]).toEqual({ slug: 1 });
    expect(slugIndexes[0]?.[1]).toMatchObject({
      unique: true,
      name: "uniq_departments_slug",
    });
    expect(slugIndexes[0]?.[1].collation).toBeUndefined();
  });

  it("does not define TTL or unapproved status indexes", () => {
    const indexes = Department.schema.indexes();
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("Department fields and validation", () => {
  it("accepts a valid department and trims fields", async () => {
    const department = new Department(
      validDepartmentInput({
        name: "  Cardiology  ",
        description: "  Heart care  ",
        icon: "  heart  ",
      }),
    );

    await expect(department.validate()).resolves.toBeUndefined();
    expect(department.name).toBe("Cardiology");
    expect(department.slug).toBe("cardiology");
    expect(department.description).toBe("Heart care");
    expect(department.icon).toBe("heart");
  });

  it("normalizes slug by trimming and lowercasing", () => {
    expect(normalizeSlug("  Internal-Medicine  ")).toBe("internal-medicine");

    const department = new Department(
      validDepartmentInput({ slug: "  Internal-Medicine  " }),
    );
    expect(department.slug).toBe("internal-medicine");
  });

  it("requires name and slug", async () => {
    const error = await validationErrorFor({
      name: undefined,
      slug: undefined,
    });

    expect(error.errors.name?.kind).toBe("required");
    expect(error.errors.slug?.kind).toBe("required");
  });

  it("rejects whitespace-only name and slug", async () => {
    const error = await validationErrorFor({
      name: "   ",
      slug: "   ",
    });

    expect(error.errors.name?.kind).toBe("required");
    expect(error.errors.slug?.kind).toBe("required");
  });

  it("rejects invalid slug formats", async () => {
    for (const slug of [
      "cardiology care",
      "-cardiology",
      "cardiology-",
      "cardiology--care",
    ]) {
      const error = await validationErrorFor(
        validDepartmentInput({ slug }),
      );
      expect(error.errors.slug?.kind).toBe("regexp");
    }
  });

  it("enforces maximum lengths for name, slug, description, and icon", async () => {
    const error = await validationErrorFor({
      name: "x".repeat(101),
      slug: "x".repeat(101),
      description: "x".repeat(2001),
      icon: "x".repeat(101),
    });

    expect(error.errors.name?.kind).toBe("maxlength");
    expect(error.errors.slug?.kind).toBe("maxlength");
    expect(error.errors.description?.kind).toBe("maxlength");
    expect(error.errors.icon?.kind).toBe("maxlength");
  });
});

describe("Department duplicate key safety", () => {
  it("maps a duplicate slug error without exposing the value", () => {
    const mapped = mapMongooseError({
      code: 11000,
      keyValue: { slug: "cardiology" },
    });

    expect(mapped).toMatchObject({
      statusCode: 409,
      code: "DUPLICATE_RESOURCE",
      details: { fields: ["slug"] },
    });
    expect(JSON.stringify(mapped)).not.toContain("cardiology");
  });
});
