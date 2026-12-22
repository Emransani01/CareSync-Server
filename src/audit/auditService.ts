import { buildAuditSummary, redactAuditText } from "./auditRedaction.js";
import { auditLogNotFound } from "./auditErrors.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import { computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  auditLogCorrectionSchema,
  auditLogIdParamSchema,
  auditLogListQuerySchema,
} from "../validation/audit.schemas.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";
import { toAuditLogDto, type AuditLogDto } from "./auditDtos.js";
import type { AuditLogRepository } from "./auditRepository.js";

export interface AuditLogServiceDependencies {
  repository: AuditLogRepository;
  now?: () => Date;
}

export interface AuditLogListResult {
  items: AuditLogDto[];
  pagination: PaginationMetadata;
}

export interface AuditActor {
  actorId: string;
  actorRole: "admin";
}

/**
 * Generic append operation for internal services and tests. The persisted
 * summary is always passed through redaction; there is no update or delete.
 */
export async function appendAuditEvent(
  repository: AuditLogRepository,
  audit: AuditLogInput,
): Promise<AuditLogDto> {
  const created = await repository.append({
    ...audit,
    redactedSummary: redactAuditText(audit.redactedSummary).slice(0, 2000),
  });
  return toAuditLogDto(created);
}

function buildPagination(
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

/**
 * Append-only audit history service. There is intentionally no update or
 * delete operation. Corrections are recorded as new audit events that point
 * to the original event id.
 */
export class AuditLogService {
  private readonly repository: AuditLogRepository;
  private readonly now: () => Date;

  constructor(dependencies: AuditLogServiceDependencies) {
    this.repository = dependencies.repository;
    this.now = dependencies.now ?? (() => new Date());
  }

  async listAuditLogs(rawQuery: unknown): Promise<AuditLogListResult> {
    const query = parseWithZod(auditLogListQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.list({
      ...(query.action !== undefined ? { action: query.action } : {}),
      ...(query.entityType !== undefined
        ? { entityType: query.entityType }
        : {}),
      ...(query.entityId !== undefined
        ? { entityId: query.entityId.toLowerCase() }
        : {}),
      ...(query.actorId !== undefined
        ? { actorId: query.actorId.toLowerCase() }
        : {}),
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toAuditLogDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async getAuditLog(rawAuditId: unknown): Promise<AuditLogDto> {
    const auditId = parseWithZod(
      auditLogIdParamSchema,
      rawAuditId,
    ).toLowerCase();
    const record = await this.repository.findById(auditId);
    if (!record) {
      throw auditLogNotFound();
    }
    return toAuditLogDto(record);
  }

  async appendCorrection(
    actor: AuditActor,
    rawAuditId: unknown,
    rawInput: unknown,
  ): Promise<AuditLogDto> {
    const auditId = parseWithZod(
      auditLogIdParamSchema,
      rawAuditId,
    ).toLowerCase();
    const input = parseWithZod(auditLogCorrectionSchema, rawInput);
    const original = await this.repository.findById(auditId);
    if (!original) {
      throw auditLogNotFound();
    }
    const created = await appendAuditEvent(this.repository, {
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: "audit.correction_recorded",
      entityType: "AuditLog",
      entityId: original.id,
      redactedSummary: buildAuditSummary("Audit correction recorded", {
        originalAction: original.action,
        originalEntityType: original.entityType,
        originalEntityId: original.entityId,
        reason: redactAuditText(input.reason).slice(0, 500),
      }),
    });
    return created;
  }
}
