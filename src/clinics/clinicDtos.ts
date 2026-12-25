import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import type { ClinicRecord } from "./clinicRepository.js";

export interface AdminClinicDto {
  id: string;
  name: string;
  slug: string;
  description?: string;
  address: string;
  city: string;
  upazila?: string;
  division?: string;
  district?: string;
  location: { type: "Point"; coordinates: [number, number] };
  imageUrl?: string;
  departmentIds: string[];
  amenities: string[];
  verificationStatus: "pending" | "verified" | "rejected";
  verificationSubmittedAt?: Date;
  verifiedAt?: Date;
  verifiedBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminClinicListResult {
  items: AdminClinicDto[];
  pagination: PaginationMetadata;
}

export function toAdminClinicDto(record: ClinicRecord): AdminClinicDto {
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
    location: {
      type: "Point",
      coordinates: [record.location.longitude, record.location.latitude],
    },
    ...(record.imageUrl !== undefined ? { imageUrl: record.imageUrl } : {}),
    departmentIds: [...record.departmentIds],
    amenities: [...record.amenities],
    verificationStatus: record.verificationStatus,
    ...(record.verificationSubmittedAt !== undefined
      ? { verificationSubmittedAt: record.verificationSubmittedAt }
      : {}),
    ...(record.verifiedAt !== undefined
      ? { verifiedAt: record.verifiedAt }
      : {}),
    ...(record.verifiedBy !== undefined
      ? { verifiedBy: record.verifiedBy }
      : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
