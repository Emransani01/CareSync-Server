import { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  buildPagination,
} from "../src/discovery/discoveryService.js";
import {
  toClinicDetailDto,
  toDepartmentDetailDto,
  toOperatorDetailDto,
  toOperatorListItemDto,
} from "../src/discovery/discoveryDtos.js";
import type {
  ClinicPublicRecord,
  DepartmentPublicRecord,
  OperatorPublicRecord,
} from "../src/discovery/discoveryRepository.js";
import {
  caseInsensitiveContainsPattern,
  caseInsensitiveExactPattern,
  escapeRegex,
} from "../src/discovery/queryUtils.js";
import {
  clinicListQuerySchema,
  clinicSlugParamSchema,
  departmentListQuerySchema,
  departmentSlugParamSchema,
  operatorIdParamSchema,
  operatorListQuerySchema,
} from "../src/validation/discovery.schemas.js";

const VALID_OBJECT_ID = new Types.ObjectId().toHexString();

function expectSafeParseFailure(
  schema: { safeParse: (input: unknown) => { success: boolean } },
  input: unknown,
): void {
  expect(schema.safeParse(input).success).toBe(false);
}

describe("discovery query schemas", () => {
  it("applies documented defaults for all list endpoints", () => {
    for (const schema of [
      operatorListQuerySchema,
      clinicListQuerySchema,
      departmentListQuerySchema,
    ]) {
      const parsed = schema.parse({});
      expect(parsed).toMatchObject({
        sort: "name",
        order: "asc",
        page: 1,
        limit: 10,
      });
    }
  });

  it("parses allowlisted operator filters and integer poisha fees", () => {
    const parsed = operatorListQuerySchema.parse({
      q: "  heart  ",
      departmentId: ` ${VALID_OBJECT_ID} `,
      city: " Dhaka ",
      minFee: " 100 ",
      maxFee: "150000",
      sort: "experienceYears",
      order: "desc",
      page: "2",
      limit: "50",
    });

    expect(parsed).toMatchObject({
      q: "heart",
      departmentId: VALID_OBJECT_ID,
      city: "Dhaka",
      minFee: 100,
      maxFee: 150000,
      sort: "experienceYears",
      order: "desc",
      page: 2,
      limit: 50,
    });
  });

  it("accepts a manually entered city, area, district, or location up to the city limit", () => {
    expect(
      operatorListQuerySchema.parse({ city: "  Dhanmondi, Dhaka  " }).city,
    ).toBe("Dhanmondi, Dhaka");
    expect(
      operatorListQuerySchema.parse({ city: "x".repeat(100) }).city,
    ).toHaveLength(100);
  });

  it("validates canonical division/district identifiers and their relationship", () => {
    expect(operatorListQuerySchema.parse({ division: "dhaka" }).division).toBe("dhaka");
    expect(operatorListQuerySchema.parse({ district: "gazipur" }).district).toBe("gazipur");
    expect(operatorListQuerySchema.parse({ division: "dhaka", district: "gazipur" }).district).toBe("gazipur");
    expectSafeParseFailure(operatorListQuerySchema, { division: "unknown" });
    expectSafeParseFailure(operatorListQuerySchema, { district: "unknown" });
    expectSafeParseFailure(operatorListQuerySchema, { division: "dhaka", district: "khulna" });
  });

  it("accepts zero fees and equal minimum/maximum bounds", () => {
    expect(
      operatorListQuerySchema.safeParse({ minFee: "0", maxFee: "0" }).success,
    ).toBe(true);
    expect(
      operatorListQuerySchema.safeParse({
        minFee: "150000",
        maxFee: "150000",
      }).success,
    ).toBe(true);
  });

  it("rejects malformed, negative, fractional, exponential, and unsafe fees", () => {
    for (const minFee of [
      "-1",
      "-0",
      "10.5",
      "1e5",
      "+100",
      "0x10",
      "NaN",
      "Infinity",
      "abc",
      "",
      " ",
      "999999999999999999999",
    ]) {
      expectSafeParseFailure(operatorListQuerySchema, { minFee });
    }
  });

  it("rejects minFee greater than maxFee with a field-scoped issue", () => {
    const result = operatorListQuerySchema.safeParse({
      minFee: "200000",
      maxFee: "100000",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: ["maxFee"],
            message: "maxFee must be greater than or equal to minFee.",
          }),
        ]),
      );
    }
  });

  it("rejects unsupported sort fields and directions", () => {
    expectSafeParseFailure(operatorListQuerySchema, { sort: "email" });
    expectSafeParseFailure(operatorListQuerySchema, {
      sort: "profile.verificationStatus",
    });
    expectSafeParseFailure(operatorListQuerySchema, { order: "up" });
    expectSafeParseFailure(clinicListQuerySchema, { sort: "slug" });
    expectSafeParseFailure(departmentListQuerySchema, { sort: "icon" });
  });

  it("enforces pagination bounds", () => {
    for (const page of ["0", "-1", "1.5", "abc", "999999999999999999999"]) {
      expectSafeParseFailure(operatorListQuerySchema, { page });
    }
    for (const limit of ["0", "-1", "1.5", "51", "abc", "100"]) {
      expectSafeParseFailure(operatorListQuerySchema, { limit });
    }
  });

  it("rejects empty or overlong search/city values", () => {
    for (const q of ["", "   ", "x".repeat(101)]) {
      expectSafeParseFailure(operatorListQuerySchema, { q });
      expectSafeParseFailure(clinicListQuerySchema, { q });
      expectSafeParseFailure(departmentListQuerySchema, { q });
    }
    for (const city of ["", "   ", "x".repeat(101)]) {
      expectSafeParseFailure(operatorListQuerySchema, { city });
      expectSafeParseFailure(clinicListQuerySchema, { city });
    }
    expect(
      clinicListQuerySchema.safeParse({ q: "x".repeat(100) }).success,
    ).toBe(true);
  });

  it("rejects unknown parameters and cross-resource filters", () => {
    expectSafeParseFailure(operatorListQuerySchema, { minFee: "1", page: "1", extra: "x" });
    expectSafeParseFailure(operatorListQuerySchema, { page: "1", "sort[$where]": "1" });
    expectSafeParseFailure(operatorListQuerySchema, { $where: "1" });
    expectSafeParseFailure(clinicListQuerySchema, { minFee: "100" });
    expectSafeParseFailure(clinicListQuerySchema, { page: "1", unknown: "1" });
    expectSafeParseFailure(departmentListQuerySchema, { city: "Dhaka" });
    expectSafeParseFailure(departmentListQuerySchema, {
      departmentId: VALID_OBJECT_ID,
    });
    expectSafeParseFailure(departmentListQuerySchema, { page: "1", extra: "1" });
  });

  it("rejects MongoDB operator/object shapes and repeated-parameter arrays", () => {
    expectSafeParseFailure(operatorListQuerySchema, {
      departmentId: { $ne: null },
    });
    expectSafeParseFailure(operatorListQuerySchema, {
      q: { $regex: ".*" },
    });
    expectSafeParseFailure(operatorListQuerySchema, { q: ["a", "b"] });
    expectSafeParseFailure(operatorListQuerySchema, {
      sort: { $where: "1" },
    });
    expectSafeParseFailure(operatorListQuerySchema, {
      city: ["Dhaka", "Chattogram"],
    });
    expectSafeParseFailure(operatorListQuerySchema, {
      minFee: { $gte: "100" },
    });
    expectSafeParseFailure(clinicListQuerySchema, {
      departmentId: { $exists: true },
    });
    expectSafeParseFailure(departmentListQuerySchema, { q: ["heart", "brain"] });
    expectSafeParseFailure(operatorListQuerySchema, {
      page: { $gt: "0" },
    });
    expectSafeParseFailure(operatorListQuerySchema, {
      $or: [{ role: "operator" }],
    });
  });

  it("validates ObjectId and slug path parameters", () => {
    expect(operatorIdParamSchema.safeParse(VALID_OBJECT_ID).success).toBe(true);
    for (const id of ["", "abc", "z".repeat(24), `${VALID_OBJECT_ID}0`]) {
      expectSafeParseFailure(operatorIdParamSchema, id);
    }

    expect(clinicSlugParamSchema.safeParse("alpha-heart-clinic").success).toBe(
      true,
    );
    expect(clinicSlugParamSchema.safeParse("clinic-2").success).toBe(true);
    for (const slug of ["", "Alpha-Clinic", "bad_slug", "bad/slug", "a--b", "x y"]) {
      expectSafeParseFailure(clinicSlugParamSchema, slug);
    }
    expectSafeParseFailure(clinicSlugParamSchema, "a".repeat(161));

    expect(departmentSlugParamSchema.safeParse("cardiology").success).toBe(true);
    expectSafeParseFailure(departmentSlugParamSchema, "Cardiology");
    expectSafeParseFailure(departmentSlugParamSchema, "a".repeat(101));
  });
});

describe("discovery query utilities", () => {
  it("escapes regular-expression metacharacters for literal matching", () => {
    const input = "a.*b+(c)?[d]{2}^$|\\";
    const escaped = escapeRegex(input);
    expect(escaped).not.toBe(input);
    expect(new RegExp(`^${escaped}$`).test(input)).toBe(true);

    const contains = caseInsensitiveContainsPattern("a.*b");
    expect(contains.test("xxA.*Bxx")).toBe(true);
    expect(contains.test("aaab")).toBe(false);

    const exact = caseInsensitiveExactPattern("Dhaka");
    expect(exact.test("dhaka")).toBe(true);
    expect(exact.test("Dhaka Extra")).toBe(false);
  });
});

describe("public discovery DTO allowlists", () => {
  const OPERATOR_ID = new Types.ObjectId().toHexString();
  const DEPARTMENT_ID = new Types.ObjectId().toHexString();
  const CLINIC_ID = new Types.ObjectId().toHexString();

  it("emits only public operator fields and strips unexpected record properties", () => {
    const record = {
      id: OPERATOR_ID,
      name: "Dr. Test",
      avatarUrl: "https://cdn.example.test/avatar.png",
      bio: "Public bio",
      qualifications: ["MBBS"],
      experienceYears: 10,
      directoryRecordType: "real",
      department: {
        id: DEPARTMENT_ID,
        name: "Cardiology",
        slug: "cardiology",
        icon: "heart",
      },
      specialties: [
        {
          id: DEPARTMENT_ID,
          name: "Cardiology",
          slug: "cardiology",
          icon: "heart",
        },
      ],
      clinics: [
        {
          id: CLINIC_ID,
          name: "Test Clinic",
          slug: "test-clinic",
          city: "Dhaka",
          address: "123 Test Road",
          imagePublicId: "private-clinic-key",
        },
      ],
      availableFeeRange: { minPoisha: 100000, maxPoisha: 200000 },
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      email: "private@example.test",
      passwordHash: "sentinel-password-hash",
      licenseNumber: "SENTINEL-LICENSE",
      verificationStatus: "verified",
      verifiedBy: OPERATOR_ID,
      verificationDocumentIds: ["SENTINEL-DOCUMENT"],
    } as unknown as OperatorPublicRecord;

    const dto = toOperatorListItemDto(record);
    const detail = toOperatorDetailDto(record);

    expect(Object.keys(dto).sort()).toEqual(
      [
        "id",
        "name",
        "avatarUrl",
        "bio",
        "qualifications",
        "experienceYears",
        "directoryRecordType",
        "department",
        "specialties",
        "clinics",
        "availableFeeRange",
      ].sort(),
    );
    expect(Object.keys(dto.clinics[0] ?? {}).sort()).toEqual(
      ["id", "name", "slug", "city", "address"].sort(),
    );
    expect(Object.keys(dto.department ?? {}).sort()).toEqual(
      ["id", "name", "slug", "icon"].sort(),
    );
    expect(detail).toEqual(dto);
    expect(JSON.stringify(dto)).not.toMatch(
      /email|private@example|passwordHash|sentinel-password-hash|licenseNumber|SENTINEL-LICENSE|verificationStatus|verifiedBy|verificationDocumentIds|SENTINEL-DOCUMENT|imagePublicId|private-clinic-key|createdAt/,
    );
  });

  it("emits only public clinic fields including Location coordinates", () => {
    const record = {
      id: CLINIC_ID,
      name: "Test Clinic",
      slug: "test-clinic",
      description: "Public description",
      address: "123 Test Road",
      city: "Dhaka",
      location: { longitude: 90.4125, latitude: 23.8103 },
      imageUrl: "https://cdn.example.test/clinic.png",
      departments: [
        { id: DEPARTMENT_ID, name: "Cardiology", slug: "cardiology" },
      ],
      amenities: ["Parking"],
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      imagePublicId: "sentinel-public-id",
      verificationStatus: "verified",
      verifiedBy: OPERATOR_ID,
      verificationDocumentIds: ["SENTINEL-DOCUMENT"],
    } as unknown as ClinicPublicRecord;

    const dto = toClinicDetailDto(record);

    expect(Object.keys(dto).sort()).toEqual(
      [
        "id",
        "name",
        "slug",
        "description",
        "address",
        "city",
        "location",
        "imageUrl",
        "departments",
        "amenities",
      ].sort(),
    );
    expect(dto.location).toEqual({
      type: "Point",
      coordinates: [90.4125, 23.8103],
    });
    expect(JSON.stringify(dto)).not.toMatch(
      /imagePublicId|sentinel-public-id|verificationStatus|verifiedBy|verificationDocumentIds|SENTINEL-DOCUMENT|createdAt/,
    );
  });

  it("deduplicates repeated nested clinic and department associations in DTOs", () => {
    const OPERATOR_ID = new Types.ObjectId().toHexString();
    const DEPARTMENT_ID = new Types.ObjectId().toHexString();
    const CLINIC_ID = new Types.ObjectId().toHexString();
    const operatorRecord = {
      id: OPERATOR_ID,
      name: "Dr. Duplicate Associations",
      qualifications: [],
      directoryRecordType: "demo",
      department: {
        id: DEPARTMENT_ID,
        name: "Cardiology",
        slug: "cardiology",
      },
      specialties: [],
      clinics: [
        {
          id: CLINIC_ID,
          name: "Alpha Clinic",
          slug: "alpha-clinic",
          city: "Dhaka",
          address: "1 Test Road",
        },
        {
          id: CLINIC_ID,
          name: "Alpha Clinic",
          slug: "alpha-clinic",
          city: "Dhaka",
          address: "1 Test Road",
        },
      ],
      availableFeeRange: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    } as unknown as OperatorPublicRecord;

    const clinicRecord = {
      id: CLINIC_ID,
      name: "Alpha Clinic",
      slug: "alpha-clinic",
      address: "1 Test Road",
      city: "Dhaka",
      location: { longitude: 90.4125, latitude: 23.8103 },
      departments: [
        { id: DEPARTMENT_ID, name: "Cardiology", slug: "cardiology" },
        { id: DEPARTMENT_ID, name: "Cardiology", slug: "cardiology" },
      ],
      amenities: [],
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    } as unknown as ClinicPublicRecord;

    expect(toOperatorListItemDto(operatorRecord).clinics).toEqual([
      {
        id: CLINIC_ID,
        name: "Alpha Clinic",
        slug: "alpha-clinic",
        city: "Dhaka",
        address: "1 Test Road",
      },
    ]);
    expect(toClinicDetailDto(clinicRecord).departments).toEqual([
      { id: DEPARTMENT_ID, name: "Cardiology", slug: "cardiology" },
    ]);
  });

  it("emits only public department fields and strips unexpected properties", () => {
    const record = {
      id: DEPARTMENT_ID,
      name: "Cardiology",
      slug: "cardiology",
      description: "Heart care",
      icon: "heart",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      __v: 0,
      internalSecret: "sentinel-department-secret",
    } as unknown as DepartmentPublicRecord;

    const dto = toDepartmentDetailDto(record);

    expect(Object.keys(dto).sort()).toEqual(
      ["id", "name", "slug", "description", "icon"].sort(),
    );
    expect(JSON.stringify(dto)).not.toMatch(
      /createdAt|updatedAt|__v|internalSecret|sentinel-department-secret/,
    );
  });
});

describe("pagination metadata", () => {
  it("computes total pages and flags for empty, first, middle, and last pages", () => {
    expect(buildPagination(1, 10, 0)).toEqual({
      page: 1,
      limit: 10,
      totalItems: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    expect(buildPagination(1, 10, 25)).toEqual({
      page: 1,
      limit: 10,
      totalItems: 25,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(buildPagination(2, 10, 25)).toEqual({
      page: 2,
      limit: 10,
      totalItems: 25,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: true,
    });
    expect(buildPagination(3, 10, 25)).toEqual({
      page: 3,
      limit: 10,
      totalItems: 25,
      totalPages: 3,
      hasNextPage: false,
      hasPreviousPage: true,
    });
  });
});
