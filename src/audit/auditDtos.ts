import type {
  AuditActorType,
  UserRole,
} from "../models/shared/enums.js";
import type { AuditLogRecord } from "./auditRepository.js";

export interface AuditLogDto {
  id: string;
  actorType: AuditActorType;
  actorId?: string;
  actorRole?: UserRole;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt: string;
}

export function toAuditLogDto(record: AuditLogRecord): AuditLogDto {
  return {
    id: record.id,
    actorType: record.actorType,
    ...(record.actorId !== undefined ? { actorId: record.actorId } : {}),
    ...(record.actorRole !== undefined
      ? { actorRole: record.actorRole }
      : {}),
    action: record.action,
    entityType: record.entityType,
    entityId: record.entityId,
    summary: record.redactedSummary,
    createdAt: record.createdAt.toISOString(),
  };
}
