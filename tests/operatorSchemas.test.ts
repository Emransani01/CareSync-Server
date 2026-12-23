import { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  accountActionSchema,
  addOperatorProfileProvenanceSchema,
  directoryReviewDecisionSchema,
  profileProvenanceDecisionSchema,
  clinicAssociationParamsSchema,
  operatorListQuerySchema,
  operatorProfileUpdateSchema,
  verificationDecisionSchema,
} from "../src/validation/operator.schemas.js";

const OBJECT_ID = new Types.ObjectId().toHexString();

function issuePaths(result: {
  success: boolean;
  error?: { issues: Array<{ path: PropertyKey[] }> };
}): string[] {
  if (result.success || !result.error) {
    return [];
  }
  return result.error.issues.map((issue) => issue.path.map(String).join("."));
}

describe("operator profile update schema", () => {
  it("accepts the allowlisted personal and professional fields", () => {
    const parsed = operatorProfileUpdateSchema.safeParse({
      name: "  Dr. Ayesha Rahman  ",
      phone: " +880 1700-000000 ",
      avatarUrl: "https://images.example.test/operator.png",
      bio: "  Preventive cardiology  ",
      qualifications: ["MBBS", "FCPS Cardiology"],
      experienceYears: 12,
      departmentId: OBJECT_ID,
      professionalTitle: "  Consultant  ",
      specialtyDepartmentIds: [new Types.ObjectId().toHexString()],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.name).toBe("Dr. Ayesha Rahman");
      expect(parsed.data.phone).toBe("+880 1700-000000");
      expect(parsed.data.avatarUrl).toBe(
        "https://images.example.test/operator.png",
      );
      expect(parsed.data.bio).toBe("Preventive cardiology");
      expect(parsed.data.qualifications).toEqual(["MBBS", "FCPS Cardiology"]);
      expect(parsed.data.experienceYears).toBe(12);
      expect(parsed.data.departmentId).toBe(OBJECT_ID);
      expect(parsed.data.professionalTitle).toBe("Consultant");
      expect(parsed.data.specialtyDepartmentIds).toHaveLength(1);
    }
  });

  it("allows explicit null to clear optional fields", () => {
    const parsed = operatorProfileUpdateSchema.safeParse({
      phone: null,
      avatarUrl: null,
      bio: null,
      experienceYears: null,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.phone).toBeNull();
      expect(parsed.data.avatarUrl).toBeNull();
      expect(parsed.data.bio).toBeNull();
      expect(parsed.data.experienceYears).toBeNull();
    }
  });

  it("rejects admin-controlled and unknown fields", () => {
    for (const forbidden of [
      { role: "admin" },
      { verificationStatus: "verified" },
      { status: "suspended" },
      { licenseNumber: "SYNTHETIC-LIC" },
      { clinicIds: [OBJECT_ID] },
      { userId: OBJECT_ID },
      { verifiedBy: OBJECT_ID },
      { verificationDocumentIds: [OBJECT_ID] },
      { email: "synthetic@example.test" },
    ]) {
      const result = operatorProfileUpdateSchema.safeParse(forbidden);
      expect(result.success).toBe(false);
    }
  });

  it("rejects an empty update", () => {
    const result = operatorProfileUpdateSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it("enforces field bounds and formats", () => {
    expect(
      operatorProfileUpdateSchema.safeParse({ bio: "x".repeat(2001) }).success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({ experienceYears: -1 }).success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({ experienceYears: 1.5 }).success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({ experienceYears: 81 }).success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({
        qualifications: ["MBBS", "MBBS"],
      }).success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({ qualifications: [""] }).success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({ departmentId: "not-an-id" })
        .success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({ phone: "abc" }).success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({
        avatarUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({
        avatarUrl: "https://user:secret@images.example.test/a.png",
      }).success,
    ).toBe(false);
    expect(
      operatorProfileUpdateSchema.safeParse({ name: "   " }).success,
    ).toBe(false);
  });
});

describe("verification decision schema", () => {
  it("accepts a verified decision and defaults verification document references to empty", () => {
    const parsed = verificationDecisionSchema.safeParse({
      decision: "verified",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.verificationDocumentIds).toEqual([]);
    }
    expect(
      verificationDecisionSchema.safeParse({
        decision: "verified",
        verificationDocumentIds: [],
      }).success,
    ).toBe(true);
  });

  it("requires a reason when rejecting", () => {
    const missing = verificationDecisionSchema.safeParse({
      decision: "rejected",
    });
    expect(missing.success).toBe(false);
    expect(issuePaths(missing)).toContain("reason");

    const provided = verificationDecisionSchema.safeParse({
      decision: "rejected",
      reason: "License document is unreadable",
    });
    expect(provided.success).toBe(true);
  });

  it("accepts unique verification document references and rejects duplicates, invalid ids, and unknown fields", () => {
    const supplied = verificationDecisionSchema.safeParse({
      decision: "verified",
      verificationDocumentIds: [OBJECT_ID],
    });
    expect(supplied.success).toBe(true);
    if (supplied.success) {
      expect(supplied.data.verificationDocumentIds).toEqual([OBJECT_ID]);
    }
    expect(
      verificationDecisionSchema.safeParse({
        decision: "verified",
        verificationDocumentIds: [OBJECT_ID, OBJECT_ID],
      }).success,
    ).toBe(false);
    expect(
      verificationDecisionSchema.safeParse({
        decision: "verified",
        verificationStatus: "verified",
      }).success,
    ).toBe(false);
    expect(
      verificationDecisionSchema.safeParse({ decision: "pending" }).success,
    ).toBe(false);
    expect(
      verificationDecisionSchema.safeParse({
        decision: "verified",
        verificationDocumentIds: ["not-an-id"],
      }).success,
    ).toBe(false);
  });
});

describe("account action and query schemas", () => {
  it("accepts an empty action body or an optional reason", () => {
    expect(accountActionSchema.safeParse({}).success).toBe(true);
    expect(
      accountActionSchema.safeParse({ reason: "Policy violation" }).success,
    ).toBe(true);
    expect(
      accountActionSchema.safeParse({ status: "suspended" }).success,
    ).toBe(false);
    expect(
      accountActionSchema.safeParse({ reason: "x".repeat(501) }).success,
    ).toBe(false);
  });

  it("defaults and bounds admin list pagination and filters", () => {
    const defaults = operatorListQuerySchema.safeParse({});
    expect(defaults.success).toBe(true);
    if (defaults.success) {
      expect(defaults.data).toEqual({ page: 1, limit: 10 });
    }

    expect(
      operatorListQuerySchema.safeParse({
        verificationStatus: "verified",
        accountStatus: "suspended",
        page: "2",
        limit: "50",
      }).success,
    ).toBe(true);
    expect(operatorListQuerySchema.safeParse({ limit: "51" }).success).toBe(
      false,
    );
    expect(operatorListQuerySchema.safeParse({ page: "0" }).success).toBe(
      false,
    );
    expect(
      operatorListQuerySchema.safeParse({ verificationStatus: "active" })
        .success,
    ).toBe(false);
    expect(
      operatorListQuerySchema.safeParse({ sort: "name" }).success,
    ).toBe(false);
  });

  it("validates clinic association params", () => {
    expect(
      clinicAssociationParamsSchema.safeParse({
        operatorId: OBJECT_ID,
        clinicId: OBJECT_ID,
      }).success,
    ).toBe(true);
    expect(
      clinicAssociationParamsSchema.safeParse({ operatorId: OBJECT_ID })
        .success,
    ).toBe(false);
  });
});

describe("profile provenance and real directory review schemas", () => {
  const validSource = {
    field: "name",
    claimKey: "Synthetic Doctor",
    sourceType: "hospital_website",
    sourceUrl: "https://hospital.example.test/doctors/synthetic",
    checkedAt: "2026-12-01T10:00:00Z",
    pageLocator: "Doctor profile heading",
  };

  it("accepts HTTPS source references with an explicit date and locator", () => {
    expect(addOperatorProfileProvenanceSchema.safeParse(validSource).success).toBe(true);
  });

  it("rejects insecure, credential-bearing, malformed, or incomplete source references", () => {
    for (const sourceUrl of [
      "http://hospital.example.test/profile",
      "https://user:pass@hospital.example.test/profile",
      "javascript:alert(1)",
    ]) {
      expect(
        addOperatorProfileProvenanceSchema.safeParse({ ...validSource, sourceUrl })
          .success,
      ).toBe(false);
    }
    expect(
      addOperatorProfileProvenanceSchema.safeParse({
        ...validSource,
        checkedAt: "2026-12-01T10:00:00",
      }).success,
    ).toBe(false);
    expect(
      addOperatorProfileProvenanceSchema.safeParse({
        ...validSource,
        publish: true,
      }).success,
    ).toBe(false);
  });

  it("requires reasons for rejected, conflicting, stale, and directory decisions", () => {
    expect(
      profileProvenanceDecisionSchema.safeParse({ decision: "accepted" }).success,
    ).toBe(true);
    for (const decision of ["rejected", "conflict", "stale"] as const) {
      expect(profileProvenanceDecisionSchema.safeParse({ decision }).success).toBe(false);
    }
    expect(directoryReviewDecisionSchema.safeParse({ decision: "approved" }).success).toBe(false);
    expect(
      directoryReviewDecisionSchema.safeParse({
        decision: "approved",
        reason: "Sources inspected",
      }).success,
    ).toBe(true);
  });
});
