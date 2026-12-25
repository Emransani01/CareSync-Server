import { Types } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import {
  AIConversation,
  AI_CONVERSATION_MESSAGES_MAX_COUNT,
  type AIConversationDocument,
  type AIMessageFields,
} from "../models/AIConversation.model.js";
import { AuditLog } from "../models/AuditLog.model.js";
import type {
  AIConversationRecord,
  AIConversationRepository,
  AIConversationSummaryRecord,
  AIMessageRecord,
  AppendAIExchangeCommand,
  AppendAIExchangeResult,
  CreateAIConversationCommand,
  DeleteAIConversationCommand,
  DeleteAIConversationResult,
  ListAIConversationsQuery,
  PaginatedAIConversations,
} from "./aiConversationRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toMessageRecord(
  message: AIMessageFields & { _id?: Types.ObjectId },
): AIMessageRecord {
  return {
    ...(message._id !== undefined ? { id: message._id.toString() } : {}),
    role: message.role,
    content: message.content,
    safetyFlags: [...message.safetyFlags],
    disclaimerShown: message.disclaimerShown,
    emergencyDetected: message.emergencyDetected,
    createdAt: message.createdAt,
  };
}

function toConversationRecord(
  document: AIConversationDocument,
): AIConversationRecord {
  return {
    id: document._id.toString(),
    userId: document.userId.toString(),
    ...(document.title !== undefined ? { title: document.title } : {}),
    ...(document.provider !== undefined ? { provider: document.provider } : {}),
    ...(document.model !== undefined ? { model: document.model } : {}),
    messages: document.messages.map(toMessageRecord),
    ...(document.lastMessageAt !== undefined
      ? { lastMessageAt: document.lastMessageAt }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

interface ConversationSummaryAggregationRow {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  title?: string;
  provider?: string;
  model?: string;
  messageCount: number;
  lastMessageAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export function createMongooseAIConversationRepository(): AIConversationRepository {
  return {
    async createConversation(
      command: CreateAIConversationCommand,
    ): Promise<AIConversationRecord> {
      return withTransaction(async (session) => {
        const [conversation] = await AIConversation.create(
          [
            {
              userId: toObjectId(command.userId),
              ...(command.title !== undefined ? { title: command.title } : {}),
              provider: command.provider,
              model: command.model,
              messages: [],
            },
          ],
          { session },
        );
        if (!conversation) {
          throw new Error("AI conversation creation returned no document.");
        }
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: conversation._id.toString(),
            }),
          ],
          { session },
        );
        conversation.messages = [];
        return toConversationRecord(conversation);
      });
    },

    async findConversationById(conversationId) {
      if (!isObjectIdHex(conversationId)) {
        return null;
      }
      const conversation = await AIConversation.findById(conversationId)
        .select("+messages")
        .exec();
      return conversation ? toConversationRecord(conversation) : null;
    },

    async listConversations(
      query: ListAIConversationsQuery,
    ): Promise<PaginatedAIConversations> {
      const match = { userId: toObjectId(query.userId) };
      const [rows, totalItems] = await Promise.all([
        AIConversation.aggregate<ConversationSummaryAggregationRow>([
          { $match: match },
          { $sort: { updatedAt: -1, _id: -1 } },
          { $skip: query.skip },
          { $limit: query.limit },
          {
            $project: {
              userId: 1,
              title: 1,
              provider: 1,
              model: 1,
              lastMessageAt: 1,
              createdAt: 1,
              updatedAt: 1,
              messageCount: {
                $size: { $ifNull: ["$messages", []] },
              },
            },
          },
        ]).exec(),
        AIConversation.countDocuments(match).exec(),
      ]);
      const items: AIConversationSummaryRecord[] = rows.map((row) => ({
        id: row._id.toString(),
        userId: row.userId.toString(),
        ...(row.title !== undefined ? { title: row.title } : {}),
        ...(row.provider !== undefined ? { provider: row.provider } : {}),
        ...(row.model !== undefined ? { model: row.model } : {}),
        messageCount: row.messageCount,
        ...(row.lastMessageAt !== undefined
          ? { lastMessageAt: row.lastMessageAt }
          : {}),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
      return { items, totalItems };
    },

    async appendExchange(
      command: AppendAIExchangeCommand,
    ): Promise<AppendAIExchangeResult> {
      if (!isObjectIdHex(command.conversationId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const conversation = await AIConversation.findOne({
          _id: toObjectId(command.conversationId),
          userId: toObjectId(command.userId),
        })
          .select("+messages")
          .session(session)
          .exec();
        if (!conversation) {
          return { status: "not-found" };
        }
        if (
          conversation.messages.length + 2 >
          AI_CONVERSATION_MESSAGES_MAX_COUNT
        ) {
          return {
            status: "limit-reached",
            conversation: toConversationRecord(conversation),
          };
        }
        conversation.messages.push(
          {
            role: "user",
            content: command.userMessage.content,
            safetyFlags: [...command.userMessage.safetyFlags],
            disclaimerShown: false,
            emergencyDetected: command.userMessage.emergencyDetected,
            createdAt: command.now,
          },
          {
            role: "assistant",
            content: command.assistantMessage.content,
            safetyFlags: [...command.assistantMessage.safetyFlags],
            disclaimerShown: command.assistantMessage.disclaimerShown,
            emergencyDetected: command.assistantMessage.emergencyDetected,
            createdAt: command.now,
          },
        );
        conversation.lastMessageAt = command.now;
        conversation.updatedAt = command.now;
        await conversation.save({ session });
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: conversation._id.toString(),
            }),
          ],
          { session },
        );
        return { status: "updated", conversation: toConversationRecord(conversation) };
      });
    },

    async deleteConversation(
      command: DeleteAIConversationCommand,
    ): Promise<DeleteAIConversationResult> {
      if (!isObjectIdHex(command.conversationId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const deleted = await AIConversation.findOneAndDelete({
          _id: toObjectId(command.conversationId),
          userId: toObjectId(command.userId),
        })
          .session(session)
          .exec();
        if (!deleted) {
          return { status: "not-found" };
        }
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: deleted._id.toString(),
            }),
          ],
          { session },
        );
        return { status: "deleted" };
      });
    },
  };
}
