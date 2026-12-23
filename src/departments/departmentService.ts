import type { AuditLogInput } from "../operators/operatorRepository.js";
import { computeSkip, buildPaginationMetadata } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  departmentCreateSchema,
  departmentIdParamSchema,
  departmentListQuerySchema,
  departmentStatusSchema,
  departmentUpdateSchema,
  type DepartmentCreateInput,
  type DepartmentListQuery,
  type DepartmentUpdateInput,
} from "../validation/department.schemas.js";
import {
  departmentNameAlreadyExists,
  departmentNotFound,
  departmentSlugAlreadyExists,
  departmentStatusConflict,
  departmentStatusInvalidTransition,
  invalidDepartmentField,
} from "./departmentErrors.js";
import {
  toDepartmentAdminDto,
  type DepartmentAdminDto,
  type DepartmentAdminListResult,
} from "./departmentDtos.js";
import type {
  DepartmentRecord,
  DepartmentRepository,
  DepartmentUpdatePatch,
} from "./departmentRepository.js";
import { slugifyDepartmentName } from "./departmentSlug.js";

export interface DepartmentAdminActor {
  actorId: string;
  actorRole: "admin";
}

export interface DepartmentAdminServiceDependencies {
  repository: DepartmentRepository;
  now?: () => Date;
}

const AUDIT_ACTIONS = {
  created: "department.created",
  updated: "department.updated",
  activated: "department.activated",
  deactivated: "department.deactivated",
} as const;

export class DepartmentAdminService {
  private readonly repository: DepartmentRepository;
  private readonly now: () => Date;

  constructor(dependencies: DepartmentAdminServiceDependencies) {
    this.repository = dependencies.repository;
    this.now = dependencies.now ?? (() => new Date());
  }

  private actorAudit(
    actor: DepartmentAdminActor,
    input: Omit<AuditLogInput, "actorType" | "actorId" | "actorRole">,
  ): AuditLogInput {
    return {
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      ...input,
    };
  }

  private async loadById(rawId: unknown): Promise<DepartmentRecord> {
    const id = parseWithZod(departmentIdParamSchema, rawId).toLowerCase();
    const department = await this.repository.findById(id);
    if (!department) {
      throw departmentNotFound();
    }
    return department;
  }

  async listDepartments(rawQuery: unknown): Promise<DepartmentAdminListResult> {
    const query: DepartmentListQuery = parseWithZod(
      departmentListQuerySchema,
      rawQuery,
    );
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.list({
      ...(query.q !== undefined ? { q: query.q } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toDepartmentAdminDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async getDepartment(rawId: unknown): Promise<DepartmentAdminDto> {
    return toDepartmentAdminDto(await this.loadById(rawId));
  }

  async createDepartment(
    actor: DepartmentAdminActor,
    rawInput: unknown,
  ): Promise<DepartmentAdminDto> {
    const input: DepartmentCreateInput = parseWithZod(
      departmentCreateSchema,
      rawInput,
    );
    const slug = input.slug ?? slugifyDepartmentName(input.name);
    if (slug.length === 0) {
      throw invalidDepartmentField(
        "slug",
        "A slug could not be derived from the name; provide one explicitly.",
      );
    }

    if (await this.repository.findByName(input.name)) {
      throw departmentNameAlreadyExists();
    }
    if (await this.repository.findBySlug(slug)) {
      throw departmentSlugAlreadyExists();
    }

    const created = await this.repository.create({
      name: input.name,
      slug,
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
      ...(input.icon !== undefined ? { icon: input.icon } : {}),
      audit: {
        actorType: "user",
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        action: AUDIT_ACTIONS.created,
        entityType: "Department",
        redactedSummary: `Department created: ${input.name} (${slug})`,
      },
    });
    return toDepartmentAdminDto(created);
  }

  async updateDepartment(
    actor: DepartmentAdminActor,
    rawId: unknown,
    rawInput: unknown,
  ): Promise<DepartmentAdminDto> {
    const current = await this.loadById(rawId);
    const input: DepartmentUpdateInput = parseWithZod(
      departmentUpdateSchema,
      rawInput,
    );

    if (input.name !== undefined && input.name !== current.name) {
      const byName = await this.repository.findByName(input.name);
      if (byName && byName.id !== current.id) {
        throw departmentNameAlreadyExists();
      }
    }
    if (input.slug !== undefined && input.slug !== current.slug) {
      const bySlug = await this.repository.findBySlug(input.slug);
      if (bySlug && bySlug.id !== current.id) {
        throw departmentSlugAlreadyExists();
      }
    }

    const patch: DepartmentUpdatePatch = { set: {}, unset: [] };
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
    if (input.icon === null) {
      patch.unset.push("icon");
      changedFields.push("icon");
    } else if (input.icon !== undefined) {
      patch.set.icon = input.icon;
      changedFields.push("icon");
    }

    const updated = await this.repository.update({
      departmentId: current.id,
      patch,
      audit: this.actorAudit(actor, {
        action: AUDIT_ACTIONS.updated,
        entityType: "Department",
        entityId: current.id,
        redactedSummary: `Department updated: ${changedFields.join(", ")}`,
      }),
    });
    if (!updated) {
      throw departmentNotFound();
    }
    return toDepartmentAdminDto(updated);
  }

  private async setActive(
    actor: DepartmentAdminActor,
    rawId: unknown,
    rawInput: unknown,
    nextIsActive: boolean,
  ): Promise<DepartmentAdminDto> {
    const current = await this.loadById(rawId);
    const input = parseWithZod(departmentStatusSchema, rawInput ?? {});
    if (current.isActive === nextIsActive) {
      throw departmentStatusInvalidTransition();
    }

    const action = nextIsActive
      ? AUDIT_ACTIONS.activated
      : AUDIT_ACTIONS.deactivated;
    const summary =
      `${nextIsActive ? "Department activated" : "Department deactivated"}: ${current.name}` +
      (input.reason !== undefined ? `; reason: ${input.reason}` : "");

    const updated = await this.repository.setActive({
      departmentId: current.id,
      expectedIsActive: current.isActive,
      nextIsActive,
      audit: this.actorAudit(actor, {
        action,
        entityType: "Department",
        entityId: current.id,
        redactedSummary: summary,
      }),
    });
    if (!updated) {
      throw departmentStatusConflict();
    }
    return toDepartmentAdminDto(updated);
  }

  async activateDepartment(
    actor: DepartmentAdminActor,
    rawId: unknown,
    rawInput: unknown,
  ): Promise<DepartmentAdminDto> {
    return this.setActive(actor, rawId, rawInput, true);
  }

  async deactivateDepartment(
    actor: DepartmentAdminActor,
    rawId: unknown,
    rawInput: unknown,
  ): Promise<DepartmentAdminDto> {
    return this.setActive(actor, rawId, rawInput, false);
  }
}
