import {
  PROFILE_PROVENANCE_STALE_AFTER_DAYS,
  type ProfileProvenanceField,
  type ProfileProvenanceReviewStatus,
} from "../models/shared/enums.js";

export { PROFILE_PROVENANCE_STALE_AFTER_DAYS };
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

export interface RequiredProfileClaim {
  field: ProfileProvenanceField;
  claimKey: string;
}

interface DirectoryClaimsInput {
  professionalTitle?: string;
  bio?: string;
  qualifications: string[];
  experienceYears?: number;
  departmentId: string | { toString(): string };
  specialtyDepartmentIds: Array<string | { toString(): string }>;
  clinicIds: Array<string | { toString(): string }>;
}

interface ProvenanceEntryInput {
  field: ProfileProvenanceField;
  claimKey: string;
  checkedAt: Date;
  reviewStatus: ProfileProvenanceReviewStatus;
}

export interface DirectoryReadiness {
  missingClaims: string[];
  staleClaims: string[];
  conflictingClaims: string[];
  ready: boolean;
}

export function isProfileProvenanceStale(
  checkedAt: Date,
  now: Date,
): boolean {
  const checkedAtMs = checkedAt.getTime();
  return (
    !Number.isFinite(checkedAtMs) ||
    checkedAtMs > now.getTime() ||
    now.getTime() - checkedAtMs >=
      PROFILE_PROVENANCE_STALE_AFTER_DAYS * MILLISECONDS_PER_DAY
  );
}

export function requiredProfileClaims(
  profile: DirectoryClaimsInput,
  accountName: string,
): RequiredProfileClaim[] {
  const claims: RequiredProfileClaim[] = [
    { field: "name", claimKey: accountName.trim() },
    { field: "departmentId", claimKey: String(profile.departmentId) },
  ];
  if (profile.professionalTitle?.trim()) {
    claims.push({
      field: "professionalTitle",
      claimKey: profile.professionalTitle.trim(),
    });
  }
  if (profile.bio?.trim()) {
    claims.push({ field: "bio", claimKey: profile.bio.trim() });
  }
  for (const qualification of profile.qualifications) {
    claims.push({ field: "qualifications", claimKey: qualification });
  }
  if (profile.experienceYears !== undefined) {
    claims.push({
      field: "experienceYears",
      claimKey: String(profile.experienceYears),
    });
  }
  for (const departmentId of profile.specialtyDepartmentIds ?? []) {
    claims.push({
      field: "specialtyDepartmentIds",
      claimKey: String(departmentId),
    });
  }
  for (const clinicId of profile.clinicIds) {
    claims.push({ field: "clinicAffiliations", claimKey: String(clinicId) });
  }
  return claims;
}

export function evaluateDirectoryReadiness(
  profile: DirectoryClaimsInput & {
    profileProvenance: ProvenanceEntryInput[];
  },
  accountName: string,
  now: Date,
): DirectoryReadiness {
  const missingClaims: string[] = [];
  const staleClaims: string[] = [];
  const conflictingClaims: string[] = [];

  for (const claim of requiredProfileClaims(profile, accountName)) {
    const matching = (profile.profileProvenance ?? []).filter(
      (source) =>
        source.field === claim.field && source.claimKey === claim.claimKey,
    );
    const label = `${claim.field}:${claim.claimKey}`;
    if (matching.some((source) => source.reviewStatus === "conflict")) {
      conflictingClaims.push(label);
      continue;
    }

    const freshAccepted = matching.some(
      (source) =>
        source.reviewStatus === "accepted" &&
        !isProfileProvenanceStale(source.checkedAt, now),
    );
    if (freshAccepted) {
      continue;
    }

    const acceptedSources = matching.filter(
      (source) => source.reviewStatus === "accepted",
    );
    if (
      matching.some((source) => source.reviewStatus === "stale") ||
      (acceptedSources.length > 0 &&
        acceptedSources.every((source) => isProfileProvenanceStale(source.checkedAt, now)))
    ) {
      staleClaims.push(label);
    } else {
      missingClaims.push(label);
    }
  }

  return {
    missingClaims,
    staleClaims,
    conflictingClaims,
    ready:
      missingClaims.length === 0 &&
      staleClaims.length === 0 &&
      conflictingClaims.length === 0,
  };
}

export function directoryApprovalExpiration(
  profile: DirectoryClaimsInput & { profileProvenance: ProvenanceEntryInput[] },
  accountName: string,
  now: Date,
): Date | null {
  const readiness = evaluateDirectoryReadiness(profile, accountName, now);
  if (!readiness.ready) {
    return null;
  }
  let earliestExpiry = Number.POSITIVE_INFINITY;
  for (const claim of requiredProfileClaims(profile, accountName)) {
    const latestAcceptedCheck = profile.profileProvenance
      .filter(
        (source) =>
          source.field === claim.field &&
          source.claimKey === claim.claimKey &&
          source.reviewStatus === "accepted" &&
          !isProfileProvenanceStale(source.checkedAt, now),
      )
      .reduce(
        (latest, source) => Math.max(latest, source.checkedAt.getTime()),
        Number.NEGATIVE_INFINITY,
      );
    if (!Number.isFinite(latestAcceptedCheck)) {
      return null;
    }
    earliestExpiry = Math.min(
      earliestExpiry,
      latestAcceptedCheck +
        PROFILE_PROVENANCE_STALE_AFTER_DAYS * MILLISECONDS_PER_DAY,
    );
  }
  return Number.isFinite(earliestExpiry) ? new Date(earliestExpiry) : null;
}
