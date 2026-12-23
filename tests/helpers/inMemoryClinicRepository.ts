import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type {
  ClinicRecord,
  ClinicRepository,
  ClinicUpdatePatch,
  CreateClinicCommand,
  ListClinicsQuery,
  SetClinicVerificationCommand,
  UpdateClinicCommand,
} from "../../src/clinics/clinicRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");

export interface InMemoryClinicSeedInput {
  name: string;
  slug: string;
  description?: string;
  address?: string;
  city?: string;
  division?: string;
  district?: string;
  location?: { longitude: number; latitude: number };
  imageUrl?: string;
  departmentIds?: string[];
  amenities?: string[];
  verificationStatus?: "pending" | "verified" | "rejected";
  verifiedAt?: Date;
  verifiedBy?: string;
}

/** In-memory ClinicRepository used by HTTP tests (no database). */
export class InMemoryClinicRepository implements ClinicRepository {
  public readonly clinics: ClinicRecord[] = [];
  public readonly departmentIds = new Set<string>();
  public readonly audits: AuditLogInput[] = [];

  addClinic(input: InMemoryClinicSeedInput): string {
    const id = new Types.ObjectId().toHexString();
    this.clinics.push({
      id,
      name: input.name,
      slug: input.slug,
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
      address: input.address ?? "Synthetic Road",
      city: input.city ?? "Dhaka",
      ...(input.division !== undefined ? { division: input.division } : {}),
      ...(input.district !== undefined ? { district: input.district } : {}),
      location: input.location ?? { longitude: 90.4125, latitude: 23.8103 },
      ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl } : {}),
      departmentIds: [...(input.departmentIds ?? [])],
      amenities: [...(input.amenities ?? [])],
      verificationStatus: input.verificationStatus ?? "pending",
      ...(input.verifiedAt !== undefined
        ? { verifiedAt: input.verifiedAt }
        : {}),
      ...(input.verifiedBy !== undefined
        ? { verifiedBy: input.verifiedBy }
        : {}),
      createdAt: NOW,
      updatedAt: NOW,
    });
    return id;
  }

  async list(query: ListClinicsQuery) {
    const filtered = this.clinics
      .filter((clinic) => {
        if (query.q) {
          const needle = query.q.toLowerCase();
          if (
            ![clinic.name, clinic.slug, clinic.address, clinic.city].some(
              (value) => value.toLowerCase().includes(needle),
            )
          ) {
            return false;
          }
        }
        if (query.division && clinic.division !== query.division) {
          return false;
        }
        if (query.district && clinic.district !== query.district) {
          return false;
        }
        if (
          query.city &&
          !clinic.city.toLowerCase().includes(query.city.toLowerCase())
        ) {
          return false;
        }
        if (
          query.verificationStatus &&
          clinic.verificationStatus !== query.verificationStatus
        ) {
          return false;
        }
        return true;
      })
      .sort((left, right) =>
        left.name === right.name
          ? left.id.localeCompare(right.id)
          : left.name.localeCompare(right.name),
      );
    return {
      items: filtered.slice(query.skip, query.skip + query.limit),
      totalItems: filtered.length,
    };
  }

  async findById(clinicId: string) {
    return this.clinics.find((clinic) => clinic.id === clinicId) ?? null;
  }

  async findBySlug(slug: string) {
    return this.clinics.find((clinic) => clinic.slug === slug) ?? null;
  }

  async existingDepartmentIds(ids: readonly string[]) {
    return ids.filter((id) => this.departmentIds.has(id.toLowerCase()));
  }

  async create(command: CreateClinicCommand) {
    const id = new Types.ObjectId().toHexString();
    const record: ClinicRecord = {
      id,
      name: command.name,
      slug: command.slug,
      ...(command.description !== undefined
        ? { description: command.description }
        : {}),
      address: command.address,
      city: command.city,
      ...(command.division !== undefined
        ? { division: command.division }
        : {}),
      ...(command.district !== undefined
        ? { district: command.district }
        : {}),
      location: { ...command.location },
      ...(command.imageUrl !== undefined
        ? { imageUrl: command.imageUrl }
        : {}),
      departmentIds: [...command.departmentIds],
      amenities: [...command.amenities],
      verificationStatus: "pending",
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.clinics.push(record);
    this.audits.push({ ...command.audit, entityId: id });
    return record;
  }

  async update(command: UpdateClinicCommand) {
    const index = this.clinics.findIndex(
      (clinic) => clinic.id === command.clinicId,
    );
    if (index < 0) {
      return null;
    }
    const current = this.clinics[index] as ClinicRecord;
    const patch: ClinicUpdatePatch = command.patch;
    const next: ClinicRecord = { ...current };
    for (const [field, value] of Object.entries(patch.set)) {
      (next as unknown as Record<string, unknown>)[field] = value;
    }
    for (const field of patch.unset) {
      delete (next as unknown as Record<string, unknown>)[field];
    }
    next.updatedAt = NOW;
    this.clinics[index] = next;
    this.audits.push(command.audit);
    return next;
  }

  async setVerification(command: SetClinicVerificationCommand) {
    const index = this.clinics.findIndex(
      (clinic) =>
        clinic.id === command.clinicId &&
        clinic.verificationStatus === command.expectedStatus,
    );
    if (index < 0) {
      return null;
    }
    const current = this.clinics[index] as ClinicRecord;
    const next: ClinicRecord = {
      ...current,
      verificationStatus: command.nextStatus,
      updatedAt: NOW,
    };
    if (command.nextStatus === "verified") {
      if (command.verifiedAt !== undefined) next.verifiedAt = command.verifiedAt;
      if (command.verifiedBy !== undefined) next.verifiedBy = command.verifiedBy;
    } else {
      delete next.verifiedAt;
      delete next.verifiedBy;
    }
    this.clinics[index] = next;
    this.audits.push(command.audit);
    return next;
  }
}
