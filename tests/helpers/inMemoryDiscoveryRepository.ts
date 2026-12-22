import { Types } from "mongoose";

import type {
  ClinicPublicRecord,
  DepartmentPublicRecord,
  DiscoveryRepository,
  DiscoverySortDirection,
  ListClinicsQuery,
  ListDepartmentsQuery,
  ListOperatorsQuery,
  OperatorClinicAssociation,
  OperatorFeeRange,
  OperatorPublicRecord,
  PublicDepartmentSummary,
} from "../../src/discovery/discoveryRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

export interface InMemoryDiscoveryUser {
  id: string;
  name: string;
  role: "admin" | "operator" | "patient";
  status: "active" | "suspended";
  email?: string;
  passwordHash?: string;
  googleId?: string;
  emailVerified?: boolean;
  avatarUrl?: string;
  createdAt: Date;
}

export interface InMemoryDiscoveryOperatorProfile {
  userId: string;
  licenseNumber?: string;
  bio?: string;
  qualifications: string[];
  experienceYears?: number;
  departmentId: string;
  clinicIds: string[];
  verificationStatus: "pending" | "verified" | "rejected";
  verifiedAt?: Date;
  verifiedBy?: string;
  verificationDocumentIds?: string[];
}

export interface InMemoryDiscoveryClinic {
  id: string;
  name: string;
  slug: string;
  description?: string;
  address: string;
  city: string;
  location: { longitude: number; latitude: number };
  imageUrl?: string;
  imagePublicId?: string;
  departmentIds: string[];
  amenities: string[];
  verificationStatus: "pending" | "verified" | "rejected";
  verifiedAt?: Date;
  verifiedBy?: string;
  verificationDocumentIds?: string[];
  createdAt: Date;
}

export interface InMemoryDiscoveryDepartment {
  id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  createdAt: Date;
}

export interface InMemoryDiscoverySlot {
  operatorId: string;
  feePoisha: number;
  status: "available" | "held" | "booked" | "cancelled";
}

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function compareSortValues(
  left: string | number | undefined,
  right: string | number | undefined,
  direction: DiscoverySortDirection,
): number {
  if (left === right) {
    return 0;
  }
  if (left === undefined) {
    return direction === "asc" ? -1 : 1;
  }
  if (right === undefined) {
    return direction === "asc" ? 1 : -1;
  }
  const comparison = left < right ? -1 : 1;
  return direction === "asc" ? comparison : -comparison;
}

function includesText(value: string | undefined, search: string): boolean {
  return (value ?? "").toLowerCase().includes(search.toLowerCase());
}

export class InMemoryDiscoveryRepository implements DiscoveryRepository {
  public readonly users: InMemoryDiscoveryUser[] = [];
  public readonly profiles: InMemoryDiscoveryOperatorProfile[] = [];
  public readonly clinics: InMemoryDiscoveryClinic[] = [];
  public readonly departments: InMemoryDiscoveryDepartment[] = [];
  public readonly slots: InMemoryDiscoverySlot[] = [];

  addUser(input: {
    id?: string;
    name: string;
    role?: "admin" | "operator" | "patient";
    status?: "active" | "suspended";
    email?: string;
    passwordHash?: string;
    googleId?: string;
    emailVerified?: boolean;
    avatarUrl?: string;
    createdAt?: Date;
  }): string {
    const id = input.id ?? newId();
    this.users.push({
      id,
      name: input.name,
      role: input.role ?? "operator",
      status: input.status ?? "active",
      ...(input.email !== undefined ? { email: input.email } : {}),
      ...(input.passwordHash !== undefined
        ? { passwordHash: input.passwordHash }
        : {}),
      ...(input.googleId !== undefined ? { googleId: input.googleId } : {}),
      ...(input.emailVerified !== undefined
        ? { emailVerified: input.emailVerified }
        : {}),
      ...(input.avatarUrl !== undefined ? { avatarUrl: input.avatarUrl } : {}),
      createdAt: input.createdAt ?? new Date("2026-01-01T00:00:00.000Z"),
    });
    return id;
  }

  addOperatorProfile(input: {
    userId: string;
    departmentId: string;
    clinicIds?: string[];
    verificationStatus?: "pending" | "verified" | "rejected";
    licenseNumber?: string;
    bio?: string;
    qualifications?: string[];
    experienceYears?: number;
    verifiedAt?: Date;
    verifiedBy?: string;
    verificationDocumentIds?: string[];
  }): void {
    this.profiles.push({
      userId: input.userId,
      departmentId: input.departmentId,
      clinicIds: [...(input.clinicIds ?? [])],
      verificationStatus: input.verificationStatus ?? "verified",
      qualifications: [...(input.qualifications ?? [])],
      ...(input.licenseNumber !== undefined
        ? { licenseNumber: input.licenseNumber }
        : {}),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      ...(input.experienceYears !== undefined
        ? { experienceYears: input.experienceYears }
        : {}),
      ...(input.verifiedAt !== undefined ? { verifiedAt: input.verifiedAt } : {}),
      ...(input.verifiedBy !== undefined ? { verifiedBy: input.verifiedBy } : {}),
      ...(input.verificationDocumentIds !== undefined
        ? { verificationDocumentIds: [...input.verificationDocumentIds] }
        : {}),
    });
  }

  addClinic(input: {
    id?: string;
    name: string;
    slug: string;
    description?: string;
    address?: string;
    city?: string;
    location?: { longitude: number; latitude: number };
    imageUrl?: string;
    imagePublicId?: string;
    departmentIds?: string[];
    amenities?: string[];
    verificationStatus?: "pending" | "verified" | "rejected";
    verifiedAt?: Date;
    verifiedBy?: string;
    verificationDocumentIds?: string[];
    createdAt?: Date;
  }): string {
    const id = input.id ?? newId();
    this.clinics.push({
      id,
      name: input.name,
      slug: input.slug,
      address: input.address ?? "Synthetic Road",
      city: input.city ?? "Dhaka",
      location: input.location ?? { longitude: 90.4125, latitude: 23.8103 },
      departmentIds: [...(input.departmentIds ?? [])],
      amenities: [...(input.amenities ?? [])],
      verificationStatus: input.verificationStatus ?? "verified",
      createdAt: input.createdAt ?? new Date("2026-01-01T00:00:00.000Z"),
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
      ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl } : {}),
      ...(input.imagePublicId !== undefined
        ? { imagePublicId: input.imagePublicId }
        : {}),
      ...(input.verifiedAt !== undefined ? { verifiedAt: input.verifiedAt } : {}),
      ...(input.verifiedBy !== undefined ? { verifiedBy: input.verifiedBy } : {}),
      ...(input.verificationDocumentIds !== undefined
        ? { verificationDocumentIds: [...input.verificationDocumentIds] }
        : {}),
    });
    return id;
  }

  addDepartment(input: {
    id?: string;
    name: string;
    slug: string;
    description?: string;
    icon?: string;
    createdAt?: Date;
  }): string {
    const id = input.id ?? newId();
    this.departments.push({
      id,
      name: input.name,
      slug: input.slug,
      createdAt: input.createdAt ?? new Date("2026-01-01T00:00:00.000Z"),
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
      ...(input.icon !== undefined ? { icon: input.icon } : {}),
    });
    return id;
  }

  addSlot(input: {
    operatorId: string;
    feePoisha: number;
    status?: "available" | "held" | "booked" | "cancelled";
  }): void {
    this.slots.push({
      operatorId: input.operatorId,
      feePoisha: input.feePoisha,
      status: input.status ?? "available",
    });
  }

  private departmentSummary(id: string): PublicDepartmentSummary | null {
    const department = this.departments.find((item) => item.id === id);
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

  private departmentSummaries(ids: readonly string[]): PublicDepartmentSummary[] {
    return ids
      .map((id) => this.departmentSummary(id))
      .filter((item): item is PublicDepartmentSummary => Boolean(item))
      .sort(
        (left, right) =>
          compareText(left.name, right.name) || compareText(left.id, right.id),
      );
  }

  private operatorRecord(
    user: InMemoryDiscoveryUser,
    profile: InMemoryDiscoveryOperatorProfile,
  ): OperatorPublicRecord {
    const clinics = profile.clinicIds
      .map((clinicId) => {
        const clinic = this.clinics.find(
          (item) =>
            item.id === clinicId && item.verificationStatus === "verified",
        );
        if (!clinic) {
          return null;
        }
        const association: OperatorClinicAssociation = {
          id: clinic.id,
          name: clinic.name,
          slug: clinic.slug,
          city: clinic.city,
          address: clinic.address,
        };
        return association;
      })
      .filter((clinic): clinic is OperatorClinicAssociation => Boolean(clinic))
      .sort(
        (left, right) =>
          compareText(left.name, right.name) ||
          compareText(left.id, right.id),
      );

    const availableFees = this.slots
      .filter(
        (slot) => slot.operatorId === user.id && slot.status === "available",
      )
      .map((slot) => slot.feePoisha);
    const availableFeeRange: OperatorFeeRange | null =
      availableFees.length > 0
        ? {
            minPoisha: Math.min(...availableFees),
            maxPoisha: Math.max(...availableFees),
          }
        : null;

    return {
      id: user.id,
      name: user.name,
      ...(user.avatarUrl !== undefined ? { avatarUrl: user.avatarUrl } : {}),
      ...(profile.bio !== undefined ? { bio: profile.bio } : {}),
      qualifications: [...profile.qualifications],
      ...(profile.experienceYears !== undefined
        ? { experienceYears: profile.experienceYears }
        : {}),
      department: this.departmentSummary(profile.departmentId),
      clinics,
      availableFeeRange,
      createdAt: user.createdAt,
    };
  }

  private clinicRecord(clinic: InMemoryDiscoveryClinic): ClinicPublicRecord {
    return {
      id: clinic.id,
      name: clinic.name,
      slug: clinic.slug,
      ...(clinic.description !== undefined
        ? { description: clinic.description }
        : {}),
      address: clinic.address,
      city: clinic.city,
      location: { ...clinic.location },
      ...(clinic.imageUrl !== undefined ? { imageUrl: clinic.imageUrl } : {}),
      departments: this.departmentSummaries(clinic.departmentIds),
      amenities: [...clinic.amenities],
      createdAt: clinic.createdAt,
    };
  }

  async listOperators(query: ListOperatorsQuery) {
    const eligible = this.profiles
      .filter((profile) => profile.verificationStatus === "verified")
      .map((profile) => {
        const user = this.users.find(
          (item) =>
            item.id === profile.userId &&
            item.role === "operator" &&
            item.status === "active",
        );
        return user ? { user, profile } : null;
      })
      .filter(
        (
          item,
        ): item is {
          user: InMemoryDiscoveryUser;
          profile: InMemoryDiscoveryOperatorProfile;
        } => Boolean(item),
      )
      .filter(({ profile }) => {
        if (
          query.departmentId &&
          profile.departmentId !== query.departmentId
        ) {
          return false;
        }
        if (query.city) {
          const matchingClinicIds = this.clinics
            .filter(
              (clinic) =>
                clinic.verificationStatus === "verified" &&
                clinic.city.toLowerCase() === query.city?.toLowerCase(),
            )
            .map((clinic) => clinic.id);
          if (
            !profile.clinicIds.some((id) => matchingClinicIds.includes(id))
          ) {
            return false;
          }
        }
        if (
          query.minFeePoisha !== undefined ||
          query.maxFeePoisha !== undefined
        ) {
          const hasMatchingSlot = this.slots.some(
            (slot) =>
              slot.operatorId === profile.userId &&
              slot.status === "available" &&
              (query.minFeePoisha === undefined ||
                slot.feePoisha >= query.minFeePoisha) &&
              (query.maxFeePoisha === undefined ||
                slot.feePoisha <= query.maxFeePoisha),
          );
          if (!hasMatchingSlot) {
            return false;
          }
        }
        return true;
      });

    const filtered = eligible.filter(({ user, profile }) => {
      if (!query.q) {
        return true;
      }
      return includesText(user.name, query.q) || includesText(profile.bio, query.q);
    });

    const sorted = [...filtered].sort((left, right) => {
      let leftValue: string | number | undefined;
      let rightValue: string | number | undefined;
      switch (query.sortField) {
        case "name":
          leftValue = left.user.name;
          rightValue = right.user.name;
          break;
        case "experienceYears":
          leftValue = left.profile.experienceYears;
          rightValue = right.profile.experienceYears;
          break;
        case "createdAt":
          leftValue = left.user.createdAt.getTime();
          rightValue = right.user.createdAt.getTime();
          break;
      }
      const primary = compareSortValues(
        leftValue,
        rightValue,
        query.sortDirection,
      );
      if (primary !== 0) {
        return primary;
      }
      const idComparison = compareText(left.user.id, right.user.id);
      return query.sortDirection === "asc" ? idComparison : -idComparison;
    });

    return {
      items: sorted
        .slice(query.skip, query.skip + query.limit)
        .map(({ user, profile }) => this.operatorRecord(user, profile)),
      totalItems: sorted.length,
    };
  }

  async findOperatorById(id: string): Promise<OperatorPublicRecord | null> {
    if (!OBJECT_ID_HEX_PATTERN.test(id)) {
      return null;
    }
    const user = this.users.find(
      (item) =>
        item.id === id && item.role === "operator" && item.status === "active",
    );
    if (!user) {
      return null;
    }
    const profile = this.profiles.find(
      (item) =>
        item.userId === id && item.verificationStatus === "verified",
    );
    return profile ? this.operatorRecord(user, profile) : null;
  }

  async listClinics(query: ListClinicsQuery) {
    const filtered = this.clinics
      .filter((clinic) => clinic.verificationStatus === "verified")
      .filter((clinic) => {
        if (
          query.departmentId &&
          !clinic.departmentIds.includes(query.departmentId)
        ) {
          return false;
        }
        if (
          query.city &&
          clinic.city.toLowerCase() !== query.city.toLowerCase()
        ) {
          return false;
        }
        if (query.q) {
          return (
            includesText(clinic.name, query.q) ||
            includesText(clinic.description, query.q) ||
            includesText(clinic.city, query.q) ||
            includesText(clinic.address, query.q)
          );
        }
        return true;
      });

    const sorted = [...filtered].sort((left, right) => {
      let leftValue: string | number;
      let rightValue: string | number;
      switch (query.sortField) {
        case "name":
          leftValue = left.name;
          rightValue = right.name;
          break;
        case "city":
          leftValue = left.city;
          rightValue = right.city;
          break;
        case "createdAt":
          leftValue = left.createdAt.getTime();
          rightValue = right.createdAt.getTime();
          break;
      }
      const primary = compareSortValues(
        leftValue,
        rightValue,
        query.sortDirection,
      );
      if (primary !== 0) {
        return primary;
      }
      const idComparison = compareText(left.id, right.id);
      return query.sortDirection === "asc" ? idComparison : -idComparison;
    });

    return {
      items: sorted
        .slice(query.skip, query.skip + query.limit)
        .map((clinic) => this.clinicRecord(clinic)),
      totalItems: sorted.length,
    };
  }

  async findClinicById(id: string): Promise<ClinicPublicRecord | null> {
    if (!OBJECT_ID_HEX_PATTERN.test(id)) {
      return null;
    }
    const clinic = this.clinics.find(
      (item) => item.id === id && item.verificationStatus === "verified",
    );
    return clinic ? this.clinicRecord(clinic) : null;
  }

  async findClinicBySlug(slug: string): Promise<ClinicPublicRecord | null> {
    const clinic = this.clinics.find(
      (item) => item.slug === slug && item.verificationStatus === "verified",
    );
    return clinic ? this.clinicRecord(clinic) : null;
  }

  async listDepartments(query: ListDepartmentsQuery) {
    const filtered = this.departments.filter((department) => {
      if (!query.q) {
        return true;
      }
      return (
        includesText(department.name, query.q) ||
        includesText(department.description, query.q)
      );
    });

    const sorted = [...filtered].sort((left, right) => {
      const leftValue =
        query.sortField === "name" ? left.name : left.createdAt.getTime();
      const rightValue =
        query.sortField === "name" ? right.name : right.createdAt.getTime();
      const primary = compareSortValues(
        leftValue,
        rightValue,
        query.sortDirection,
      );
      if (primary !== 0) {
        return primary;
      }
      const idComparison = compareText(left.id, right.id);
      return query.sortDirection === "asc" ? idComparison : -idComparison;
    });

    const items: DepartmentPublicRecord[] = sorted
      .slice(query.skip, query.skip + query.limit)
      .map((department) => ({
        id: department.id,
        name: department.name,
        slug: department.slug,
        ...(department.description !== undefined
          ? { description: department.description }
          : {}),
        ...(department.icon !== undefined ? { icon: department.icon } : {}),
      }));

    return { items, totalItems: sorted.length };
  }

  async findDepartmentById(id: string): Promise<DepartmentPublicRecord | null> {
    if (!OBJECT_ID_HEX_PATTERN.test(id)) {
      return null;
    }
    const department = this.departments.find((item) => item.id === id);
    return department
      ? {
          id: department.id,
          name: department.name,
          slug: department.slug,
          ...(department.description !== undefined
            ? { description: department.description }
            : {}),
          ...(department.icon !== undefined
            ? { icon: department.icon }
            : {}),
        }
      : null;
  }

  async findDepartmentBySlug(
    slug: string,
  ): Promise<DepartmentPublicRecord | null> {
    const department = this.departments.find((item) => item.slug === slug);
    return department
      ? {
          id: department.id,
          name: department.name,
          slug: department.slug,
          ...(department.description !== undefined
            ? { description: department.description }
            : {}),
          ...(department.icon !== undefined
            ? { icon: department.icon }
            : {}),
        }
      : null;
  }
}
