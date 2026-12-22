import { Types } from "mongoose";

import { AuditLog, type AuditLogDocument } from "../models/AuditLog.model.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";
import { toAuditLogDocument } from "./auditDocument.js";
import type {
  AuditLogRecord,
  AuditLogRepository,
  ListAuditLogsQuery,
  PaginatedAuditLogs,
} from "./auditRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toAuditLogRecord(document: AuditLogDocument): AuditLogRecord {
  return {
    id: document._id.toString(),
    actorType: document.actorType,
    ...(document.actorId !== undefined
      ? { actorId: document.actorId.toString() }
      : {}),
    ...(document.actorRole !== undefined
      ? { actorRole: document.actorRole }
      : {}),
    action: document.action,
    entityType: document.entityType,
    entityId: document.entityId.toString(),
    redactedSummary: document.redactedSummary,
    createdAt: document.createdAt,
  };
}

export function createMongooseAuditLogRepository(): AuditLogRepository {
  return {
    async append(audit: AuditLogInput): Promise<AuditLogRecord> {
      const [document] = await AuditLog.create([toAuditLogDocument(audit)]);
      if (!document) {
        throw new Error("Audit log creation returned no document.");
      }
      return toAuditLogRecord(document);
    },

    async findById(auditId) {
      if (!isObjectIdHex(auditId)) {
        return null;
      }
      const document = await AuditLog.findById(auditId).exec();
      return document ? toAuditLogRecord(document) : null;
    },

    async list(query: ListAuditLogsQuery): Promise<PaginatedAuditLogs> {
      const filter: Record<string, unknown> = {};
      if (query.action) filter.action = query.action;
      if (query.entityType) filter.entityType = query.entityType;
      if (query.entityId) filter.entityId = toObjectId(query.entityId);
      if (query.actorId) filter.actorId = toObjectId(query.actorId);
      const [items, totalItems] = await Promise.all([
        AuditLog.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        AuditLog.countDocuments(filter).exec(),
      ]);
      return {
        items: items.map(toAuditLogRecord),
        totalItems,
      };
    },
  };
}
