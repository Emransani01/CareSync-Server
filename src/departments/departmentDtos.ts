import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import type { DepartmentRecord } from "./departmentRepository.js";

export interface DepartmentAdminDto {
  id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface DepartmentAdminListResult {
  items: DepartmentAdminDto[];
  pagination: PaginationMetadata;
}

export function toDepartmentAdminDto(
  record: DepartmentRecord,
): DepartmentAdminDto {
  return {
    id: record.id,
    name: record.name,
    slug: record.slug,
    ...(record.description !== undefined
      ? { description: record.description }
      : {}),
    ...(record.icon !== undefined ? { icon: record.icon } : {}),
    isActive: record.isActive,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
