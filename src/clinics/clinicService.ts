import type { AuditLogInput } from "../operators/operatorRepository.js";
import { buildPaginationMetadata, computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  adminClinicListQuerySchema,
  clinicCreateSchema,
  clinicIdParamSchema,
  clinicUpdateSchema,
  clinicVerificationSchema,
  type AdminClinicListQuery,
  type ClinicCreateInput,
  type ClinicUpdateInput,
} from "../validation/clinic.schemas.js";
import { toAdminClinicDto, type AdminClinicDto, type AdminClinicListResult } from "./clinicDtos.js";
import {
  clinicNotFound,
  clinicSlugAlreadyExists,
  clinicUpdateConflict,
  clinicVerificationConflict,
  clinicVerificationInvalidTransition,
  invalidClinicField,
} from "./clinicErrors.js";
import type {
  ClinicRecord,
  ClinicRepository,
  ClinicUpdatePatch,
} from "./clinicRepository.js";
import { slugifyClinicName } from "./clinicSlug.js";

export interface ClinicAdminActor {
  actorId: string;
  actorRole: "admin";
}

export interface ClinicAdminServiceDependencies {
  repository: ClinicRepository;
  now?: () => Date;
}

const AUDIT_ACTIONS = {
  created: "clinic.created",
  updated: "clinic.updated",
  verified: "clinic.verification.approved",
  unverified: "clinic.verification.revoked",
} as const;

/**
 * Admin clinic directory management. Verification status is never writable
 * through create/update payloads; only the dedicated verify/unverify methods
 * change it, and every mutation records an audit entry atomically.
 */
export class ClinicAdminService {
  private readonly repository: ClinicRepository;
  private readonly now: () => Date;

  constructor(dependencies: ClinicAdminServiceDependencies) {
    this.repository = dependencies.repository;
    this.now = dependencies.now ?? (() => new Date());
  }

  private actorAudit(
    actor: ClinicAdminActor,
    input: Omit<AuditLogInput, "actorType" | "actorId" | "actorRole">,
  ): AuditLogInput {
    return {
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      ...input,
    };
  }

  private async loadById(rawId: unknown): Promise<ClinicRecord> {
    const id = parseWithZod(clinicIdParamSchema, rawId).toLowerCase();
    const clinic = await this.repository.findById(id);
    if (!clinic) {
      throw clinicNotFound();
    }
    return clinic;
  }

  private async assertDepartmentsExist(
    departmentIds: readonly string[] | undefined,
  ): Promise<void> {
    if (!departmentIds || departmentIds.length === 0) {
      return;
    }
    const normalized = departmentIds.map((id) => id.toLowerCase());
    const existing = new Set(
      await this.repository.existingDepartmentIds(normalized),
    );
    const missing = normalized.filter((id) => !existing.has(id));
    if (missing.length > 0) {
      throw invalidClinicField(
        "departmentIds",
        "One or more department references do not exist.",
      );
    }
  }

  async listClinics(rawQuery: unknown): Promise<AdminClinicListResult> {
    const query: AdminClinicListQuery = parseWithZod(
      adminClinicListQuerySchema,
      rawQuery,
    );
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.list({
      ...(query.q !== undefined ? { q: query.q } : {}),
      ...(query.division !== undefined ? { division: query.division } : {}),
      ...(query.district !== undefined ? { district: query.district } : {}),
      ...(query.city !== undefined ? { city: query.city } : {}),
      ...(query.verificationStatus !== undefined
        ? { verificationStatus: query.verificationStatus }
        : {}),
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toAdminClinicDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async getClinic(rawId: unknown): Promise<AdminClinicDto> {
    return toAdminClinicDto(await this.loadById(rawId));
  }

  async createClinic(
    actor: ClinicAdminActor,
    rawInput: unknown,
  ): Promise<AdminClinicDto> {
    const input: ClinicCreateInput = parseWithZod(
      clinicCreateSchema,
      rawInput,
    );
    const slug = input.slug ?? slugifyClinicName(input.name);
    if (slug.length === 0) {
      throw invalidClinicField(
        "slug",
        "A slug could not be derived from the name; provide one explicitly.",
      );
    }
    if (await this.repository.findBySlug(slug)) {
      throw clinicSlugAlreadyExists();
    }
    await this.assertDepartmentsExist(input.departmentIds);

    const [longitude, latitude] = input.location.coordinates;
    const created = await this.repository.create({
      name: input.name,
      slug,
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
      address: input.address,
      city: input.city,
      ...(input.upazila !== undefined ? { upazila: input.upazila } : {}),
      ...(input.division !== undefined ? { division: input.division } : {}),
      ...(input.district !== undefined ? { district: input.district } : {}),
      location: { longitude, latitude },
      ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl } : {}),
      departmentIds: [...(input.departmentIds ?? [])],
      amenities: [...(input.amenities ?? [])],
      audit: {
        actorType: "user",
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        action: AUDIT_ACTIONS.created,
        entityType: "Clinic",
        redactedSummary: `Clinic created: ${input.name} (${slug})`,
      },
    });
    return toAdminClinicDto(created);
  }

  async updateClinic(
    actor: ClinicAdminActor,
    rawId: unknown,
    rawInput: unknown,
  ): Promise<AdminClinicDto> {
    const current = await this.loadById(rawId);
    const input: ClinicUpdateInput = parseWithZod(
      clinicUpdateSchema,
      rawInput,
    );

    if (input.slug !== undefined && input.slug !== current.slug) {
      const bySlug = await this.repository.findBySlug(input.slug);
      if (bySlug && bySlug.id !== current.id) {
        throw clinicSlugAlreadyExists();
      }
    }
    await this.assertDepartmentsExist(input.departmentIds);

    const patch: ClinicUpdatePatch = { set: {}, unset: [] };
    const changedFields: string[] = [];
    if (input.name !== undefined) {
      patch.set.name = input.name;
      changedFields.push("name");
    }
    if (input.slug !== undefined) {
      patch.set.slug = input.slug;
      changedFields.push("slug");
    }
    if (input.description === null) {
      patch.unset.push("description");
      changedFields.push("description");
    } else if (input.description !== undefined) {
      patch.set.description = input.description;
      changedFields.push("description");
    }
    if (input.address !== undefined) {
      patch.set.address = input.address;
      changedFields.push("address");
    }
    if (input.city !== undefined) {
      patch.set.city = input.city;
      changedFields.push("city");
    }
    if (input.upazila === null) {
      patch.unset.push("upazila");
      changedFields.push("upazila");
    } else if (input.upazila !== undefined) {
      patch.set.upazila = input.upazila;
      changedFields.push("upazila");
    }
    if (input.division === null || input.district === null) {
      patch.unset.push("division", "district");
      changedFields.push("division", "district");
    } else {
      if (input.division !== undefined) {
        patch.set.division = input.division;
        changedFields.push("division");
      }
      if (input.district !== undefined) {
        patch.set.district = input.district;
        changedFields.push("district");
      }
    }
    if (input.location !== undefined) {
      const [longitude, latitude] = input.location.coordinates;
      patch.set.location = { longitude, latitude };
      changedFields.push("location");
    }
    if (input.imageUrl === null) {
      patch.unset.push("imageUrl");
      changedFields.push("imageUrl");
    } else if (input.imageUrl !== undefined) {
      patch.set.imageUrl = input.imageUrl;
      changedFields.push("imageUrl");
    }
    if (input.departmentIds !== undefined) {
      patch.set.departmentIds = [...input.departmentIds];
      changedFields.push("departmentIds");
    }
    if (input.amenities !== undefined) {
      patch.set.amenities = [...input.amenities];
      changedFields.push("amenities");
    }

    const updated = await this.repository.update({
      clinicId: current.id,
      patch,
      audit: this.actorAudit(actor, {
        action: AUDIT_ACTIONS.updated,
        entityType: "Clinic",
        entityId: current.id,
        redactedSummary: `Clinic updated: ${changedFields.join(", ")}`,
      }),
    });
    if (!updated) {
      throw clinicUpdateConflict();
    }
    return toAdminClinicDto(updated);
  }

  async verifyClinic(
    actor: ClinicAdminActor,
    rawId: unknown,
    rawInput: unknown,
  ): Promise<AdminClinicDto> {
    const current = await this.loadById(rawId);
    const input = parseWithZod(clinicVerificationSchema, rawInput ?? {});
    if (current.verificationStatus === "verified") {
      throw clinicVerificationInvalidTransition();
    }

    const updated = await this.repository.setVerification({
      clinicId: current.id,
      expectedStatus: current.verificationStatus,
      nextStatus: "verified",
      verifiedAt: this.now(),
      verifiedBy: actor.actorId,
      audit: this.actorAudit(actor, {
        action: AUDIT_ACTIONS.verified,
        entityType: "Clinic",
        entityId: current.id,
        redactedSummary:
          `Clinic verification approved: ${current.name}` +
          (input.reason !== undefined ? `; reason: ${input.reason}` : ""),
      }),
    });
    if (!updated) {
      throw clinicVerificationConflict();
    }
    return toAdminClinicDto(updated);
  }

  async unverifyClinic(
    actor: ClinicAdminActor,
    rawId: unknown,
    rawInput: unknown,
  ): Promise<AdminClinicDto> {
    const current = await this.loadById(rawId);
    const input = parseWithZod(clinicVerificationSchema, rawInput ?? {});
    if (current.verificationStatus !== "verified") {
      throw clinicVerificationInvalidTransition();
    }

    const updated = await this.repository.setVerification({
      clinicId: current.id,
      expectedStatus: current.verificationStatus,
      nextStatus: "pending",
      audit: this.actorAudit(actor, {
        action: AUDIT_ACTIONS.unverified,
        entityType: "Clinic",
        entityId: current.id,
        redactedSummary:
          `Clinic verification revoked: ${current.name}` +
          (input.reason !== undefined ? `; reason: ${input.reason}` : ""),
      }),
    });
    if (!updated) {
      throw clinicVerificationConflict();
    }
    return toAdminClinicDto(updated);
  }
}
