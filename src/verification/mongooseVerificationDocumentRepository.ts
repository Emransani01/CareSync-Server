import { Types } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import {
  VerificationDocument,
  type VerificationDocumentDocument,
} from "../models/VerificationDocument.model.js";
import { verificationDocumentInUse } from "./verificationDocumentErrors.js";
import type {
  CreateVerificationDocumentCommand,
  ListVerificationDocumentsQuery,
  PaginatedVerificationDocuments,
  SoftDeleteVerificationDocumentCommand,
  VerificationDocumentRecord,
  VerificationDocumentRepository,
} from "./verificationDocumentRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toVerificationDocumentRecord(
  document: VerificationDocumentDocument,
): VerificationDocumentRecord {
  return {
    id: document._id.toString(),
    operatorId: document.operatorId.toString(),
    uploadedBy: document.uploadedBy.toString(),
    documentType: document.documentType,
    title: document.title,
    ...(document.description !== undefined
      ? { description: document.description }
      : {}),
    storageProvider: document.storageProvider,
    storageKey: document.storageKey,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    ...(document.checksumSha256 !== undefined
      ? { checksumSha256: document.checksumSha256 }
      : {}),
    ...(document.fileName !== undefined
      ? { fileName: document.fileName }
      : {}),
    ...(document.deletedAt !== undefined
      ? { deletedAt: document.deletedAt }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongooseVerificationDocumentRepository(): VerificationDocumentRepository {
  return {
    async createDocument(
      command: CreateVerificationDocumentCommand,
    ): Promise<VerificationDocumentRecord> {
      return withTransaction(async (session) => {
        const [document] = await VerificationDocument.create(
          [
            {
              operatorId: toObjectId(command.operatorId),
              uploadedBy: toObjectId(command.uploadedBy),
              documentType: command.documentType,
              title: command.title,
              ...(command.description !== undefined
                ? { description: command.description }
                : {}),
              storageProvider: command.storageProvider,
              storageKey: command.storageKey,
              mimeType: command.mimeType,
              sizeBytes: command.sizeBytes,
              checksumSha256: command.checksumSha256,
              fileName: command.fileName,
            },
          ],
          { session },
        );
        if (!document) {
          throw new Error("Verification document creation returned no document.");
        }
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: document._id.toString(),
            }),
          ],
          { session },
        );
        return toVerificationDocumentRecord(document);
      });
    },

    async findDocumentById(documentId) {
      if (!isObjectIdHex(documentId)) {
        return null;
      }
      const document = await VerificationDocument.findById(documentId)
        .select("+storageKey")
        .exec();
      return document ? toVerificationDocumentRecord(document) : null;
    },

    async findDocumentsByIds(documentIds) {
      const objectIds = documentIds
        .filter(isObjectIdHex)
        .map(toObjectId);
      if (objectIds.length === 0) {
        return [];
      }
      const documents = await VerificationDocument.find({
        _id: { $in: objectIds },
      })
        .select("+storageKey")
        .exec();
      return documents.map(toVerificationDocumentRecord);
    },

    async listDocumentsByOperator(
      query: ListVerificationDocumentsQuery,
    ): Promise<PaginatedVerificationDocuments> {
      if (!isObjectIdHex(query.operatorId)) {
        return { items: [], totalItems: 0 };
      }
      const filter = {
        operatorId: toObjectId(query.operatorId),
        deletedAt: { $exists: false },
      };
      const [items, totalItems] = await Promise.all([
        VerificationDocument.find(filter)
          .select("+storageKey")
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        VerificationDocument.countDocuments(filter).exec(),
      ]);
      return {
        items: items.map(toVerificationDocumentRecord),
        totalItems,
      };
    },

    async softDeleteDocument(
      command: SoftDeleteVerificationDocumentCommand,
    ): Promise<VerificationDocumentRecord | null> {
      if (
        !isObjectIdHex(command.documentId) ||
        !isObjectIdHex(command.operatorId)
      ) {
        return null;
      }
      return withTransaction(async (session) => {
        // Re-check references inside the transaction so an Admin decision
        // committing concurrently cannot leave evidence deleted.
        const references = await OperatorProfile.countDocuments({
          $or: [
            { verificationDocumentIds: toObjectId(command.documentId) },
            {
              "verificationEvidenceHistory.documentIds": toObjectId(
                command.documentId,
              ),
            },
            { bmdcEvidenceDocumentIds: toObjectId(command.documentId) },
            {
              "bmdcReviewHistory.documentIds": toObjectId(
                command.documentId,
              ),
            },
          ],
        })
          .session(session)
          .exec();
        if (references > 0) {
          throw verificationDocumentInUse();
        }

        const document = await VerificationDocument.findOneAndUpdate(
          {
            _id: toObjectId(command.documentId),
            operatorId: toObjectId(command.operatorId),
            deletedAt: { $exists: false },
          },
          { $set: { deletedAt: command.now } },
          { returnDocument: "after", session },
        )
          .select("+storageKey")
          .exec();
        if (!document) {
          return null;
        }
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: document._id.toString(),
            }),
          ],
          { session },
        );
        return toVerificationDocumentRecord(document);
      });
    },

    async countProfileReferences(documentId) {
      if (!isObjectIdHex(documentId)) {
        return 0;
      }
      return OperatorProfile.countDocuments({
        $or: [
          { verificationDocumentIds: toObjectId(documentId) },
          {
            "verificationEvidenceHistory.documentIds": toObjectId(documentId),
          },
          { bmdcEvidenceDocumentIds: toObjectId(documentId) },
          {
            "bmdcReviewHistory.documentIds": toObjectId(documentId),
          },
        ],
      }).exec();
    },

    async appendAudit(audit) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },
  };
}
