import { Types, type ClientSession } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import { RefreshSession } from "../models/RefreshSession.model.js";
import { User, type UserDocument } from "../models/User.model.js";
import type {
  AccountAdminRepository,
  AccountRecord,
  ListAccountsQuery,
  PaginatedAccounts,
  RevokeAccountSessionsCommand,
  UpdateAccountRoleCommand,
  UpdateAccountStatusCommand,
} from "./accountRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toAccountRecord(document: UserDocument): AccountRecord {
  return {
    id: document._id.toString(),
    name: document.name,
    email: document.email,
    role: document.role,
    status: document.status,
    emailVerified: document.emailVerified,
    googleLinked: document.googleId !== undefined,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

async function revokeActiveSessionsInTransaction(
  userId: string,
  revokedAt: Date,
  session: ClientSession | undefined,
): Promise<number> {
  const result = await RefreshSession.updateMany(
    { userId: toObjectId(userId), revokedAt: { $exists: false } },
    { $set: { revokedAt } },
  )
    .session(session ?? null)
    .exec();
  return result.modifiedCount;
}

export function createMongooseAccountAdminRepository(): AccountAdminRepository {
  return {
    async listAccounts(query: ListAccountsQuery): Promise<PaginatedAccounts> {
      const filter: Record<string, unknown> = {};
      if (query.role) filter.role = query.role;
      if (query.status) filter.status = query.status;
      const [items, totalItems] = await Promise.all([
        User.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        User.countDocuments(filter).exec(),
      ]);
      return {
        items: items.map(toAccountRecord),
        totalItems,
      };
    },

    async findAccountById(userId) {
      if (!isObjectIdHex(userId)) {
        return null;
      }
      const document = await User.findById(userId).exec();
      return document ? toAccountRecord(document) : null;
    },

    async hasOperatorProfile(userId) {
      if (!isObjectIdHex(userId)) {
        return false;
      }
      const existing = await OperatorProfile.exists({
        userId: toObjectId(userId),
      });
      return existing !== null;
    },

    async updateAccountStatus(command: UpdateAccountStatusCommand) {
      if (!isObjectIdHex(command.userId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await User.findOneAndUpdate(
          {
            _id: toObjectId(command.userId),
            role: { $ne: "admin" },
            status: command.expectedStatus,
          },
          { $set: { status: command.nextStatus } },
          { returnDocument: "after", runValidators: true, session },
        ).exec();
        if (!document) {
          return null;
        }
        if (command.revokeSessionsAt !== undefined) {
          await revokeActiveSessionsInTransaction(
            command.userId,
            command.revokeSessionsAt,
            session,
          );
        }
        await AuditLog.create(
          [toAuditLogDocument({ ...command.audit, entityId: command.userId })],
          { session },
        );
        return toAccountRecord(document);
      });
    },

    async updateAccountRole(command: UpdateAccountRoleCommand) {
      if (!isObjectIdHex(command.userId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const document = await User.findOneAndUpdate(
          {
            _id: toObjectId(command.userId),
            role: command.expectedRole,
          },
          { $set: { role: command.nextRole } },
          { returnDocument: "after", runValidators: true, session },
        ).exec();
        if (!document) {
          return null;
        }
        await revokeActiveSessionsInTransaction(
          command.userId,
          command.revokeSessionsAt,
          session,
        );
        await AuditLog.create(
          [toAuditLogDocument({ ...command.audit, entityId: command.userId })],
          { session },
        );
        return toAccountRecord(document);
      });
    },

    async revokeSessions(command: RevokeAccountSessionsCommand) {
      if (!isObjectIdHex(command.userId)) {
        return null;
      }
      return withTransaction(async (session) => {
        const exists = await User.exists({ _id: toObjectId(command.userId) })
          .session(session)
          .exec();
        if (!exists) {
          return null;
        }
        const revokedCount = await revokeActiveSessionsInTransaction(
          command.userId,
          command.now,
          session,
        );
        await AuditLog.create(
          [toAuditLogDocument({ ...command.audit, entityId: command.userId })],
          { session },
        );
        return { revokedCount };
      });
    },
  };
}
