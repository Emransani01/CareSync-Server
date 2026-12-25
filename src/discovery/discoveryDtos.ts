import type {
  ClinicPublicRecord,
  DepartmentPublicRecord,
  OperatorPublicRecord,
  PublicDepartmentSummary,
} from "./discoveryRepository.js";

export interface PaginationMetadata {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface DiscoveryListResult<T> {
  items: T[];
  pagination: PaginationMetadata;
}

export interface PublicDepartmentSummaryDto {
  id: string;
  name: string;
  slug: string;
  icon?: string;
}

export interface PublicDepartmentListItemDto {
  id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
}

export type PublicDepartmentDetailDto = PublicDepartmentListItemDto;

export interface OperatorClinicListItemDto {
  id: string;
  name: string;
  slug: string;
  city: string;
  address: string;
  upazila?: string;
  division?: string;
  district?: string;
}

export type OperatorClinicDetailDto = OperatorClinicListItemDto;

export interface OperatorFeeRangeDto {
  minPoisha: number;
  maxPoisha: number;
}

export interface PublicOperatorListItemDto {
  id: string;
  name: string;
  avatarUrl?: string;
  bio?: string;
  professionalTitle?: string;
  qualifications: string[];
  experienceYears?: number;
  /** Explicit classification; legacy records are projected as demo. */
  directoryRecordType: "demo" | "real";
  department: PublicDepartmentSummaryDto | null;
  specialties: PublicDepartmentSummaryDto[];
  clinics: OperatorClinicListItemDto[];
  availableFeeRange: OperatorFeeRangeDto | null;
  /** True only when authoritative BM&DC evidence was reviewed and approved. */
  bmdcEvidenceConfirmed?: boolean;
}

export interface PublicOperatorDetailDto
  extends Omit<PublicOperatorListItemDto, "clinics"> {
  clinics: OperatorClinicDetailDto[];
}

/**
 * Public BM&DC evidence status. Never exposes registration numbers, private
 * evidence, or reviewer identity, and never claims BM&DC issued the status.
 */
export interface PublicBmdcConfirmationDto {
  confirmationStatus: "officially_confirmed" | "not_officially_confirmed";
}

export interface PublicClinicLocationDto {
  type: "Point";
  coordinates: [number, number];
}

export interface PublicClinicListItemDto {
  id: string;
  name: string;
  slug: string;
  description?: string;
  address: string;
  city: string;
  upazila?: string;
  division?: string;
  district?: string;
  location: PublicClinicLocationDto;
  imageUrl?: string;
  departments: PublicDepartmentSummaryDto[];
  amenities: string[];
}

export type PublicClinicDetailDto = PublicClinicListItemDto;

export function toPublicDepartmentSummary(
  department: PublicDepartmentSummary | null,
): PublicDepartmentSummaryDto | null {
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

function uniqueById<T extends { id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) {
      return false;
    }
    seen.add(item.id);
    return true;
  });
}

export function toPublicDepartmentList(
  departments: readonly PublicDepartmentSummary[],
): PublicDepartmentSummaryDto[] {
  return uniqueById(departments)
    .map((department) => toPublicDepartmentSummary(department))
    .filter((department): department is PublicDepartmentSummaryDto =>
      Boolean(department),
    );
}

export function toDepartmentListItemDto(
  record: DepartmentPublicRecord,
): PublicDepartmentListItemDto {
  return {
    id: record.id,
    name: record.name,
    slug: record.slug,
    ...(record.description !== undefined
      ? { description: record.description }
      : {}),
    ...(record.icon !== undefined ? { icon: record.icon } : {}),
  };
}

export function toDepartmentDetailDto(
  record: DepartmentPublicRecord,
): PublicDepartmentDetailDto {
  return toDepartmentListItemDto(record);
}

export function toOperatorListItemDto(
  record: OperatorPublicRecord,
): PublicOperatorListItemDto {
  return {
    id: record.id,
    name: record.name,
    ...(record.avatarUrl !== undefined ? { avatarUrl: record.avatarUrl } : {}),
    ...(record.bio !== undefined ? { bio: record.bio } : {}),
    ...(record.professionalTitle !== undefined
      ? { professionalTitle: record.professionalTitle }
      : {}),
    qualifications: [...record.qualifications],
    ...(record.experienceYears !== undefined
      ? { experienceYears: record.experienceYears }
      : {}),
    directoryRecordType: record.directoryRecordType,
    department: toPublicDepartmentSummary(record.department),
    specialties: toPublicDepartmentList(record.specialties),
    clinics: uniqueById(record.clinics).map((clinic) => ({
      id: clinic.id,
      name: clinic.name,
      slug: clinic.slug,
      city: clinic.city,
      address: clinic.address,
      ...(clinic.upazila !== undefined ? { upazila: clinic.upazila } : {}),
      ...(clinic.division !== undefined ? { division: clinic.division } : {}),
      ...(clinic.district !== undefined ? { district: clinic.district } : {}),
    })),
    availableFeeRange: record.availableFeeRange
      ? {
          minPoisha: record.availableFeeRange.minPoisha,
          maxPoisha: record.availableFeeRange.maxPoisha,
        }
      : null,
    ...(record.bmdcEvidenceConfirmed === true
      ? { bmdcEvidenceConfirmed: true }
      : {}),
  };
}

export function toOperatorDetailDto(
  record: OperatorPublicRecord,
): PublicOperatorDetailDto {
  return toOperatorListItemDto(record);
}

function toPublicClinicLocation(
  location: ClinicPublicRecord["location"],
): PublicClinicLocationDto {
  return {
    type: "Point",
    coordinates: [location.longitude, location.latitude],
  };
}

export function toClinicListItemDto(
  record: ClinicPublicRecord,
): PublicClinicListItemDto {
  return {
    id: record.id,
    name: record.name,
    slug: record.slug,
    ...(record.description !== undefined
      ? { description: record.description }
      : {}),
    address: record.address,
    city: record.city,
    ...(record.upazila !== undefined ? { upazila: record.upazila } : {}),
    ...(record.division !== undefined ? { division: record.division } : {}),
    ...(record.district !== undefined ? { district: record.district } : {}),
    location: toPublicClinicLocation(record.location),
    ...(record.imageUrl !== undefined ? { imageUrl: record.imageUrl } : {}),
    departments: toPublicDepartmentList(record.departments),
    amenities: [...record.amenities],
  };
}

export function toClinicDetailDto(
  record: ClinicPublicRecord,
): PublicClinicDetailDto {
  return toClinicListItemDto(record);
}
