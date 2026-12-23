import { describe, expect, it } from "vitest";

import {
  evaluateDirectoryReadiness,
  directoryApprovalExpiration,
  isProfileProvenanceStale,
  PROFILE_PROVENANCE_STALE_AFTER_DAYS,
} from "../src/operators/profileProvenance.js";

const NOW = new Date("2026-12-23T12:00:00.000Z");

function baseProfile() {
  return {
    departmentId: "department-primary",
    specialtyDepartmentIds: [],
    clinicIds: [],
    qualifications: ["MBBS"],
    profileProvenance: [],
  };
}

describe("doctor profile provenance readiness", () => {
  it("requires reviewed evidence for each current public claim", () => {
    const result = evaluateDirectoryReadiness(baseProfile(), "Synthetic Doctor", NOW);

    expect(result.ready).toBe(false);
    expect(result.missingClaims).toEqual([
      "name:Synthetic Doctor",
      "departmentId:department-primary",
      "qualifications:MBBS",
    ]);
    expect(result.staleClaims).toEqual([]);
    expect(result.conflictingClaims).toEqual([]);
  });

  it("does not treat a URL or pending source reference as reviewed evidence", () => {
    const profile = {
      ...baseProfile(),
      profileProvenance: [
        {
          field: "name" as const,
          claimKey: "Synthetic Doctor",
          checkedAt: NOW,
          reviewStatus: "pending" as const,
        },
      ],
    };

    const result = evaluateDirectoryReadiness(profile, "Synthetic Doctor", NOW);
    expect(result.ready).toBe(false);
    expect(result.missingClaims).toContain("name:Synthetic Doctor");
  });

  it("reports accepted evidence as stale after the documented freshness window", () => {
    const checkedAt = new Date(
      NOW.getTime() - (PROFILE_PROVENANCE_STALE_AFTER_DAYS + 1) * 24 * 60 * 60 * 1000,
    );
    const profile = {
      ...baseProfile(),
      profileProvenance: [
        {
          field: "name" as const,
          claimKey: "Synthetic Doctor",
          checkedAt,
          reviewStatus: "accepted" as const,
        },
      ],
    };

    const result = evaluateDirectoryReadiness(profile, "Synthetic Doctor", NOW);
    expect(result.staleClaims).toEqual(["name:Synthetic Doctor"]);
    expect(result.missingClaims).toContain("departmentId:department-primary");
  });

  it("blocks conflicting evidence even when another reference was accepted", () => {
    const profile = {
      ...baseProfile(),
      profileProvenance: [
        {
          field: "name" as const,
          claimKey: "Synthetic Doctor",
          checkedAt: NOW,
          reviewStatus: "accepted" as const,
        },
        {
          field: "name" as const,
          claimKey: "Synthetic Doctor",
          checkedAt: NOW,
          reviewStatus: "conflict" as const,
        },
      ],
    };

    const result = evaluateDirectoryReadiness(profile, "Synthetic Doctor", NOW);
    expect(result.conflictingClaims).toEqual(["name:Synthetic Doctor"]);
  });

  it("does not require a separate title claim when no title is recorded", () => {
    const profile = baseProfile();
    expect(
      evaluateDirectoryReadiness(profile, "Synthetic Doctor", NOW).missingClaims.some(
        (claim) => claim.startsWith("professionalTitle:"),
      ),
    ).toBe(false);
  });

  it("sets public approval expiry from the oldest current accepted claim source", () => {
    const profile = {
      ...baseProfile(),
      profileProvenance: [
        {
          field: "name" as const,
          claimKey: "Synthetic Doctor",
          checkedAt: new Date(NOW.getTime() - 10 * 24 * 60 * 60 * 1000),
          reviewStatus: "accepted" as const,
        },
        {
          field: "departmentId" as const,
          claimKey: "department-primary",
          checkedAt: new Date(NOW.getTime() - 20 * 24 * 60 * 60 * 1000),
          reviewStatus: "accepted" as const,
        },
        {
          field: "qualifications" as const,
          claimKey: "MBBS",
          checkedAt: new Date(NOW.getTime() - 5 * 24 * 60 * 60 * 1000),
          reviewStatus: "accepted" as const,
        },
      ],
    };
    const expiry = directoryApprovalExpiration(profile, "Synthetic Doctor", NOW);
    expect(expiry?.toISOString()).toBe(
      new Date(
        NOW.getTime() - 20 * 24 * 60 * 60 * 1000 +
          PROFILE_PROVENANCE_STALE_AFTER_DAYS * 24 * 60 * 60 * 1000,
      ).toISOString(),
    );
  });

  it("treats future and invalid source check dates as stale", () => {
    expect(isProfileProvenanceStale(new Date("invalid"), NOW)).toBe(true);
    expect(isProfileProvenanceStale(new Date(NOW.getTime() + 1), NOW)).toBe(true);
  });
});
