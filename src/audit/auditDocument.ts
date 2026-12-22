import { Types } from "mongoose";

import type { AuditLogInput } from "../operators/operatorRepository.js";
import { redactAuditText } from "./auditRedaction.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function optionalObjectId(value: string | undefined): Types.ObjectId | undefined {
  return value !== undefined && OBJECT_ID_HEX_PATTERN.test(value)
    ? new Types.ObjectId(value)
    : undefined;
}

/**
 * Builds a sanitized Mongoose audit document from a repository command. The
 * summary is always passed through `redactAuditText` so secret-looking values
 * cannot be persisted even if a caller forgot to redact.
 */
export function toAuditLogDocument(audit: AuditLogInput) {
  const actorId = optionalObjectId(audit.actorId);
  return {
    actorType: audit.actorType,
    ...(actorId !== undefined ? { actorId } : {}),
    ...(audit.actorRole !== undefined ? { actorRole: audit.actorRole } : {}),
    action: audit.action,
    entityType: audit.entityType,
    entityId: new Types.ObjectId(audit.entityId),
    redactedSummary: redactAuditText(audit.redactedSummary).slice(0, 2000),
  };
}
