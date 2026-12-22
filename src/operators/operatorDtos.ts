import type { AccountStatus, VerificationStatus } from "../models/shared/enums.js";
import type {
  AuditLogRecord,
  OperatorAccountRecord,
  OperatorClinicRecord,
  OperatorDepartmentRecord,
  OperatorListRecord,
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
  address: string;
  /** Whether the clinic is verified and therefore publicly discoverable. */
  publiclyVisible: boolean;
}

export interface OperatorOwnProfileDto {
  userId: string;
  name: string;
  email: string;
  phone?: string;
  avatarUrl?: string;
  bio?: string;
  qualifications: string[];
  experienceYears?: number;
  department: OperatorDepartmentSummaryDto | null;
  clinics: OperatorOwnClinicDto[];
  verificationStatus: VerificationStatus;
  accountStatus: AccountStatus;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Public operator projection. Contains only data already exposed by the
 * Phase 4 discovery DTOs: no license number, verification metadata,
 * documents, storage identifiers, email, or account status.
 */
export interface OperatorPublicProfileDto {
  id: string;
  name: string;
  avatarUrl?: string;
  bio?: string;
  qualifications: string[];
  experienceYears?: number;
  department: OperatorDepartmentSummaryDto | null;
  clinics: Array<{
    id: string;
    name: string;
    slug: string;
    city: string;
    address: string;
  }>;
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
      address: clinic.address,
    }))
    .sort(
      (left, right) =>
        compareText(left.name, right.name) || compareText(left.id, right.id),
    );
}

export function toOperatorOwnProfileDto(
  view: OperatorProfileView,
): OperatorOwnProfileDto {
  const { account, profile, department, clinics } = view;
  return {
    userId: account.id,
    name: account.name,
    email: account.email,
    ...(account.phone !== undefined ? { phone: account.phone } : {}),
    ...(account.avatarUrl !== undefined
      ? { avatarUrl: account.avatarUrl }
      : {}),
    ...(profile.bio !== undefined ? { bio: profile.bio } : {}),
    qualifications: [...profile.qualifications],
    ...(profile.experienceYears !== undefined
      ? { experienceYears: profile.experienceYears }
      : {}),
    department: toOperatorDepartmentSummaryDto(department),
    clinics: clinics.map((clinic) => ({
      id: clinic.id,
      name: clinic.name,
      slug: clinic.slug,
      city: clinic.city,
      address: clinic.address,
      publiclyVisible: clinic.verificationStatus === "verified",
    })),
    verificationStatus: profile.verificationStatus,
    accountStatus: account.status,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

export function toOperatorAdminProfileDto(
  view: OperatorProfileView,
): OperatorAdminProfileDto {
  const { profile } = view;
  return {
    ...toOperatorOwnProfileDto(view),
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
  const { account, profile, department, clinics } = view;
  return {
    id: account.id,
    name: account.name,
    ...(account.avatarUrl !== undefined
      ? { avatarUrl: account.avatarUrl }
      : {}),
    ...(profile.bio !== undefined ? { bio: profile.bio } : {}),
    qualifications: [...profile.qualifications],
    ...(profile.experienceYears !== undefined
      ? { experienceYears: profile.experienceYears }
      : {}),
    department: toOperatorDepartmentSummaryDto(department),
    clinics: toPublicClinicSummaries(clinics),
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
