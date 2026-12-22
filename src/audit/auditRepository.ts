import type {
  AuditActorType,
  UserRole,
} from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export interface AuditLogRecord {
  id: string;
  actorType: AuditActorType;
  actorId?: string;
  actorRole?: UserRole;
  action: string;
  entityType: string;
  entityId: string;
  redactedSummary: string;
  createdAt: Date;
}

export interface ListAuditLogsQuery {
  action?: string;
  entityType?: string;
  entityId?: string;
  actorId?: string;
  skip: number;
  limit: number;
}

export interface PaginatedAuditLogs {
  items: AuditLogRecord[];
  totalItems: number;
}

export interface AuditLogRepository {
  append(audit: AuditLogInput): Promise<AuditLogRecord>;
  findById(auditId: string): Promise<AuditLogRecord | null>;
  list(query: ListAuditLogsQuery): Promise<PaginatedAuditLogs>;
}
