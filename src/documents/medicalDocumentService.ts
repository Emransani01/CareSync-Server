import { createHash } from "node:crypto";

import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { AppointmentRepository } from "../appointments/appointmentRepository.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import { logger } from "../utils/logger.js";
import { computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  medicalDocumentCreateSchema,
  medicalDocumentIdParamSchema,
  medicalDocumentListQuerySchema,
  MEDICAL_DOCUMENT_MAX_BYTES,
} from "../validation/medicalDocument.schemas.js";
import { toMedicalDocumentDto, type MedicalDocumentDto } from "./medicalDocumentDtos.js";
import {
  medicalDocumentNotFound,
  medicalDocumentStorageUnavailable,
  medicalDocumentUploadRejected,
} from "./medicalDocumentErrors.js";
import type {
  MedicalDocumentRecord,
  MedicalDocumentRepository,
} from "./medicalDocumentRepository.js";
import type { PrivateStorageProvider } from "./privateStorageProvider.js";

export interface MedicalDocumentServiceDependencies {
  repository: MedicalDocumentRepository;
  storage: PrivateStorageProvider;
  appointments: Pick<AppointmentRepository, "findAppointmentById">;
  now?: () => Date;
}

export type MedicalDocumentActorRole = "patient" | "operator";

export interface MedicalDocumentListResult {
  items: MedicalDocumentDto[];
  pagination: PaginationMetadata;
}

export interface MedicalDocumentDownload {
  bytes: Buffer;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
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

export class MedicalDocumentService {
  private readonly repository: MedicalDocumentRepository;
  private readonly storage: PrivateStorageProvider;
  private readonly appointments: Pick<
    AppointmentRepository,
    "findAppointmentById"
  >;
  private readonly now: () => Date;

  constructor(dependencies: MedicalDocumentServiceDependencies) {
    this.repository = dependencies.repository;
    this.storage = dependencies.storage;
    this.appointments = dependencies.appointments;
    this.now = dependencies.now ?? (() => new Date());
  }

  private decodeContent(contentBase64: string): Buffer {
    const bytes = Buffer.from(contentBase64, "base64");
    if (bytes.length === 0) {
      throw medicalDocumentUploadRejected(
        "contentBase64",
        "Document content must not be empty.",
      );
    }
    if (bytes.length > MEDICAL_DOCUMENT_MAX_BYTES) {
      throw medicalDocumentUploadRejected(
        "contentBase64",
        "Document exceeds the maximum upload size.",
      );
    }
    if (bytes.toString("base64") !== contentBase64) {
      throw medicalDocumentUploadRejected(
        "contentBase64",
        "contentBase64 must be canonical base64.",
      );
    }
    return bytes;
  }

  private assertContentMatchesMimeType(bytes: Buffer, mimeType: string): void {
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
              .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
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
      throw medicalDocumentUploadRejected(
        "contentBase64",
        "File content does not match the declared mimeType.",
      );
    }
  }

  async uploadDocument(
    patientId: string,
    rawInput: unknown,
  ): Promise<MedicalDocumentDto> {
    const input = parseWithZod(medicalDocumentCreateSchema, rawInput);
    const bytes = this.decodeContent(input.contentBase64);
    this.assertContentMatchesMimeType(bytes, input.mimeType);

    if (input.appointmentId !== undefined) {
      const appointment = await this.appointments.findAppointmentById(
        input.appointmentId.toLowerCase(),
      );
      if (!appointment || appointment.patientId !== patientId) {
        throw medicalDocumentNotFound();
      }
    }

    let storageKey: string;
    try {
      const stored = await this.storage.putObject({
        bytes,
        mimeType: input.mimeType,
      });
      storageKey = stored.key;
    } catch (error) {
      logger.warn("Private document storage write failed", {
        provider: this.storage.providerName,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw medicalDocumentStorageUnavailable();
    }

    const now = this.now();
    const checksumSha256 = createHash("sha256").update(bytes).digest("hex");

    try {
      const record = await this.repository.createDocument({
        patientId,
        ...(input.appointmentId !== undefined
          ? { appointmentId: input.appointmentId.toLowerCase() }
          : {}),
        uploadedBy: patientId,
        documentType: input.documentType,
        title: input.title,
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        storageProvider: this.storage.providerName,
        storageKey,
        mimeType: input.mimeType,
        sizeBytes: bytes.length,
        checksumSha256,
        fileName: input.fileName,
        now,
        audit: {
          actorType: "user",
          actorId: patientId,
          actorRole: "patient",
          action: "medical_document.uploaded",
          entityType: "MedicalDocument",
          redactedSummary: buildAuditSummary("Medical document uploaded", {
            documentType: input.documentType,
            mimeType: input.mimeType,
            sizeBytes: bytes.length,
            ...(input.appointmentId !== undefined
              ? { appointmentId: input.appointmentId.toLowerCase() }
              : {}),
          }),
        },
      });
      return toMedicalDocumentDto(record);
    } catch (error) {
      try {
        await this.storage.deleteObject(storageKey);
      } catch {
        logger.warn("Failed to clean up orphaned private document object", {
          provider: this.storage.providerName,
        });
      }
      throw error;
    }
  }

  async listMyDocuments(
    patientId: string,
    rawQuery: unknown,
  ): Promise<MedicalDocumentListResult> {
    const query = parseWithZod(medicalDocumentListQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listDocumentsByPatient({
      patientId,
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toMedicalDocumentDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  private async findAccessibleDocument(
    actorId: string,
    role: MedicalDocumentActorRole,
    rawDocumentId: unknown,
  ): Promise<MedicalDocumentRecord> {
    const documentId = parseWithZod(
      medicalDocumentIdParamSchema,
      rawDocumentId,
    ).toLowerCase();
    const document = await this.repository.findDocumentById(documentId);
    if (!document || document.deletedAt !== undefined) {
      throw medicalDocumentNotFound();
    }
    if (document.patientId === actorId) {
      return document;
    }
    if (role === "operator" && document.appointmentId !== undefined) {
      const appointment = await this.appointments.findAppointmentById(
        document.appointmentId,
      );
      if (appointment && appointment.operatorId === actorId) {
        return document;
      }
    }
    throw medicalDocumentNotFound();
  }

  async getDocumentForActor(
    actorId: string,
    role: MedicalDocumentActorRole,
    rawDocumentId: unknown,
  ): Promise<MedicalDocumentDto> {
    return toMedicalDocumentDto(
      await this.findAccessibleDocument(actorId, role, rawDocumentId),
    );
  }

  async downloadDocumentForActor(
    actorId: string,
    role: MedicalDocumentActorRole,
    rawDocumentId: unknown,
  ): Promise<MedicalDocumentDownload> {
    const document = await this.findAccessibleDocument(
      actorId,
      role,
      rawDocumentId,
    );
    let object: Awaited<ReturnType<PrivateStorageProvider["getObject"]>>;
    try {
      object = await this.storage.getObject(document.storageKey);
    } catch (error) {
      logger.warn("Private document storage read failed", {
        provider: this.storage.providerName,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw medicalDocumentStorageUnavailable();
    }
    if (!object) {
      throw medicalDocumentStorageUnavailable();
    }

    await this.repository.appendAudit({
      actorType: "user",
      actorId,
      actorRole: role,
      action: "medical_document.downloaded",
      entityType: "MedicalDocument",
      entityId: document.id,
      redactedSummary: buildAuditSummary("Medical document downloaded", {
        documentType: document.documentType,
        mimeType: document.mimeType,
        sizeBytes: document.sizeBytes,
      }),
    });

    return {
      bytes: object.bytes,
      mimeType: document.mimeType,
      fileName: document.fileName ?? "medical-document",
      sizeBytes: document.sizeBytes,
    };
  }

  async deleteMyDocument(
    patientId: string,
    rawDocumentId: unknown,
  ): Promise<MedicalDocumentDto> {
    const documentId = parseWithZod(
      medicalDocumentIdParamSchema,
      rawDocumentId,
    ).toLowerCase();
    const existing = await this.repository.findDocumentById(documentId);
    if (
      !existing ||
      existing.patientId !== patientId ||
      existing.deletedAt !== undefined
    ) {
      throw medicalDocumentNotFound();
    }
    const now = this.now();
    const deleted = await this.repository.softDeleteDocument({
      documentId,
      patientId,
      now,
      audit: {
        actorType: "user",
        actorId: patientId,
        actorRole: "patient",
        action: "medical_document.deleted",
        entityType: "MedicalDocument",
        redactedSummary: buildAuditSummary("Medical document soft-deleted", {
          documentType: existing.documentType,
        }),
      },
    });
    if (!deleted) {
      throw medicalDocumentNotFound();
    }
    return toMedicalDocumentDto(deleted);
  }
}
