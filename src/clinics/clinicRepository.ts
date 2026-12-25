import type { VerificationStatus } from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export interface ClinicLocationRecord {
  longitude: number;
  latitude: number;
}

export interface ClinicRecord {
  id: string;
  name: string;
  slug: string;
  description?: string;
  address: string;
  city: string;
  upazila?: string;
  division?: string;
  district?: string;
  location: ClinicLocationRecord;
  imageUrl?: string;
  departmentIds: string[];
  amenities: string[];
  verificationStatus: VerificationStatus;
  verificationSubmittedAt?: Date;
  verifiedAt?: Date;
  verifiedBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListClinicsQuery {
  q?: string;
  division?: string;
  district?: string;
  city?: string;
  verificationStatus?: VerificationStatus;
  skip: number;
  limit: number;
}

export interface PaginatedClinicRecords {
  items: ClinicRecord[];
  totalItems: number;
}

export interface CreateClinicCommand {
  name: string;
  slug: string;
  description?: string;
  address: string;
  city: string;
  upazila?: string;
  division?: string;
  district?: string;
  location: ClinicLocationRecord;
  imageUrl?: string;
  departmentIds: string[];
  amenities: string[];
  /** entityId is filled with the generated clinic id by the repository. */
  audit: Omit<AuditLogInput, "entityId">;
}

export interface ClinicUpdatePatch {
  set: {
    name?: string;
    slug?: string;
    description?: string;
    address?: string;
    city?: string;
    upazila?: string;
    division?: string;
    district?: string;
    location?: ClinicLocationRecord;
    imageUrl?: string;
    departmentIds?: string[];
    amenities?: string[];
  };
  unset: ("description" | "division" | "district" | "upazila" | "imageUrl")[];
}

export interface UpdateClinicCommand {
  clinicId: string;
  patch: ClinicUpdatePatch;
  audit: AuditLogInput;
}

export interface SetClinicVerificationCommand {
  clinicId: string;
  expectedStatus: VerificationStatus;
  nextStatus: "pending" | "verified";
  verifiedAt?: Date;
  verifiedBy?: string;
  audit: AuditLogInput;
}

/**
 * Persistence boundary for admin clinic management. Every mutation appends its
 * audit entry atomically with the change. Tests use an in-memory
 * implementation; production wiring uses the Mongoose implementation.
 */
export interface ClinicRepository {
  list(query: ListClinicsQuery): Promise<PaginatedClinicRecords>;
  findById(clinicId: string): Promise<ClinicRecord | null>;
  findBySlug(slug: string): Promise<ClinicRecord | null>;
  /** Returns which of the given department ids actually exist. */
  existingDepartmentIds(ids: readonly string[]): Promise<string[]>;

  create(command: CreateClinicCommand): Promise<ClinicRecord>;
  update(command: UpdateClinicCommand): Promise<ClinicRecord | null>;
  setVerification(
    command: SetClinicVerificationCommand,
  ): Promise<ClinicRecord | null>;
}
