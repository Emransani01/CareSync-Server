import { Types } from "mongoose";

import { redactAuditText } from "../../src/audit/auditRedaction.js";
import type {
  AuditLogRecord,
  AuditLogRepository,
  ListAuditLogsQuery,
  PaginatedAuditLogs,
} from "../../src/audit/auditRepository.js";
import type { AuditLogInput } from "../../src/operators/operatorRepository.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneRecord(record: AuditLogRecord): AuditLogRecord {
  return { ...record, createdAt: new Date(record.createdAt) };
}

/**
 * In-memory append-only audit repository for unit and HTTP tests. Mirrors the
 * Mongoose repository's redaction-on-write guarantee.
 */
export class InMemoryAuditLogRepository implements AuditLogRepository {
  public readonly records: AuditLogRecord[] = [];
  public failNextAppend = false;
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  async append(audit: AuditLogInput): Promise<AuditLogRecord> {
    if (this.failNextAppend) {
      this.failNextAppend = false;
      throw new Error("Synthetic audit append failure.");
    }
    const record: AuditLogRecord = {
      id: newId(),
      actorType: audit.actorType,
      ...(audit.actorId !== undefined ? { actorId: audit.actorId } : {}),
      ...(audit.actorRole !== undefined ? { actorRole: audit.actorRole } : {}),
      action: audit.action,
      entityType: audit.entityType,
      entityId: audit.entityId,
      redactedSummary: redactAuditText(audit.redactedSummary).slice(0, 2000),
      createdAt: new Date(this.now()),
    };
    this.records.push(record);
    return cloneRecord(record);
  }

  async findById(auditId: string): Promise<AuditLogRecord | null> {
    const record = this.records.find((entry) => entry.id === auditId);
    return record ? cloneRecord(record) : null;
  }

  async list(query: ListAuditLogsQuery): Promise<PaginatedAuditLogs> {
    const matching = this.records
      .filter((entry) => {
        if (query.action && entry.action !== query.action) return false;
        if (query.entityType && entry.entityType !== query.entityType) {
          return false;
        }
        if (query.entityId && entry.entityId !== query.entityId) return false;
        if (query.actorId && entry.actorId !== query.actorId) return false;
        return true;
      })
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      );
    return {
      items: matching
        .slice(query.skip, query.skip + query.limit)
        .map(cloneRecord),
      totalItems: matching.length,
    };
  }
}
