import { createHash } from "node:crypto";

import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { PrivateStorageProvider } from "../documents/privateStorageProvider.js";
import { operatorProfileNotFound } from "../operators/operatorErrors.js";
import type { OperatorRepository } from "../operators/operatorRepository.js";
import { logger } from "../utils/logger.js";
import {
  buildPaginationMetadata,
  computeSkip,
} from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  verificationDocumentCreateSchema,
  verificationDocumentIdParamSchema,
  verificationDocumentListQuerySchema,
  VERIFICATION_DOCUMENT_MAX_BYTES,
  type VerificationDocumentCreateInput,
} from "../validation/verificationDocument.schemas.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import {
  toVerificationDocumentDto,
  type VerificationDocumentDto,
} from "./verificationDocumentDtos.js";
import {
  verificationDocumentInUse,
  verificationDocumentNotFound,
  verificationDocumentStorageUnavailable,
  verificationDocumentUploadRejected,
} from "./verificationDocumentErrors.js";
import type {
  VerificationDocumentRecord,
  VerificationDocumentRepository,
} from "./verificationDocumentRepository.js";

export interface VerificationDocumentServiceDependencies {
  repository: VerificationDocumentRepository;
  storage: PrivateStorageProvider;
  operators: Pick<OperatorRepository, "findProfileByUserId">;
  now?: () => Date;
}

export interface VerificationDocumentAdminActor {
  actorId: string;
  actorRole: "admin";
}

export interface VerificationDocumentListResult {
  items: VerificationDocumentDto[];
  pagination: PaginationMetadata;
}

export interface VerificationDocumentDownload {
  bytes: Buffer;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
}

const AUDIT_ACTIONS = {
  uploaded: "verification_document.uploaded",
  deleted: "verification_document.deleted",
  inspected: "verification_document.inspected",
  downloaded: "verification_document.downloaded",
  listed: "verification_document.listed",
} as const;

export class VerificationDocumentService {
  private readonly repository: VerificationDocumentRepository;
  private readonly storage: PrivateStorageProvider;
  private readonly operators: VerificationDocumentServiceDependencies["operators"];
  private readonly now: () => Date;

  constructor(dependencies: VerificationDocumentServiceDependencies) {
    this.repository = dependencies.repository;
    this.storage = dependencies.storage;
    this.operators = dependencies.operators;
    this.now = dependencies.now ?? (() => new Date());
  }

  private decodeContent(contentBase64: string): Buffer {
    const bytes = Buffer.from(contentBase64, "base64");
    if (bytes.length === 0) {
      throw verificationDocumentUploadRejected(
        "contentBase64",
        "Document content must not be empty.",
      );
    }
    if (bytes.length > VERIFICATION_DOCUMENT_MAX_BYTES) {
      throw verificationDocumentUploadRejected(
        "contentBase64",
        "Document exceeds the maximum upload size.",
      );
    }
    if (bytes.toString("base64") !== contentBase64) {
      throw verificationDocumentUploadRejected(
        "contentBase64",
        "contentBase64 must be canonical base64.",
      );
    }
    return bytes;
  }

  private assertContentMatchesMimeType(
    bytes: Buffer,
    mimeType: VerificationDocumentCreateInput["mimeType"],
  ): void {
    const matches = (() => {
      switch (mimeType) {
        case "application/pdf":
          return (
            bytes.length >= 5 &&
            bytes.subarray(0, 5).toString("ascii") === "%PDF-"
          );
        case "image/jpeg":
          return (
            bytes.length >= 3 &&
            bytes[0] === 0xff &&
            bytes[1] === 0xd8 &&
            bytes[2] === 0xff
          );
        case "image/png":
          return (
            bytes.length >= 8 &&
            bytes
              .subarray(0, 8)
              .equals(
                Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
              )
          );
        case "image/webp":
          return (
            bytes.length >= 12 &&
            bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
            bytes.subarray(8, 12).toString("ascii") === "WEBP"
          );
        default:
          return false;
      }
    })();
    if (!matches) {
      throw verificationDocumentUploadRejected(
        "contentBase64",
        "File content does not match the declared mimeType.",
      );
    }
  }

  private async findActiveOwnDocument(
    operatorId: string,
    rawDocumentId: unknown,
  ): Promise<VerificationDocumentRecord> {
    const documentId = parseWithZod(
      verificationDocumentIdParamSchema,
      rawDocumentId,
    ).toLowerCase();
    const document = await this.repository.findDocumentById(documentId);
    if (
      !document ||
      document.operatorId !== operatorId ||
      document.deletedAt !== undefined
    ) {
      throw verificationDocumentNotFound();
    }
    return document;
  }

  private async findActiveDocument(
    rawDocumentId: unknown,
  ): Promise<VerificationDocumentRecord> {
    const documentId = parseWithZod(
      verificationDocumentIdParamSchema,
      rawDocumentId,
    ).toLowerCase();
    const document = await this.repository.findDocumentById(documentId);
    if (!document || document.deletedAt !== undefined) {
      throw verificationDocumentNotFound();
    }
    return document;
  }

  async uploadOwnDocument(
    operatorId: string,
    rawInput: unknown,
  ): Promise<VerificationDocumentDto> {
    const input: VerificationDocumentCreateInput = parseWithZod(
      verificationDocumentCreateSchema,
      rawInput,
    );
    const profile = await this.operators.findProfileByUserId(operatorId);
    if (!profile) {
      throw operatorProfileNotFound();
    }

    const bytes = this.decodeContent(input.contentBase64);
    this.assertContentMatchesMimeType(bytes, input.mimeType);

    let storageKey: string;
    try {
      const stored = await this.storage.putObject({
        bytes,
        mimeType: input.mimeType,
      });
      storageKey = stored.key;
    } catch (error) {
      logger.warn("Private verification document storage write failed", {
        provider: this.storage.providerName,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw verificationDocumentStorageUnavailable();
    }

    try {
      const record = await this.repository.createDocument({
        operatorId,
        uploadedBy: operatorId,
        documentType: input.documentType,
        title: input.title,
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        storageProvider: this.storage.providerName,
        storageKey,
        mimeType: input.mimeType,
        sizeBytes: bytes.length,
        checksumSha256: createHash("sha256").update(bytes).digest("hex"),
        fileName: input.fileName,
        now: this.now(),
        audit: {
          actorType: "user",
          actorId: operatorId,
          actorRole: "operator",
          action: AUDIT_ACTIONS.uploaded,
          entityType: "VerificationDocument",
          redactedSummary: buildAuditSummary(
            "Verification document uploaded",
            {
              documentType: input.documentType,
              mimeType: input.mimeType,
              sizeBytes: bytes.length,
            },
          ),
        },
      });
      return toVerificationDocumentDto(record);
    } catch (error) {
      try {
        await this.storage.deleteObject(storageKey);
      } catch {
        logger.warn("Failed to clean up orphaned verification document object", {
          provider: this.storage.providerName,
        });
      }
      throw error;
    }
  }

  async listOwnDocuments(
    operatorId: string,
    rawQuery: unknown,
  ): Promise<VerificationDocumentListResult> {
    const query = parseWithZod(
      verificationDocumentListQuerySchema,
      rawQuery ?? {},
    );
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listDocumentsByOperator({
      operatorId,
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toVerificationDocumentDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async getOwnDocument(
    operatorId: string,
    rawDocumentId: unknown,
  ): Promise<VerificationDocumentDto> {
    return toVerificationDocumentDto(
      await this.findActiveOwnDocument(operatorId, rawDocumentId),
    );
  }

  async deleteOwnDocument(
    operatorId: string,
    rawDocumentId: unknown,
  ): Promise<VerificationDocumentDto> {
    const existing = await this.findActiveOwnDocument(
      operatorId,
      rawDocumentId,
    );
    const references = await this.repository.countProfileReferences(
      existing.id,
    );
    if (references > 0) {
      throw verificationDocumentInUse();
    }

    const deleted = await this.repository.softDeleteDocument({
      documentId: existing.id,
      operatorId,
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: operatorId,
        actorRole: "operator",
        action: AUDIT_ACTIONS.deleted,
        entityType: "VerificationDocument",
        redactedSummary: buildAuditSummary("Verification document deleted", {
          documentType: existing.documentType,
        }),
      },
    });
    if (!deleted) {
      throw verificationDocumentNotFound();
    }
    return toVerificationDocumentDto(deleted);
  }

  async listOperatorDocuments(
    actor: VerificationDocumentAdminActor,
    rawOperatorId: unknown,
    rawQuery: unknown,
  ): Promise<VerificationDocumentListResult> {
    const operatorId = parseWithZod(
      verificationDocumentIdParamSchema,
      rawOperatorId,
    ).toLowerCase();
    const query = parseWithZod(
      verificationDocumentListQuerySchema,
      rawQuery ?? {},
    );
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listDocumentsByOperator({
      operatorId,
      skip,
      limit: query.limit,
    });
    // Metadata-only audit: never document contents, base64, or storage keys.
    await this.repository.appendAudit({
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: AUDIT_ACTIONS.listed,
      entityType: "OperatorProfile",
      entityId: operatorId,
      redactedSummary: buildAuditSummary(
        "Operator verification documents listed",
        { count: result.items.length },
      ),
    });
    return {
      items: result.items.map(toVerificationDocumentDto),
      pagination: buildPaginationMetadata(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async inspectDocument(
    actor: VerificationDocumentAdminActor,
    rawDocumentId: unknown,
  ): Promise<VerificationDocumentDto> {
    const document = await this.findActiveDocument(rawDocumentId);
    await this.repository.appendAudit({
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: AUDIT_ACTIONS.inspected,
      entityType: "VerificationDocument",
      entityId: document.id,
      redactedSummary: buildAuditSummary(
        "Verification document inspected",
        {
          documentType: document.documentType,
          mimeType: document.mimeType,
          sizeBytes: document.sizeBytes,
        },
      ),
    });
    return toVerificationDocumentDto(document);
  }

  async downloadDocument(
    actor: VerificationDocumentAdminActor,
    rawDocumentId: unknown,
  ): Promise<VerificationDocumentDownload> {
    const document = await this.findActiveDocument(rawDocumentId);

    let object: Awaited<ReturnType<PrivateStorageProvider["getObject"]>>;
    try {
      object = await this.storage.getObject(document.storageKey);
    } catch (error) {
      logger.warn("Private verification document storage read failed", {
        provider: this.storage.providerName,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw verificationDocumentStorageUnavailable();
    }
    if (!object) {
      throw verificationDocumentStorageUnavailable();
    }

    await this.repository.appendAudit({
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: AUDIT_ACTIONS.downloaded,
      entityType: "VerificationDocument",
      entityId: document.id,
      redactedSummary: buildAuditSummary(
        "Verification document downloaded",
        {
          documentType: document.documentType,
          mimeType: document.mimeType,
          sizeBytes: document.sizeBytes,
        },
      ),
    });

    return {
      bytes: object.bytes,
      mimeType: document.mimeType,
      fileName: document.fileName ?? "verification-document",
      sizeBytes: document.sizeBytes,
    };
  }
}
