import { describe, expect, it, vi } from "vitest";

import { validateDoctorStagingBatch } from "../src/doctorStaging/doctorStaging.js";
import { main as validateDoctorStagingFile } from "../src/scripts/validateDoctorStaging.js";

const NOW = new Date("2026-12-23T12:00:00.000Z");
const CHECKED_AT = "2026-12-01T10:00:00.000Z";

function source(sourceType = "hospital_website") {
  return {
    sourceType,
    sourceUrl: "https://institution.example.test/doctors/profile",
    checkedAt: CHECKED_AT,
    locator: "Public doctor profile page",
  };
}

function sourced(value: unknown, sourceType = "hospital_website") {
  return { value, evidence: [source(sourceType)] };
}

function candidate(
  candidateKey: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    candidateKey,
    name: sourced("Synthetic Test Doctor"),
    professionalTitle: sourced("Synthetic professional title"),
    qualifications: sourced(["Synthetic test qualification"]),
    specializations: sourced(["Synthetic test specialization"]),
    departmentSlug: sourced("synthetic-test-department"),
    bmdcRegistrationNumber: sourced("TEST-1234", "bmdc_public_resource"),
    workplaces: [
      {
        name: sourced("Synthetic Test Hospital"),
        address: sourced("Synthetic test address"),
        city: sourced("Synthetic test city"),
        divisionSlug: sourced("dhaka"),
        districtSlug: sourced("dhaka"),
        coordinates: sourced([90.4, 23.8]),
        affiliationEvidence: [source("hospital_website")],
      },
    ],
    ...overrides,
  };
}

function batch(records: unknown[]) {
  return {
    schemaVersion: 1,
    batchKey: "batch-test0001",
    records,
  };
}

describe("local doctor candidate staging validation", () => {
  it("keeps valid candidates staged for manual review and never marks them publishable", () => {
    const report = validateDoctorStagingBatch(
      batch([candidate("candidate-test0001")]),
      NOW,
    );

    expect(report).toMatchObject({
      structurallyValid: true,
      databaseWrites: 0,
      publishableRecords: 0,
      records: [
        {
          candidateKey: "candidate-test0001",
          status: "ready_for_manual_review",
          missingFields: [],
          sourceClaimStatus: "source_reported",
          internalReviewStatus: "not_reviewed",
          bmdcEvidenceStatus: "pending_separate_authoritative_review",
        },
      ],
    });
  });

  it("reports missing sourced fields without filling or inferring values", () => {
    const report = validateDoctorStagingBatch(
      batch([
        candidate("candidate-test0002", {
          professionalTitle: undefined,
          qualifications: undefined,
          specializations: undefined,
          departmentSlug: undefined,
          bmdcRegistrationNumber: undefined,
          workplaces: [
            {
              affiliationEvidence: [source("hospital_website")],
            },
          ],
        }),
      ]),
      NOW,
    );

    expect(report.structurallyValid).toBe(true);
    expect(report.records[0]).toMatchObject({
      status: "incomplete",
      internalReviewStatus: "not_reviewed",
      bmdcEvidenceStatus: "not_submitted",
    });
    expect(report.records[0]?.missingFields).toEqual(
      expect.arrayContaining([
        "professionalTitle",
        "qualifications",
        "specializations",
        "departmentSlug",
        "bmdcRegistrationNumber",
        "workplaces[0].name",
        "workplaces[0].address",
        "workplaces[0].city",
        "workplaces[0].divisionSlug",
        "workplaces[0].districtSlug",
        "workplaces[0].coordinates",
      ]),
    );
    expect(report.publishableRecords).toBe(0);
  });

  it("requires per-field provenance, HTTPS URLs, and valid source-check dates", () => {
    const report = validateDoctorStagingBatch(
      batch([
        candidate("candidate-test0003", {
          name: {
            value: "Sensitive Test Name",
            evidence: [
              {
                ...source(),
                sourceUrl: "http://institution.example.test/profile",
              },
            ],
          },
        }),
      ]),
      NOW,
    );

    expect(report.structurallyValid).toBe(false);
    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recordIndex: 0,
          path: expect.stringContaining("sourceUrl"),
        }),
      ]),
    );
    expect(JSON.stringify(report)).not.toContain("Sensitive Test Name");
    expect(JSON.stringify(report)).not.toContain("institution.example.test");
  });

  it("blocks future source-check dates and mismatched Bangladesh division/district pairs", () => {
    const futureCheckedCandidate = candidate("candidate-test0004", {
      name: {
        value: "Synthetic Test Doctor",
        evidence: [
          {
            ...source(),
            checkedAt: "2027-01-01T00:00:00.000Z",
          },
        ],
      },
    });
    const wrongLocationCandidate = candidate("candidate-test0005", {
      workplaces: [
        {
          name: sourced("Synthetic Test Hospital"),
          address: sourced("Synthetic test address"),
          city: sourced("Synthetic test city"),
          divisionSlug: sourced("dhaka"),
          districtSlug: sourced("sylhet"),
          affiliationEvidence: [source("hospital_website")],
        },
      ],
    });

    const report = validateDoctorStagingBatch(
      batch([futureCheckedCandidate, wrongLocationCandidate]),
      NOW,
    );

    expect(report.records[0]?.status).toBe("blocked");
    expect(report.records[1]?.status).toBe("blocked");
    expect(report.errors.map((error) => error.code)).toContain(
      "future_source_check_date",
    );
    expect(report.errors.some((error) => error.path.includes("districtSlug"))).toBe(
      true,
    );
  });

  it("reports normalized duplicate registration claims as blocking conflicts", () => {
    const report = validateDoctorStagingBatch(
      batch([
        candidate("candidate-test0006"),
        candidate("candidate-test0007", {
          bmdcRegistrationNumber: sourced("test / 1234", "bmdc_public_resource"),
        }),
      ]),
      NOW,
    );

    expect(report.structurallyValid).toBe(false);
    expect(report.conflicts).toContainEqual({
      code: "DUPLICATE_REGISTRATION_NUMBER",
      severity: "blocking",
      candidateKeys: ["candidate-test0006", "candidate-test0007"],
    });
    expect(report.records.map((record) => record.status)).toEqual([
      "blocked",
      "blocked",
    ]);
    expect(JSON.stringify(report)).not.toContain("TEST-1234");
  });

  it("flags same-name, same-affiliation rows for manual conflict review without merging", () => {
    const report = validateDoctorStagingBatch(
      batch([
        candidate("candidate-test0008"),
        candidate("candidate-test0009", {
          bmdcRegistrationNumber: sourced("OTHER-5678", "bmdc_public_resource"),
        }),
      ]),
      NOW,
    );

    expect(report.structurallyValid).toBe(true);
    expect(report.conflicts).toContainEqual({
      code: "POSSIBLE_DUPLICATE_NAME_AFFILIATION",
      severity: "review_required",
      candidateKeys: ["candidate-test0008", "candidate-test0009"],
    });
    expect(report.records.map((record) => record.status)).toEqual([
      "ready_for_manual_review",
      "ready_for_manual_review",
    ]);
  });

  it("blocks explicitly conflicting source claims and reports no claim values", () => {
    const report = validateDoctorStagingBatch(
      batch([
        candidate("candidate-test0011", {
          sourceConflicts: [
            {
              field: "qualifications",
              evidence: [source("hospital_website"), source("medical_college_website")],
            },
          ],
        }),
      ]),
      NOW,
    );

    expect(report.structurallyValid).toBe(false);
    expect(report.conflicts).toContainEqual({
      code: "SOURCE_CLAIM_CONFLICT",
      severity: "blocking",
      candidateKeys: ["candidate-test0011"],
      fieldPaths: ["qualifications"],
    });
    expect(report.records[0]?.status).toBe("blocked");
    expect(JSON.stringify(report)).not.toContain("Synthetic Test Doctor");
    expect(JSON.stringify(report)).not.toContain("institution.example.test");
  });

  it("rejects staging paths instead of reading outside the local staging folder", async () => {
    const printError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(validateDoctorStagingFile(["../.env"])).resolves.toBe(2);
    expect(printError).toHaveBeenCalledWith(
      expect.stringContaining("file must be inside server/.doctor-staging/"),
    );
    printError.mockRestore();
  });

  it("rejects attempts to supply a publish or BM&DC confirmation status", () => {
    const report = validateDoctorStagingBatch(
      batch([
        candidate("candidate-test0010", {
          bmdcConfirmationStatus: "officially_confirmed",
          publish: true,
        }),
      ]),
      NOW,
    );

    expect(report.structurallyValid).toBe(false);
    expect(report.records[0]?.status).toBe("blocked");
    expect(report.publishableRecords).toBe(0);
    expect(report.errors.map((error) => error.code)).toContain("unrecognized_keys");
  });
});
