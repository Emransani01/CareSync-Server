import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type {
  DepartmentRecord,
  DepartmentRepository,
  ListDepartmentsQuery,
} from "../../src/departments/departmentRepository.js";

function duplicateKeyError(field: string): Error & { code: number } {
  return Object.assign(new Error(`Synthetic duplicate ${field}`), {
    code: 11000,
    keyValue: { [field]: "duplicate" },
  });
}

function includesText(value: string | undefined, query: string): boolean {
  return (value ?? "").toLowerCase().includes(query.toLowerCase());
}

/**
 * In-memory implementation of the admin department persistence boundary.
 * Mutations record their audit entries so tests can assert atomic intent.
 */
export class InMemoryDepartmentRepository implements DepartmentRepository {
  private readonly departments = new Map<string, DepartmentRecord>();
  private readonly now: () => Date;

  public readonly audits: AuditLogInput[] = [];

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  addDepartment(input: {
    id?: string;
    name: string;
    slug: string;
    description?: string;
    icon?: string;
    isActive?: boolean;
    createdAt?: Date;
  }): DepartmentRecord {
    const timestamp = input.createdAt ?? this.now();
    const record: DepartmentRecord = {
      id: input.id ?? new Types.ObjectId().toHexString(),
      name: input.name,
      slug: input.slug,
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
      ...(input.icon !== undefined ? { icon: input.icon } : {}),
      isActive: input.isActive ?? true,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.departments.set(record.id, record);
    return { ...record };
  }

  async list(query: ListDepartmentsQuery) {
    const filtered = [...this.departments.values()]
      .filter((department) => {
        if (
          query.isActive !== undefined &&
          department.isActive !== query.isActive
        ) {
          return false;
        }
        if (!query.q) {
          return true;
        }
        return (
          includesText(department.name, query.q) ||
          includesText(department.slug, query.q) ||
          includesText(department.description, query.q)
        );
      })
      .sort(
        (left, right) =>
          left.name.localeCompare(right.name) ||
          left.id.localeCompare(right.id),
      );
    return {
      items: filtered
        .slice(query.skip, query.skip + query.limit)
        .map((department) => ({ ...department })),
      totalItems: filtered.length,
    };
  }

  async findById(departmentId: string): Promise<DepartmentRecord | null> {
    const record = this.departments.get(departmentId.toLowerCase());
    return record ? { ...record } : null;
  }

  async findByName(name: string): Promise<DepartmentRecord | null> {
    const normalized = name.trim().toLowerCase();
    for (const record of this.departments.values()) {
      if (record.name.toLowerCase() === normalized) {
        return { ...record };
      }
    }
    return null;
  }

  async findBySlug(slug: string): Promise<DepartmentRecord | null> {
    const normalized = slug.trim().toLowerCase();
    for (const record of this.departments.values()) {
      if (record.slug === normalized) {
        return { ...record };
      }
    }
    return null;
  }

  async create(command: Parameters<DepartmentRepository["create"]>[0]) {
    if (await this.findByName(command.name)) {
      throw duplicateKeyError("name");
    }
    if (await this.findBySlug(command.slug)) {
      throw duplicateKeyError("slug");
    }
    const timestamp = this.now();
    const record: DepartmentRecord = {
      id: new Types.ObjectId().toHexString(),
      name: command.name,
      slug: command.slug,
      ...(command.description !== undefined
        ? { description: command.description }
        : {}),
      ...(command.icon !== undefined ? { icon: command.icon } : {}),
      isActive: true,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.departments.set(record.id, record);
    this.audits.push({ ...command.audit, entityId: record.id });
    return { ...record };
  }

  async update(command: Parameters<DepartmentRepository["update"]>[0]) {
    const record = this.departments.get(command.departmentId);
    if (!record) {
      return null;
    }
    if (
      command.patch.set.name !== undefined &&
      command.patch.set.name.toLowerCase() !== record.name.toLowerCase()
    ) {
      const byName = await this.findByName(command.patch.set.name);
      if (byName && byName.id !== record.id) {
        throw duplicateKeyError("name");
      }
    }
    if (
      command.patch.set.slug !== undefined &&
      command.patch.set.slug !== record.slug
    ) {
      const bySlug = await this.findBySlug(command.patch.set.slug);
      if (bySlug && bySlug.id !== record.id) {
        throw duplicateKeyError("slug");
      }
    }
    Object.assign(record, command.patch.set);
    for (const field of command.patch.unset) {
      delete record[field];
    }
    record.updatedAt = this.now();
    this.audits.push({ ...command.audit });
    return { ...record };
  }

  async setActive(command: Parameters<DepartmentRepository["setActive"]>[0]) {
    const record = this.departments.get(command.departmentId);
    if (!record || record.isActive !== command.expectedIsActive) {
      return null;
    }
    record.isActive = command.nextIsActive;
    record.updatedAt = this.now();
    this.audits.push({ ...command.audit });
    return { ...record };
  }
}
