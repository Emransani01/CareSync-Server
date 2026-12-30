import { AppError } from "../utils/appError.js";
import { parseWithZod } from "../utils/validation.js";
import type { ZodType } from "zod";

import {
  clinicListQuerySchema,
  clinicSlugParamSchema,
  departmentListQuerySchema,
  departmentSlugParamSchema,
  operatorIdParamSchema,
  operatorListQuerySchema,
  type DepartmentListQuery,
  type OperatorListQuery,
} from "../validation/discovery.schemas.js";
import {
  toClinicDetailDto,
  toClinicListItemDto,
  toDepartmentDetailDto,
  toDepartmentListItemDto,
  toOperatorDetailDto,
  toOperatorListItemDto,
  type DiscoveryListResult,
  type PaginationMetadata,
  type PublicClinicDetailDto,
  type PublicClinicListItemDto,
  type PublicDepartmentDetailDto,
  type PublicDepartmentListItemDto,
  type PublicBmdcConfirmationDto,
  type PublicOperatorDetailDto,
  type PublicOperatorListItemDto,
} from "./discoveryDtos.js";
import type {
  ClinicPublicRecord,
  DepartmentPublicRecord,
  DoctorPublicRecord,
  DiscoveryRepository,
  OperatorPublicRecord,
} from "./discoveryRepository.js";

export interface DiscoveryServiceDependencies {
  repository: DiscoveryRepository;
}

export type DiscoveryIdentifier =
  | { kind: "id"; value: string }
  | { kind: "slug"; value: string };

function notFound(): AppError {
  return new AppError(
    404,
    "RESOURCE_NOT_FOUND",
    "The requested resource was not found.",
  );
}

function computeSkip(page: number, limit: number): number {
  const skip = (page - 1) * limit;
  if (!Number.isSafeInteger(skip) || skip < 0) {
    throw new AppError(400, "VALIDATION_ERROR", "Request validation failed.", [
      {
        path: "page",
        code: "custom",
        message: "page is too large.",
      },
    ]);
  }
  return skip;
}

export function buildPagination(
  page: number,
  limit: number,
  totalItems: number,
): PaginationMetadata {
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

function mapOperatorPage(
  records: OperatorPublicRecord[],
  totalItems: number,
  query: OperatorListQuery,
): DiscoveryListResult<PublicOperatorListItemDto> {
  return {
    items: records.map(toOperatorListItemDto),
    pagination: buildPagination(query.page, query.limit, totalItems),
  };
}

function parseIdOrSlug(
  raw: unknown,
  slugSchema: ZodType<string>,
): DiscoveryIdentifier {
  const idResult = operatorIdParamSchema.safeParse(raw);
  if (idResult.success) {
    return { kind: "id", value: idResult.data };
  }
  return { kind: "slug", value: parseWithZod(slugSchema, raw) };
}

export class DiscoveryService {
  private readonly repository: DiscoveryRepository;

  constructor(dependencies: DiscoveryServiceDependencies) {
    this.repository = dependencies.repository;
  }

  async listOperators(
    rawQuery: unknown,
  ): Promise<DiscoveryListResult<PublicOperatorListItemDto>> {
    const query = parseWithZod(operatorListQuerySchema, rawQuery);
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listOperators({
      ...(query.q !== undefined ? { q: query.q } : {}),
      ...(query.departmentId !== undefined
        ? { departmentId: query.departmentId }
        : {}),
      ...(query.minFee !== undefined ? { minFeePoisha: query.minFee } : {}),
      ...(query.maxFee !== undefined ? { maxFeePoisha: query.maxFee } : {}),
      ...(query.city !== undefined ? { city: query.city } : {}),
      ...(query.division !== undefined ? { division: query.division } : {}),
      ...(query.district !== undefined ? { district: query.district } : {}),
      sortField: query.sort,
      sortDirection: query.order,
      skip,
      limit: query.limit,
    });
    return mapOperatorPage(result.items, result.totalItems, query);
  }

  async getOperator(rawId: unknown): Promise<PublicOperatorDetailDto> {
    const id = parseWithZod(operatorIdParamSchema, rawId);
    const record = await this.repository.findOperatorById(id);
    if (!record) {
      throw notFound();
    }
    return toOperatorDetailDto(record);
  }

  /**
   * Public-safe BM&DC evidence confirmation status. Pending, internally
   * reviewed, and unverified doctors are all reported as
   * `not_officially_confirmed`/404 (unverified doctors are indistinguishable
   * from missing ones). No registration number or evidence is exposed.
   */
  async getBmdcConfirmation(
    rawId: unknown,
  ): Promise<PublicBmdcConfirmationDto> {
    const id = parseWithZod(operatorIdParamSchema, rawId);
    const record = await this.repository.findOperatorById(id);
    if (!record) {
      throw notFound();
    }
    return {
      confirmationStatus:
        record.bmdcEvidenceConfirmed === true
          ? "officially_confirmed"
          : "not_officially_confirmed",
    };
  }

  async listClinics(
    rawQuery: unknown,
  ): Promise<DiscoveryListResult<PublicClinicListItemDto>> {
    const query = parseWithZod(clinicListQuerySchema, rawQuery);
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listClinics({
      ...(query.q !== undefined ? { q: query.q } : {}),
      ...(query.departmentId !== undefined
        ? { departmentId: query.departmentId }
        : {}),
      ...(query.city !== undefined ? { city: query.city } : {}),
      ...(query.division !== undefined ? { division: query.division } : {}),
      ...(query.district !== undefined ? { district: query.district } : {}),
      sortField: query.sort,
      sortDirection: query.order,
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toClinicListItemDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async getClinic(
    rawIdentifier: unknown,
  ): Promise<PublicClinicDetailDto> {
    const identifier = parseIdOrSlug(rawIdentifier, clinicSlugParamSchema);
    const record: ClinicPublicRecord | null =
      identifier.kind === "id"
        ? await this.repository.findClinicById(identifier.value)
        : await this.repository.findClinicBySlug(identifier.value);
    if (!record) {
      throw notFound();
    }
    return toClinicDetailDto(record);
  }

  async getDoctor(rawIdentifier: unknown): Promise<PublicOperatorDetailDto> {
    const id = parseWithZod(operatorIdParamSchema, rawIdentifier);
    const record = await this.repository.findDoctorById(id);
    if (!record) {
      throw notFound();
    }
    return toOperatorDetailDto(record);
  }

  async listDepartments(
    rawQuery: unknown,
  ): Promise<DiscoveryListResult<PublicDepartmentListItemDto>> {
    const query: DepartmentListQuery = parseWithZod(
      departmentListQuerySchema,
      rawQuery,
    );
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listDepartments({
      ...(query.q !== undefined ? { q: query.q } : {}),
      sortField: query.sort,
      sortDirection: query.order,
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toDepartmentListItemDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async getDepartment(
    rawIdentifier: unknown,
  ): Promise<PublicDepartmentDetailDto> {
    const identifier = parseIdOrSlug(rawIdentifier, departmentSlugParamSchema);
    const record: DepartmentPublicRecord | null =
      identifier.kind === "id"
        ? await this.repository.findDepartmentById(identifier.value)
        : await this.repository.findDepartmentBySlug(identifier.value);
    if (!record) {
      throw notFound();
    }
    return toDepartmentDetailDto(record);
  }
}
