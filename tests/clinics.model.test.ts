import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Clinic,
  CLINIC_MODEL_NAME,
  type ClinicFields,
} from "../src/models/Clinic.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { mapMongooseError } from "../src/utils/mongooseErrorMapper.js";

const SYNTHETIC_USER_ID = new Types.ObjectId();
const SYNTHETIC_DEPARTMENT_ID = new Types.ObjectId();
const SYNTHETIC_DOCUMENT_ID = new Types.ObjectId();

type RawClinicInput = Partial<Record<keyof ClinicFields, unknown>>;

function validClinicInput(
  overrides: Partial<ClinicFields> = {},
): Partial<ClinicFields> {
  return {
    name: "Synthetic Clinic",
    slug: "synthetic-clinic",
    address: "123 Synthetic Road",
    city: "Dhaka",
    location: {
      type: "Point",
      coordinates: [90.4125, 23.8103],
    },
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawClinicInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Clinic(input as Partial<ClinicFields>)
    .validate()
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Clinic model registration and conventions", () => {
  it("registers the singular Clinic model with the explicit clinics collection", () => {
    expect(Clinic.modelName).toBe("Clinic");
    expect(CLINIC_MODEL_NAME).toBe("Clinic");
    expect(Clinic.collection.collectionName).toBe("clinics");
    expect(COLLECTION_NAMES.clinics).toBe("clinics");
    expect(mongoose.models.Clinic).toBe(Clinic);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Clinic.schema.options.timestamps).toBe(true);
    expect(Clinic.schema.options.versionKey).toBe(false);
    expect(Clinic.schema.options.strict).toBe(true);
    expect(Clinic.schema.options.autoIndex).toBe(false);
    expect(Clinic.schema.path("createdAt")?.instance).toBe("Date");
    expect(Clinic.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only approved application paths and generated paths", () => {
    const allowedSchemaPaths = [
      "name",
      "slug",
      "description",
      "address",
      "city",
      "division",
      "district",
      "upazila",
      "location",
      "imageUrl",
      "imagePublicId",
      "departmentIds",
      "amenities",
      "verificationStatus",
      "verificationSubmittedAt",
      "verifiedAt",
      "verifiedBy",
      "verificationDocumentIds",
      "_id",
      "createdAt",
      "updatedAt",
    ].sort();

    expect(Object.keys(Clinic.schema.paths).sort()).toEqual(
      allowedSchemaPaths,
    );
  });

  it("defines the approved unique, geospatial, and compound indexes", () => {
    const indexes = Clinic.schema.indexes();
    const slugIndexes = indexes.filter(([fields]) => "slug" in fields);
    const locationIndexes = indexes.filter(
      ([fields]) => fields.location === "2dsphere",
    );
    const cityStatusIndexes = indexes.filter(
      ([fields]) => "city" in fields && "verificationStatus" in fields,
    );
    const departmentStatusIndexes = indexes.filter(
      ([fields]) =>
        "departmentIds" in fields && "verificationStatus" in fields,
    );
    const locationStatusIndexes = indexes.filter(
      ([fields]) =>
        "division" in fields &&
        "district" in fields &&
        "verificationStatus" in fields,
    );

    expect(slugIndexes).toHaveLength(1);
    expect(slugIndexes[0]?.[0]).toEqual({ slug: 1 });
    expect(slugIndexes[0]?.[1]).toMatchObject({
      unique: true,
      name: "uniq_clinics_slug",
    });

    expect(locationIndexes).toHaveLength(1);
    expect(locationIndexes[0]?.[1]).toMatchObject({
      name: "geo_clinics_location",
    });

    expect(cityStatusIndexes).toHaveLength(1);
    expect(cityStatusIndexes[0]?.[0]).toEqual({
      city: 1,
      verificationStatus: 1,
    });
    expect(cityStatusIndexes[0]?.[1]).toMatchObject({
      name: "idx_clinics_city_status",
    });

    expect(departmentStatusIndexes).toHaveLength(1);
    expect(departmentStatusIndexes[0]?.[0]).toEqual({
      departmentIds: 1,
      verificationStatus: 1,
    });
    expect(departmentStatusIndexes[0]?.[1]).toMatchObject({
      name: "idx_clinics_departments_status",
    });

    expect(locationStatusIndexes).toHaveLength(1);
    expect(locationStatusIndexes[0]?.[0]).toEqual({
      division: 1,
      district: 1,
      verificationStatus: 1,
    });
    expect(locationStatusIndexes[0]?.[1]).toMatchObject({
      name: "idx_clinics_division_district_status",
    });
  });

  it("does not define a TTL index", () => {
    const indexes = Clinic.schema.indexes();
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("Clinic fields, normalization, and validation", () => {
  it("accepts a valid clinic with default arrays and pending verification", async () => {
    const clinic = new Clinic(validClinicInput());

    await expect(clinic.validate()).resolves.toBeUndefined();
    expect(clinic.slug).toBe("synthetic-clinic");
    expect(clinic.departmentIds).toEqual([]);
    expect(clinic.amenities).toEqual([]);
    expect(clinic.verificationStatus).toBe("pending");
    expect(clinic.verificationSubmittedAt).toBeUndefined();
    expect(clinic.verifiedAt).toBeUndefined();
    expect(clinic.verificationDocumentIds).toEqual([]);
  });

  it("requires name, slug, address, city, and location", async () => {
    const error = await validationErrorFor({});

    expect(error.errors.name?.kind).toBe("required");
    expect(error.errors.slug?.kind).toBe("required");
    expect(error.errors.address?.kind).toBe("required");
    expect(error.errors.city?.kind).toBe("required");
    expect(error.errors.location?.kind).toBe("required");
  });

  it("normalizes slug by trimming and lowercasing", async () => {
    const clinic = new Clinic(
      validClinicInput({ slug: "  Synthetic-Clinic-2  " }),
    );

    await expect(clinic.validate()).resolves.toBeUndefined();
    expect(clinic.slug).toBe("synthetic-clinic-2");
  });

  it("rejects invalid slug and URL formats", async () => {
    const error = await validationErrorFor(
      validClinicInput({
        slug: "invalid slug",
        imageUrl: "ftp://example.test/image.png",
      }),
    );

    expect(error.errors.slug?.kind).toBe("regexp");
    expect(error.errors.imageUrl?.kind).toBe("regexp");
  });

  it("accepts valid GeoJSON Point coordinates and trims address/city", async () => {
    const clinic = new Clinic(
      validClinicInput({
        address: "  123 Synthetic Road  ",
        city: "  Dhaka  ",
        description: "  Synthetic description  ",
      }),
    );

    await expect(clinic.validate()).resolves.toBeUndefined();
    expect(clinic.address).toBe("123 Synthetic Road");
    expect(clinic.city).toBe("Dhaka");
    expect(clinic.description).toBe("Synthetic description");
    expect(clinic.location.type).toBe("Point");
    expect(clinic.location.coordinates).toEqual([90.4125, 23.8103]);
  });

  it("rejects malformed or out-of-range GeoJSON coordinates", async () => {
    for (const coordinates of [
      [90.4125],
      [90.4125, 23.8103, 10],
      [181, 23.8103],
      [90.4125, -91],
    ]) {
      const error = await validationErrorFor(
        validClinicInput({
          location: {
            type: "Point",
            coordinates,
          },
        }),
      );

      const coordinateError =
        error.errors["location.coordinates"] ?? error.errors.location;
      expect(coordinateError).toBeDefined();
    }
  });

  it("rejects non-Point GeoJSON types", async () => {
    const error = await validationErrorFor(
      validClinicInput({
        location: {
          type: "Polygon",
          coordinates: [90.4125, 23.8103],
        },
      }),
    );

    const typeError = error.errors["location.type"] ?? error.errors.location;
    expect(typeError).toBeDefined();
  });

  it("accepts a valid structured Bangladesh location and normalizes slugs", async () => {
    const clinic = new Clinic(
      validClinicInput({
        division: "  DHAKA  ",
        district: "  DHAKA  ",
      }),
    );

    await expect(clinic.validate()).resolves.toBeUndefined();
    expect(clinic.division).toBe("dhaka");
    expect(clinic.district).toBe("dhaka");
    // Legacy free-text fields remain intact.
    expect(clinic.city).toBe("Dhaka");
    expect(clinic.address).toBe("123 Synthetic Road");
  });

  it("keeps legacy clinics without structured location valid", async () => {
    const clinic = new Clinic(validClinicInput());

    await expect(clinic.validate()).resolves.toBeUndefined();
    expect(clinic.division).toBeUndefined();
    expect(clinic.district).toBeUndefined();
  });

  it("rejects unknown divisions and districts", async () => {
    const badDivision = await validationErrorFor(
      validClinicInput({ division: "atlantis", district: "dhaka" }),
    );
    expect(badDivision.errors.division?.kind).toBe("enum");

    const badDistrict = await validationErrorFor(
      validClinicInput({ division: "dhaka", district: "atlantis" }),
    );
    expect(badDistrict.errors.district?.kind).toBe("user defined");
  });

  it("rejects a district that does not belong to the selected division", async () => {
    const error = await validationErrorFor(
      validClinicInput({ division: "dhaka", district: "khulna" }),
    );

    expect(error.errors.district?.kind).toBe("user defined");
  });

  it("rejects a partial structured location", async () => {
    const divisionOnly = await validationErrorFor(
      validClinicInput({ division: "dhaka" }),
    );
    expect(divisionOnly.errors.division).toBeDefined();
    expect(divisionOnly.errors.district).toBeDefined();

    const districtOnly = await validationErrorFor(
      validClinicInput({ district: "dhaka" }),
    );
    expect(districtOnly.errors.division).toBeDefined();
    expect(districtOnly.errors.district).toBeDefined();
  });

  it("supports department and verification document ObjectId arrays", async () => {
    const clinic = new Clinic(
      validClinicInput({
        departmentIds: [SYNTHETIC_DEPARTMENT_ID],
        verificationDocumentIds: [SYNTHETIC_DOCUMENT_ID],
      }),
    );

    await expect(clinic.validate()).resolves.toBeUndefined();
    expect(clinic.departmentIds).toEqual([SYNTHETIC_DEPARTMENT_ID]);
    expect(clinic.verificationDocumentIds).toEqual([SYNTHETIC_DOCUMENT_ID]);
  });

  it("rejects invalid ObjectIds in departmentIds", async () => {
    const error = await validationErrorFor(
      validClinicInput({
        departmentIds: ["not-an-object-id"],
      }),
    );

    expect(
      Object.keys(error.errors).some((path) =>
        path.startsWith("departmentIds"),
      ),
    ).toBe(true);
  });

  it("normalizes and validates amenities", async () => {
    const clinic = new Clinic(
      validClinicInput({
        amenities: ["  Parking  ", "WiFi"],
      }),
    );

    await expect(clinic.validate()).resolves.toBeUndefined();
    expect(clinic.amenities).toEqual(["Parking", "WiFi"]);

    const duplicate = await validationErrorFor(
      validClinicInput({ amenities: ["Parking", "Parking"] }),
    );
    expect(duplicate.errors.amenities?.kind).toBe("user defined");

    const empty = await validationErrorFor(
      validClinicInput({ amenities: ["  "] }),
    );
    expect(empty.errors.amenities?.kind).toBe("user defined");
  });
});

describe("Clinic verification, security, and duplicate safety", () => {
  it("accepts verified status only with verifiedAt and verifiedBy", async () => {
    const verifiedAt = new Date("2026-03-04T05:06:07.000Z");
    const clinic = new Clinic(
      validClinicInput({
        verificationStatus: "verified",
        verificationSubmittedAt: new Date("2026-03-01T00:00:00.000Z"),
        verifiedAt,
        verifiedBy: SYNTHETIC_USER_ID,
      }),
    );

    await expect(clinic.validate()).resolves.toBeUndefined();
    expect(clinic.verificationStatus).toBe("verified");
    expect(clinic.verifiedAt?.toISOString()).toBe(verifiedAt.toISOString());
    expect(clinic.verifiedBy).toEqual(SYNTHETIC_USER_ID);
  });

  it("rejects verified status without verifiedAt or verifiedBy", async () => {
    const error = await validationErrorFor(
      validClinicInput({ verificationStatus: "verified" }),
    );

    expect(error.errors.verifiedAt?.kind).toBe("user defined");
    expect(error.errors.verifiedBy?.kind).toBe("user defined");
  });

  it("rejects unsupported verification statuses", async () => {
    const error = await validationErrorFor(
      validClinicInput({ verificationStatus: "approved" }),
    );

    expect(error.errors.verificationStatus?.kind).toBe("enum");
  });

  it("marks imagePublicId and verificationDocumentIds as sensitive", () => {
    expect(Clinic.schema.path("imagePublicId")?.options.select).toBe(false);
    expect(
      Clinic.schema.path("verificationDocumentIds")?.options.select,
    ).toBe(false);
  });

  it("removes sensitive fields from JSON and plain-object serialization", () => {
    const clinic = new Clinic(
      validClinicInput({
        imageUrl: "https://example.test/clinic.png",
        imagePublicId: "synthetic-public-id",
        verificationDocumentIds: [SYNTHETIC_DOCUMENT_ID],
      }),
    );

    const json = clinic.toJSON() as unknown as Record<string, unknown>;
    const plain = clinic.toObject() as unknown as Record<string, unknown>;

    expect(json).not.toHaveProperty("imagePublicId");
    expect(plain).not.toHaveProperty("imagePublicId");
    expect(json).not.toHaveProperty("verificationDocumentIds");
    expect(plain).not.toHaveProperty("verificationDocumentIds");
    expect(JSON.stringify(clinic)).not.toContain("synthetic-public-id");
    expect(json).toMatchObject({
      name: "Synthetic Clinic",
      slug: "synthetic-clinic",
      imageUrl: "https://example.test/clinic.png",
    });
  });

  it("maps a duplicate slug error without exposing the value", () => {
    const mapped = mapMongooseError({
      code: 11000,
      keyValue: { slug: "synthetic-clinic" },
    });

    expect(mapped).toMatchObject({
      statusCode: 409,
      code: "DUPLICATE_RESOURCE",
      details: { fields: ["slug"] },
    });
    expect(JSON.stringify(mapped)).not.toContain("synthetic-clinic");
  });
});
