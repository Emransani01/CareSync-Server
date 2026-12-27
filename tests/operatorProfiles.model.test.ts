import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  OperatorProfile,
  OPERATOR_PROFILE_MODEL_NAME,
  type OperatorProfileFields,
} from "../src/models/OperatorProfile.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { mapMongooseError } from "../src/utils/mongooseErrorMapper.js";

const SYNTHETIC_USER_ID = new Types.ObjectId();
const SYNTHETIC_DEPARTMENT_ID = new Types.ObjectId();
const SYNTHETIC_CLINIC_ID = new Types.ObjectId();
const SYNTHETIC_VERIFIER_ID = new Types.ObjectId();
const SYNTHETIC_DOCUMENT_ID = new Types.ObjectId();

type RawOperatorProfileInput = Partial<
  Record<keyof OperatorProfileFields, unknown>
>;

function validOperatorProfileInput(
  overrides: Partial<OperatorProfileFields> = {},
): Partial<OperatorProfileFields> {
  return {
    userId: SYNTHETIC_USER_ID,
    licenseNumber: "SYNTHETIC-LIC-0001",
    departmentId: SYNTHETIC_DEPARTMENT_ID,
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawOperatorProfileInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new OperatorProfile(
    input as Partial<OperatorProfileFields>,
  )
    .validate()
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("OperatorProfile model registration and conventions", () => {
  it("registers the singular OperatorProfile model with the explicit operator_profiles collection", () => {
    expect(OperatorProfile.modelName).toBe("OperatorProfile");
    expect(OPERATOR_PROFILE_MODEL_NAME).toBe("OperatorProfile");
    expect(OperatorProfile.collection.collectionName).toBe(
      "operator_profiles",
    );
    expect(COLLECTION_NAMES.operatorProfiles).toBe("operator_profiles");
    expect(mongoose.models.OperatorProfile).toBe(OperatorProfile);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(OperatorProfile.schema.options.timestamps).toBe(true);
    expect(OperatorProfile.schema.options.versionKey).toBe(false);
    expect(OperatorProfile.schema.options.strict).toBe(true);
    expect(OperatorProfile.schema.options.autoIndex).toBe(false);
    expect(OperatorProfile.schema.path("createdAt")?.instance).toBe("Date");
    expect(OperatorProfile.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only approved application paths and generated paths", () => {
    const allowedSchemaPaths = [
      "userId",
      "licenseNumber",
      "bio",
      "professionalTitle",
      "qualifications",
      "experienceYears",
      "departmentId",
      "specialtyDepartmentIds",
      "directoryRecordType",
      "directoryReviewStatus",
      "directoryReviewedAt",
      "directoryReviewedBy",
      "directoryApprovalExpiresAt",
      "directoryReviewReason",
      "directoryReviewHistory",
      "profileProvenance",
      "clinicIds",
      "verificationStatus",
      "verificationSubmittedAt",
      "verificationRejectionReason",
      "verifiedAt",
      "verifiedBy",
      "verificationDocumentIds",
      "verificationEvidenceHistory",
      "bmdcRegistrationNumber",
      "bmdcRegistrationNumberOriginal",
      "bmdcConfirmationStatus",
      "bmdcEvidenceSource",
      "bmdcEvidenceType",
      "bmdcEvidenceDocumentIds",
      "bmdcConfirmedAt",
      "bmdcConfirmedBy",
      "bmdcRejectionReason",
      "bmdcReviewHistory",
      "_id",
      "createdAt",
      "updatedAt",
      "bookingEligibilityVersion",
    ].sort();

    expect(Object.keys(OperatorProfile.schema.paths).sort()).toEqual(
      allowedSchemaPaths,
    );
  });

  it("defines unique and compound indexes with stable names", () => {
    const indexes = OperatorProfile.schema.indexes();
    const userIdIndexes = indexes.filter(([fields]) => "userId" in fields);
    const licenseIndexes = indexes.filter(
      ([fields]) => "licenseNumber" in fields,
    );
    const departmentStatusIndexes = indexes.filter(
      ([fields]) =>
        "departmentId" in fields && "verificationStatus" in fields,
    );
    const clinicStatusIndexes = indexes.filter(
      ([fields]) =>
        "clinicIds" in fields && "verificationStatus" in fields,
    );

    expect(userIdIndexes).toHaveLength(1);
    expect(userIdIndexes[0]?.[0]).toEqual({ userId: 1 });
    expect(userIdIndexes[0]?.[1]).toMatchObject({
      unique: true,
      name: "uniq_operator_profiles_user_id",
    });

    expect(licenseIndexes).toHaveLength(1);
    expect(licenseIndexes[0]?.[0]).toEqual({ licenseNumber: 1 });
    expect(licenseIndexes[0]?.[1]).toMatchObject({
      unique: true,
      name: "uniq_operator_profiles_license_number",
    });

    expect(departmentStatusIndexes).toHaveLength(1);
    expect(departmentStatusIndexes[0]?.[0]).toEqual({
      departmentId: 1,
      verificationStatus: 1,
    });
    expect(departmentStatusIndexes[0]?.[1]).toMatchObject({
      name: "idx_operator_profiles_department_status",
    });

    expect(clinicStatusIndexes).toHaveLength(1);
    expect(clinicStatusIndexes[0]?.[0]).toEqual({
      clinicIds: 1,
      verificationStatus: 1,
    });
    expect(clinicStatusIndexes[0]?.[1]).toMatchObject({
      name: "idx_operator_profiles_clinics_status",
    });
  });

  it("does not define a TTL index or any consultation fee field", () => {
    const indexes = OperatorProfile.schema.indexes();
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);

    for (const feeField of [
      "fee",
      "feePoisha",
      "consultationFee",
      "consultationFeePoisha",
    ]) {
      expect(OperatorProfile.schema.path(feeField)).toBeUndefined();
    }
  });
});

describe("OperatorProfile fields, references, and validation", () => {
  it("accepts a valid operator profile with defaults", async () => {
    const profile = new OperatorProfile(validOperatorProfileInput());

    await expect(profile.validate()).resolves.toBeUndefined();
    expect(profile.userId).toEqual(SYNTHETIC_USER_ID);
    expect(profile.licenseNumber).toBe("SYNTHETIC-LIC-0001");
    expect(profile.departmentId).toEqual(SYNTHETIC_DEPARTMENT_ID);
    expect(profile.qualifications).toEqual([]);
    expect(profile.specialtyDepartmentIds).toEqual([]);
    expect(profile.directoryRecordType).toBe("demo");
    expect(profile.directoryReviewStatus).toBe("not_required");
    expect(profile.profileProvenance).toEqual([]);
    expect(profile.clinicIds).toEqual([]);
    expect(profile.verificationStatus).toBe("pending");
    expect(profile.verificationDocumentIds).toEqual([]);
  });

  it("requires userId, licenseNumber, and departmentId", async () => {
    const error = await validationErrorFor({});

    expect(error.errors.userId?.kind).toBe("required");
    expect(error.errors.licenseNumber?.kind).toBe("required");
    expect(error.errors.departmentId?.kind).toBe("required");
  });

  it("references User through userId and Department through departmentId", () => {
    const userIdPath = OperatorProfile.schema.path("userId");
    const departmentIdPath = OperatorProfile.schema.path("departmentId");

    expect(userIdPath?.instance).toBe("ObjectId");
    expect(userIdPath?.options.ref).toBe("User");
    expect(userIdPath?.options.required).toBe(true);

    expect(departmentIdPath?.instance).toBe("ObjectId");
    expect(departmentIdPath?.options.ref).toBe("Department");
    expect(departmentIdPath?.options.required).toBe(true);
  });

  it("rejects invalid ObjectIds for userId and departmentId", async () => {
    const error = await validationErrorFor({
      userId: "not-an-object-id",
      licenseNumber: "SYNTHETIC-LIC-0001",
      departmentId: "not-an-object-id",
    });

    expect(error.errors.userId?.kind).toBe("ObjectId");
    expect(error.errors.departmentId?.kind).toBe("ObjectId");
  });

  it("trims licenseNumber and professional detail fields", async () => {
    const profile = new OperatorProfile(
      validOperatorProfileInput({
        licenseNumber: "  SYNTHETIC-LIC-0002  ",
        bio: "  Synthetic bio  ",
        qualifications: ["  MBBS  ", "FCPS"],
      }),
    );

    await expect(profile.validate()).resolves.toBeUndefined();
    expect(profile.licenseNumber).toBe("SYNTHETIC-LIC-0002");
    expect(profile.bio).toBe("Synthetic bio");
    expect(profile.qualifications).toEqual(["MBBS", "FCPS"]);
  });

  it("validates qualifications and experienceYears", async () => {
    const duplicate = await validationErrorFor(
      validOperatorProfileInput({
        qualifications: ["MBBS", "MBBS"],
      }),
    );
    expect(duplicate.errors.qualifications?.kind).toBe("user defined");

    const blank = await validationErrorFor(
      validOperatorProfileInput({ qualifications: ["  "] }),
    );
    expect(blank.errors.qualifications?.kind).toBe("user defined");

    const nonInteger = await validationErrorFor(
      validOperatorProfileInput({ experienceYears: 5.5 }),
    );
    expect(nonInteger.errors.experienceYears?.kind).toBe("user defined");

    const outOfRange = await validationErrorFor(
      validOperatorProfileInput({ experienceYears: 81 }),
    );
    expect(outOfRange.errors.experienceYears?.kind).toBe("max");
  });

  it("supports multiple clinic references and rejects invalid ObjectIds", async () => {
    const profile = new OperatorProfile(
      validOperatorProfileInput({ clinicIds: [SYNTHETIC_CLINIC_ID] }),
    );

    await expect(profile.validate()).resolves.toBeUndefined();
    expect(profile.clinicIds).toEqual([SYNTHETIC_CLINIC_ID]);

    const error = await validationErrorFor(
      validOperatorProfileInput({ clinicIds: ["not-an-object-id"] }),
    );
    expect(
      Object.keys(error.errors).some((path) => path.startsWith("clinicIds")),
    ).toBe(true);
  });

  it("supports titles and additional unique specialties without repeating the primary department", async () => {
    const title = new OperatorProfile(
      validOperatorProfileInput({
        professionalTitle: "  Consultant Cardiologist  ",
        specialtyDepartmentIds: [new Types.ObjectId()],
      }),
    );
    await expect(title.validate()).resolves.toBeUndefined();
    expect(title.professionalTitle).toBe("Consultant Cardiologist");
    expect(title.specialtyDepartmentIds).toHaveLength(1);

    const duplicatePrimary = await validationErrorFor(
      validOperatorProfileInput({
        specialtyDepartmentIds: [SYNTHETIC_DEPARTMENT_ID],
      }),
    );
    expect(duplicatePrimary.errors.specialtyDepartmentIds?.kind).toBe(
      "user defined",
    );
  });

  it("validates persistent provenance URLs and requires reviewers for reviewed claims", async () => {
    const validSource = {
      field: "name",
      claimKey: "Synthetic Doctor",
      sourceType: "hospital_website",
      sourceUrl: "https://hospital.example.test/doctors/synthetic",
      checkedAt: new Date("2026-12-01T10:00:00.000Z"),
      pageLocator: "Doctor profile heading",
      reviewStatus: "accepted",
      reviewedAt: new Date("2026-12-02T10:00:00.000Z"),
      reviewedBy: SYNTHETIC_VERIFIER_ID,
      reviewHistory: [
        {
          decision: "accepted",
          decidedAt: new Date("2026-12-02T10:00:00.000Z"),
          decidedBy: SYNTHETIC_VERIFIER_ID,
        },
      ],
    };
    const profile = new OperatorProfile(
      validOperatorProfileInput({ profileProvenance: [validSource] }),
    );
    await expect(profile.validate()).resolves.toBeUndefined();

    const insecure = await validationErrorFor(
      validOperatorProfileInput({
        profileProvenance: [{ ...validSource, sourceUrl: "http://hospital.example.test" }],
      }),
    );
    expect(
      Object.keys(insecure.errors).some((path) => path.startsWith("profileProvenance")),
    ).toBe(true);

    const missingReviewer = await validationErrorFor(
      validOperatorProfileInput({
        profileProvenance: [
          {
            ...validSource,
            reviewStatus: "accepted",
            reviewedBy: undefined,
            reviewedAt: undefined,
            reviewHistory: [],
          },
        ],
      }),
    );
    expect(
      Object.keys(missingReviewer.errors).some((path) => path.startsWith("profileProvenance")),
    ).toBe(true);
  });

  it("requires a separate review lifecycle for real records", async () => {
    const legacyDemo = new OperatorProfile(validOperatorProfileInput());
    await expect(legacyDemo.validate()).resolves.toBeUndefined();

    const unreviewedReal = await validationErrorFor(
      validOperatorProfileInput({
        directoryRecordType: "real",
        directoryReviewStatus: "not_required",
      }),
    );
    expect(unreviewedReal.errors.directoryReviewStatus?.kind).toBe("user defined");

    const approvedWithoutReviewer = await validationErrorFor(
      validOperatorProfileInput({
        directoryRecordType: "real",
        directoryReviewStatus: "approved",
        directoryReviewedAt: new Date(),
      }),
    );
    expect(approvedWithoutReviewer.errors.directoryReviewedBy?.kind).toBe("user defined");
  });

  it("accepts verified status only with verifiedAt and verifiedBy", async () => {
    const verifiedAt = new Date("2026-04-05T06:07:08.000Z");
    const profile = new OperatorProfile(
      validOperatorProfileInput({
        verificationStatus: "verified",
        verificationSubmittedAt: new Date("2026-04-01T00:00:00.000Z"),
        verifiedAt,
        verifiedBy: SYNTHETIC_VERIFIER_ID,
      }),
    );

    await expect(profile.validate()).resolves.toBeUndefined();
    expect(profile.verificationStatus).toBe("verified");
    expect(profile.verifiedAt?.toISOString()).toBe(verifiedAt.toISOString());
    expect(profile.verifiedBy).toEqual(SYNTHETIC_VERIFIER_ID);
  });

  it("rejects verified status without verifiedAt or verifiedBy", async () => {
    const error = await validationErrorFor(
      validOperatorProfileInput({ verificationStatus: "verified" }),
    );

    expect(error.errors.verifiedAt?.kind).toBe("user defined");
    expect(error.errors.verifiedBy?.kind).toBe("user defined");
  });

  it("rejects unsupported verification statuses", async () => {
    const error = await validationErrorFor(
      validOperatorProfileInput({ verificationStatus: "approved" }),
    );

    expect(error.errors.verificationStatus?.kind).toBe("enum");
  });
});

describe("OperatorProfile security and duplicate safety", () => {
  it("marks private verification evidence, provenance, and directory review history as sensitive", () => {
    for (const field of [
      "verificationDocumentIds",
      "bmdcEvidenceDocumentIds",
      "profileProvenance",
      "directoryReviewHistory",
      "directoryReviewedBy",
      "directoryReviewReason",
    ]) {
      expect(OperatorProfile.schema.path(field)?.options.select).toBe(false);
    }
  });

  it("removes verificationDocumentIds from JSON and plain-object serialization", () => {
    const profile = new OperatorProfile(
      validOperatorProfileInput({
        verificationDocumentIds: [SYNTHETIC_DOCUMENT_ID],
        profileProvenance: [
          {
            field: "name",
            claimKey: "Synthetic Doctor",
            sourceType: "hospital_website",
            sourceUrl: "https://private.example.test/profile",
            checkedAt: new Date("2026-12-01T10:00:00.000Z"),
            pageLocator: "Private locator",
            reviewStatus: "pending",
            reviewHistory: [],
          },
        ],
        directoryReviewHistory: [
          {
            decision: "rejected",
            decidedAt: new Date("2026-12-02T10:00:00.000Z"),
            decidedBy: SYNTHETIC_VERIFIER_ID,
            reason: "Internal reason",
          },
        ],
        directoryReviewReason: "Current internal note",
        directoryReviewedBy: SYNTHETIC_VERIFIER_ID,
      }),
    );

    const json = profile.toJSON() as unknown as Record<string, unknown>;
    const plain = profile.toObject() as unknown as Record<string, unknown>;

    expect(json).not.toHaveProperty("verificationDocumentIds");
    expect(plain).not.toHaveProperty("verificationDocumentIds");
    expect(json).not.toHaveProperty("profileProvenance");
    expect(json).not.toHaveProperty("directoryReviewHistory");
    expect(json).not.toHaveProperty("directoryReviewReason");
    expect(json).not.toHaveProperty("directoryReviewedBy");
    expect(JSON.stringify(json)).not.toContain("private.example.test");
    expect(JSON.stringify(json)).not.toContain("Internal reason");
    expect(json).toMatchObject({
      licenseNumber: "SYNTHETIC-LIC-0001",
      verificationStatus: "pending",
    });
    expect(json).not.toHaveProperty("passwordHash");
    expect(json).not.toHaveProperty("refreshToken");
  });

  it("maps duplicate userId and licenseNumber errors without exposing values", () => {
    const userIdError = mapMongooseError({
      code: 11000,
      keyValue: { userId: SYNTHETIC_USER_ID.toString() },
    });
    expect(userIdError).toMatchObject({
      statusCode: 409,
      code: "DUPLICATE_RESOURCE",
      details: { fields: ["userId"] },
    });
    expect(JSON.stringify(userIdError)).not.toContain(
      SYNTHETIC_USER_ID.toString(),
    );

    const licenseError = mapMongooseError({
      code: 11000,
      keyValue: { licenseNumber: "SYNTHETIC-LIC-0001" },
    });
    expect(licenseError).toMatchObject({
      statusCode: 409,
      code: "DUPLICATE_RESOURCE",
      details: { fields: ["licenseNumber"] },
    });
    expect(JSON.stringify(licenseError)).not.toContain("SYNTHETIC-LIC-0001");
  });
});
