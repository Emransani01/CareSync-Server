import type {
  AccountStatus,
  BmdcConfirmationStatus,
  BmdcEvidenceSource,
  BmdcEvidenceType,
  VerificationStatus,
} from "../models/shared/enums.js";
import { isProfileProvenanceStale } from "./profileProvenance.js";
import type {
  AuditLogRecord,
  OperatorAccountRecord,
  OperatorClinicRecord,
  OperatorDepartmentRecord,
  OperatorListRecord,
  OperatorProfileProvenanceRecord,
  OperatorProfileRecord,
} from "./operatorRepository.js";

export interface OperatorPaginationDto {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface OperatorDepartmentSummaryDto {
  id: string;
  name: string;
  slug: string;
  icon?: string;
}

export interface OperatorOwnClinicDto {
  id: string;
  name: string;
  slug: string;
  city: string;
  upazila?: string;
  division?: string;
  district?: string;
  address: string;
  /** Whether the clinic is verified and therefore publicly discoverable. */
  publiclyVisible: boolean;
}

/**
 * BM&DC registration and review overview exposed only to the operator and
 * admins. Private document ids are not exposed; documents are retrieved
 * through the existing private, audited endpoints.
 */
export interface BmdcRegistrationDto {
  normalizedNumber?: string;
  submittedOriginalNumber?: string;
  confirmationStatus: BmdcConfirmationStatus;
  evidenceSource?: BmdcEvidenceSource;
  evidenceType?: BmdcEvidenceType;
  reviewedDocumentCount?: number;
  confirmedAt?: Date;
  confirmedBy?: string;
  rejectionReason?: string;
  reviewHistory: Array<{
    decision: "internally_reviewed" | "officially_confirmed" | "rejected";
    evidenceSource: BmdcEvidenceSource;
    evidenceType: BmdcEvidenceType;
    documentCount: number;
    decidedAt: Date;
    decidedBy?: string;
    reason?: string;
  }>;
}

export interface ProfileProvenanceDto extends OperatorProfileProvenanceRecord {
  isStale: boolean;
}

export interface OperatorOwnProfileDto {
  userId: string;
  name: string;
  email: string;
  phone?: string;
  avatarUrl?: string;
  bio?: string;
  professionalTitle?: string;
  qualifications: string[];
  experienceYears?: number;
  department: OperatorDepartmentSummaryDto | null;
  specialties: OperatorDepartmentSummaryDto[];
  directoryRecordType: "demo" | "real";
  directoryReviewStatus: "not_required" | "pending" | "approved" | "rejected";
  directoryReviewedAt?: Date;
  directoryReviewedBy?: string;
  directoryApprovalExpiresAt?: Date;
  directoryReviewReason?: string;
  directoryReviewHistory: Array<{
    decision: "approved" | "rejected";
    decidedAt: Date;
    decidedBy: string;
    reason: string;
  }>;
  directoryReadiness?: {
    ready: boolean;
    missingClaims: string[];
    staleClaims: string[];
    conflictingClaims: string[];
    potentialDuplicates?: Array<{ userId: string; name: string }>;
  };
  profileProvenance: ProfileProvenanceDto[];
  clinics: OperatorOwnClinicDto[];
  verificationStatus: VerificationStatus;
  verificationSubmittedAt?: Date;
  verificationRejectionReason?: string;
  bmdcRegistration?: BmdcRegistrationDto;
  accountStatus: AccountStatus;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Public operator projection. Contains only data already exposed by the
 * Phase 4 discovery DTOs plus the minimal BM&DC evidence-confirmation flag:
 * no license or registration number, verification metadata, documents,
 * storage identifiers, email, or account status.
 */
export interface OperatorPublicProfileDto {
  id: string;
  name: string;
  avatarUrl?: string;
  bio?: string;
  professionalTitle?: string;
  qualifications: string[];
  experienceYears?: number;
  directoryRecordType: "demo" | "real";
  department: OperatorDepartmentSummaryDto | null;
  specialties: OperatorDepartmentSummaryDto[];
  clinics: Array<{
    id: string;
    name: string;
    slug: string;
    city: string;
    address: string;
  }>;
  /** True only when authoritative BM&DC evidence was reviewed and approved. */
  bmdcEvidenceConfirmed?: boolean;
}

export interface OperatorAdminProfileDto extends OperatorOwnProfileDto {
  licenseNumber: string;
  verifiedAt?: Date;
  verifiedBy?: string;
}

/**
 * Admin operator-list row. `clinicCount` counts associated clinics that still
 * exist (dangling ids are excluded, consistent with the admin detail view).
 * `createdAt` and `updatedAt` are OperatorProfile timestamps, not User account
 * timestamps.
 */
export interface OperatorAdminListItemDto {
  userId: string;
  name: string;
  email: string;
  verificationStatus: VerificationStatus;
  bmdcConfirmationStatus: BmdcConfirmationStatus;
  directoryRecordType: "demo" | "real";
  directoryReviewStatus: "not_required" | "pending" | "approved" | "rejected";
  accountStatus: AccountStatus;
  clinicCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface OperatorAdminListResult {
  items: OperatorAdminListItemDto[];
  pagination: OperatorPaginationDto;
}

export interface AuditHistoryItemDto {
  id: string;
  action: string;
  actorId?: string;
  actorRole?: string;
  summary: string;
  createdAt: Date;
}

export interface OperatorProfileView {
  account: OperatorAccountRecord;
  profile: OperatorProfileRecord;
  department: OperatorDepartmentRecord | null;
  specialties: OperatorDepartmentRecord[];
  /** Existing clinics in stored association order; dangling ids are absent. */
  clinics: OperatorClinicRecord[];
}

export function buildOperatorPagination(
  page: number,
  limit: number,
  totalItems: number,
): OperatorPaginationDto {
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

export function toOperatorDepartmentSummaryDto(
  department: OperatorDepartmentRecord | null,
): OperatorDepartmentSummaryDto | null {
  if (!department) {
    return null;
  }
  return {
    id: department.id,
    name: department.name,
    slug: department.slug,
    ...(department.icon !== undefined ? { icon: department.icon } : {}),
  };
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/**
 * Public clinic summaries are restricted to verified clinics and sorted by
 * name then id, matching Phase 4 discovery determinism.
 */
export function toPublicClinicSummaries(
  clinics: readonly OperatorClinicRecord[],
): OperatorPublicProfileDto["clinics"] {
  const seen = new Set<string>();
  return clinics
    .filter((clinic) => clinic.verificationStatus === "verified")
    .filter((clinic) => {
      if (seen.has(clinic.id)) {
        return false;
      }
      seen.add(clinic.id);
      return true;
    })
    .map((clinic) => ({
      id: clinic.id,
      name: clinic.name,
      slug: clinic.slug,
      city: clinic.city,
      ...(clinic.upazila !== undefined ? { upazila: clinic.upazila } : {}),
      ...(clinic.division !== undefined ? { division: clinic.division } : {}),
      ...(clinic.district !== undefined ? { district: clinic.district } : {}),
      address: clinic.address,
    }))
    .sort(
      (left, right) =>
        compareText(left.name, right.name) || compareText(left.id, right.id),
    );
}

export function toBmdcRegistrationDto(
  profile: OperatorProfileRecord,
): BmdcRegistrationDto {
  return {
    ...(profile.bmdcRegistrationNumber !== undefined
      ? { normalizedNumber: profile.bmdcRegistrationNumber }
      : {}),
    ...(profile.bmdcRegistrationNumberOriginal !== undefined
      ? { submittedOriginalNumber: profile.bmdcRegistrationNumberOriginal }
      : {}),
    confirmationStatus: profile.bmdcConfirmationStatus ?? "not_submitted",
    ...(profile.bmdcEvidenceSource !== undefined
      ? { evidenceSource: profile.bmdcEvidenceSource }
      : {}),
    ...(profile.bmdcEvidenceType !== undefined
      ? { evidenceType: profile.bmdcEvidenceType }
      : {}),
    ...(profile.bmdcEvidenceDocumentIds !== undefined
      ? { reviewedDocumentCount: profile.bmdcEvidenceDocumentIds.length }
      : {}),
    ...(profile.bmdcConfirmedAt !== undefined
      ? { confirmedAt: profile.bmdcConfirmedAt }
      : {}),
    ...(profile.bmdcConfirmedBy !== undefined
      ? { confirmedBy: profile.bmdcConfirmedBy }
      : {}),
    ...(profile.bmdcRejectionReason !== undefined
      ? { rejectionReason: profile.bmdcRejectionReason }
      : {}),
    reviewHistory: (profile.bmdcReviewHistory ?? []).map((entry) => ({
      decision: entry.decision,
      evidenceSource: entry.evidenceSource,
      evidenceType: entry.evidenceType,
      documentCount: entry.documentIds.length,
      decidedAt: entry.decidedAt,
      ...(entry.decidedBy !== undefined ? { decidedBy: entry.decidedBy } : {}),
      ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
    })),
  };
}

export function toOperatorOwnProfileDto(
  view: OperatorProfileView,
  directoryReadiness?: OperatorOwnProfileDto["directoryReadiness"],
  now: Date = new Date(),
): OperatorOwnProfileDto {
  const { account, profile, department, specialties, clinics } = view;
  return {
    userId: account.id,
    name: account.name,
    email: account.email,
    ...(account.phone !== undefined ? { phone: account.phone } : {}),
    ...(account.avatarUrl !== undefined
      ? { avatarUrl: account.avatarUrl }
      : {}),
    ...(profile.bio !== undefined ? { bio: profile.bio } : {}),
    ...(profile.professionalTitle !== undefined
      ? { professionalTitle: profile.professionalTitle }
      : {}),
    qualifications: [...profile.qualifications],
    ...(profile.experienceYears !== undefined
      ? { experienceYears: profile.experienceYears }
      : {}),
    department: toOperatorDepartmentSummaryDto(department),
    specialties: specialties
      .map(toOperatorDepartmentSummaryDto)
      .filter((item): item is OperatorDepartmentSummaryDto => Boolean(item)),
    directoryRecordType: profile.directoryRecordType ?? "demo",
    directoryReviewStatus: profile.directoryReviewStatus ?? "not_required",
    ...(profile.directoryReviewedAt !== undefined
      ? { directoryReviewedAt: profile.directoryReviewedAt }
      : {}),
    ...(profile.directoryReviewedBy !== undefined
      ? { directoryReviewedBy: profile.directoryReviewedBy }
      : {}),
    ...(profile.directoryApprovalExpiresAt !== undefined
      ? { directoryApprovalExpiresAt: profile.directoryApprovalExpiresAt }
      : {}),
    ...(profile.directoryReviewReason !== undefined
      ? { directoryReviewReason: profile.directoryReviewReason }
      : {}),
    directoryReviewHistory: (profile.directoryReviewHistory ?? []).map(
      (entry) => ({ ...entry }),
    ),
    ...(directoryReadiness ? { directoryReadiness } : {}),
    profileProvenance: (profile.profileProvenance ?? []).map((source) => ({
      ...source,
      reviewHistory: source.reviewHistory.map((entry) => ({ ...entry })),
      isStale: isProfileProvenanceStale(source.checkedAt, now),
    })),
    clinics: clinics.map((clinic) => ({
      id: clinic.id,
      name: clinic.name,
      slug: clinic.slug,
      city: clinic.city,
      address: clinic.address,
      publiclyVisible: clinic.verificationStatus === "verified",
    })),
    verificationStatus: profile.verificationStatus,
    ...(profile.verificationSubmittedAt !== undefined
      ? { verificationSubmittedAt: profile.verificationSubmittedAt }
      : {}),
    ...(profile.verificationRejectionReason !== undefined
      ? { verificationRejectionReason: profile.verificationRejectionReason }
      : {}),
    bmdcRegistration: toBmdcRegistrationDto(profile),
    accountStatus: account.status,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

export function toOperatorAdminProfileDto(
  view: OperatorProfileView,
  directoryReadiness?: OperatorOwnProfileDto["directoryReadiness"],
  now: Date = new Date(),
): OperatorAdminProfileDto {
  const { profile } = view;
  return {
    ...toOperatorOwnProfileDto(view, directoryReadiness, now),
    licenseNumber: profile.licenseNumber,
    ...(profile.verifiedAt !== undefined
      ? { verifiedAt: profile.verifiedAt }
      : {}),
    ...(profile.verifiedBy !== undefined
      ? { verifiedBy: profile.verifiedBy }
      : {}),
  };
}

export function toOperatorPublicProfileDto(
  view: OperatorProfileView,
): OperatorPublicProfileDto {
  const { account, profile, department, specialties, clinics } = view;
  return {
    id: account.id,
    name: account.name,
    ...(account.avatarUrl !== undefined
      ? { avatarUrl: account.avatarUrl }
      : {}),
    ...(profile.bio !== undefined ? { bio: profile.bio } : {}),
    ...(profile.professionalTitle !== undefined
      ? { professionalTitle: profile.professionalTitle }
      : {}),
    qualifications: [...profile.qualifications],
    ...(profile.experienceYears !== undefined
      ? { experienceYears: profile.experienceYears }
      : {}),
    directoryRecordType: profile.directoryRecordType ?? "demo",
    department: toOperatorDepartmentSummaryDto(department),
    specialties: specialties
      .map(toOperatorDepartmentSummaryDto)
      .filter((item): item is OperatorDepartmentSummaryDto => Boolean(item)),
    clinics: toPublicClinicSummaries(clinics),
    ...(profile.verificationStatus === "verified" &&
    profile.bmdcConfirmationStatus === "officially_confirmed"
      ? { bmdcEvidenceConfirmed: true }
      : {}),
  };
}

export function toOperatorAdminListItemDto(
  record: OperatorListRecord,
): OperatorAdminListItemDto {
  return {
    userId: record.userId,
    name: record.name,
    email: record.email,
    verificationStatus: record.verificationStatus,
    bmdcConfirmationStatus: record.bmdcConfirmationStatus,
    directoryRecordType: record.directoryRecordType,
    directoryReviewStatus: record.directoryReviewStatus,
    accountStatus: record.accountStatus,
    clinicCount: record.clinicCount,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function toAuditHistoryItemDto(
  record: AuditLogRecord,
): AuditHistoryItemDto {
  return {
    id: record.id,
    action: record.action,
    ...(record.actorId !== undefined ? { actorId: record.actorId } : {}),
    ...(record.actorRole !== undefined
      ? { actorRole: record.actorRole }
      : {}),
    summary: record.redactedSummary,
    createdAt: record.createdAt,
  };
}
