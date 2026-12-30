export type DiscoverySortDirection = "asc" | "desc";

export type OperatorSortField = "name" | "experienceYears" | "createdAt";
export type ClinicSortField = "name" | "city" | "createdAt";
export type DepartmentSortField = "name" | "createdAt";

export interface PublicDepartmentSummary {
  id: string;
  name: string;
  slug: string;
  icon?: string;
}

export interface OperatorClinicAssociation {
  id: string;
  name: string;
  slug: string;
  city: string;
  upazila?: string;
  division?: string;
  district?: string;
  address: string;
}

export interface OperatorFeeRange {
  minPoisha: number;
  maxPoisha: number;
}

export interface OperatorPublicRecord {
  id: string;
  name: string;
  avatarUrl?: string;
  bio?: string;
  professionalTitle?: string;
  qualifications: string[];
  experienceYears?: number;
  directoryRecordType: "demo" | "real";
  department: PublicDepartmentSummary | null;
  specialties: PublicDepartmentSummary[];
  clinics: OperatorClinicAssociation[];
  availableFeeRange: OperatorFeeRange | null;
  /** Present only after authoritative BM&DC evidence was reviewed and approved. */
  bmdcEvidenceConfirmed?: boolean;
  createdAt: Date;
}

export interface ClinicLocationRecord {
  longitude: number;
  latitude: number;
}

export interface ClinicPublicRecord {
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
  departments: PublicDepartmentSummary[];
  amenities: string[];
  createdAt: Date;
}

export interface DepartmentPublicRecord {
  id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
}

export interface DoctorPublicRecord {
  id: string;
  name: string;
  avatarUrl?: string;
  professionalTitle?: string;
  qualifications: string[];
  experienceYears?: number;
  directoryRecordType: "demo" | "real";
  department: PublicDepartmentSummary | null;
  specialties: PublicDepartmentSummary[];
  clinics: OperatorClinicAssociation[];
  availableFeeRange: OperatorFeeRange | null;
  /** Present only after authoritative BM&DC evidence was reviewed and approved. */
  bmdcEvidenceConfirmed?: boolean;
  createdAt: Date;
}

export interface ListOperatorsQuery {
  q?: string;
  departmentId?: string;
  city?: string;
  division?: string;
  district?: string;
  minFeePoisha?: number;
  maxFeePoisha?: number;
  sortField: OperatorSortField;
  sortDirection: DiscoverySortDirection;
  skip: number;
  limit: number;
}

export interface ListClinicsQuery {
  q?: string;
  departmentId?: string;
  city?: string;
  division?: string;
  district?: string;
  sortField: ClinicSortField;
  sortDirection: DiscoverySortDirection;
  skip: number;
  limit: number;
}

export interface ListDepartmentsQuery {
  q?: string;
  sortField: DepartmentSortField;
  sortDirection: DiscoverySortDirection;
  skip: number;
  limit: number;
}

export interface PaginatedDiscoveryRecords<T> {
  items: T[];
  totalItems: number;
}

/**
 * Read-only persistence boundary for public discovery. Implementations must
 * apply the public visibility rules (verified profiles/clinics and active
 * operator users) to both list and detail queries.
 */
export interface DiscoveryRepository {
  listOperators(
    query: ListOperatorsQuery,
  ): Promise<PaginatedDiscoveryRecords<OperatorPublicRecord>>;
  findOperatorById(id: string): Promise<OperatorPublicRecord | null>;

  listClinics(
    query: ListClinicsQuery,
  ): Promise<PaginatedDiscoveryRecords<ClinicPublicRecord>>;
  findClinicById(id: string): Promise<ClinicPublicRecord | null>;
  findClinicBySlug(slug: string): Promise<ClinicPublicRecord | null>;

  listDepartments(
    query: ListDepartmentsQuery,
  ): Promise<PaginatedDiscoveryRecords<DepartmentPublicRecord>>;
  findDepartmentById(id: string): Promise<DepartmentPublicRecord | null>;
  findDepartmentBySlug(slug: string): Promise<DepartmentPublicRecord | null>;

  findDoctorById(id: string): Promise<DoctorPublicRecord | null>;
}
