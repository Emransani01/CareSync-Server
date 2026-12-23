import type { AuditLogInput } from "../operators/operatorRepository.js";

export interface DepartmentRecord {
  id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListDepartmentsQuery {
  q?: string;
  isActive?: boolean;
  skip: number;
  limit: number;
}

export interface PaginatedDepartmentRecords {
  items: DepartmentRecord[];
  totalItems: number;
}

export interface CreateDepartmentCommand {
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  /** entityId is filled with the generated department id by the repository. */
  audit: Omit<AuditLogInput, "entityId">;
}

export interface DepartmentUpdatePatch {
  set: {
    name?: string;
    slug?: string;
    description?: string;
    icon?: string;
  };
  unset: ("description" | "icon")[];
}

export interface UpdateDepartmentCommand {
  departmentId: string;
  patch: DepartmentUpdatePatch;
  audit: AuditLogInput;
}

export interface SetDepartmentStatusCommand {
  departmentId: string;
  expectedIsActive: boolean;
  nextIsActive: boolean;
  audit: AuditLogInput;
}

/**
 * Persistence boundary for admin department management. Mutations must append
 * their audit entry atomically with the change. Tests use an in-memory
 * implementation; production wiring uses the Mongoose implementation.
 */
export interface DepartmentRepository {
  list(query: ListDepartmentsQuery): Promise<PaginatedDepartmentRecords>;
  findById(departmentId: string): Promise<DepartmentRecord | null>;
  /** Case-insensitive exact name lookup matching the unique index collation. */
  findByName(name: string): Promise<DepartmentRecord | null>;
  findBySlug(slug: string): Promise<DepartmentRecord | null>;

  create(command: CreateDepartmentCommand): Promise<DepartmentRecord>;
  update(command: UpdateDepartmentCommand): Promise<DepartmentRecord | null>;
  setActive(command: SetDepartmentStatusCommand): Promise<DepartmentRecord | null>;
}
