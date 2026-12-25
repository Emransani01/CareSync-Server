import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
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
} from "../../src/ai/aiConversationRepository.js";
import { AI_CONVERSATION_MESSAGES_MAX_COUNT } from "../../src/models/AIConversation.model.js";

function newId(): string {
  return new Types.ObjectId().toHexString();
}

function cloneMessage(message: AIMessageRecord): AIMessageRecord {
  return {
    ...message,
    safetyFlags: [...message.safetyFlags],
    createdAt: new Date(message.createdAt),
  };
}

function cloneConversation(
  conversation: AIConversationRecord,
): AIConversationRecord {
  return {
    ...conversation,
    messages: conversation.messages.map(cloneMessage),
    ...(conversation.lastMessageAt !== undefined
      ? { lastMessageAt: new Date(conversation.lastMessageAt) }
      : {}),
    createdAt: new Date(conversation.createdAt),
    updatedAt: new Date(conversation.updatedAt),
  };
}

interface StoredAudit extends AuditLogInput {
  createdAt: Date;
}

/**
 * In-memory AI conversation persistence boundary for unit and HTTP tests.
 * Mirrors transactional audit pairing and bounded message-count semantics.
 */
export class InMemoryAIConversationRepository
  implements AIConversationRepository
{
  public readonly conversations: AIConversationRecord[] = [];
  public readonly audits: StoredAudit[] = [];
  public failNextAppend = false;

  async createConversation(
    command: CreateAIConversationCommand,
  ): Promise<AIConversationRecord> {
    const conversation: AIConversationRecord = {
      id: newId(),
      userId: command.userId,
      ...(command.title !== undefined ? { title: command.title } : {}),
      provider: command.provider,
      model: command.model,
      messages: [],
      createdAt: new Date(command.now),
      updatedAt: new Date(command.now),
    };
    this.conversations.push(conversation);
    this.audits.push({
      ...command.audit,
      entityId: conversation.id,
      createdAt: new Date(command.now),
    });
    return cloneConversation(conversation);
  }

  async findConversationById(
    conversationId: string,
  ): Promise<AIConversationRecord | null> {
    const conversation = this.conversations.find(
      (entry) => entry.id === conversationId,
    );
    return conversation ? cloneConversation(conversation) : null;
  }

  async listConversations(
    query: ListAIConversationsQuery,
  ): Promise<PaginatedAIConversations> {
    const matching = this.conversations
      .filter((entry) => entry.userId === query.userId)
      .sort(
        (left, right) =>
          right.updatedAt.getTime() - left.updatedAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      );
    const items: AIConversationSummaryRecord[] = matching
      .slice(query.skip, query.skip + query.limit)
      .map((entry) => ({
        id: entry.id,
        userId: entry.userId,
        ...(entry.title !== undefined ? { title: entry.title } : {}),
        ...(entry.provider !== undefined ? { provider: entry.provider } : {}),
        ...(entry.model !== undefined ? { model: entry.model } : {}),
        messageCount: entry.messages.length,
        ...(entry.lastMessageAt !== undefined
          ? { lastMessageAt: new Date(entry.lastMessageAt) }
          : {}),
        createdAt: new Date(entry.createdAt),
        updatedAt: new Date(entry.updatedAt),
      }));
    return { items, totalItems: matching.length };
  }

  async appendExchange(
    command: AppendAIExchangeCommand,
  ): Promise<AppendAIExchangeResult> {
    const conversation = this.conversations.find(
      (entry) =>
        entry.id === command.conversationId && entry.userId === command.userId,
    );
    if (!conversation) {
      return { status: "not-found" };
    }
    if (
      conversation.messages.length + 2 >
      AI_CONVERSATION_MESSAGES_MAX_COUNT
    ) {
      return {
        status: "limit-reached",
        conversation: cloneConversation(conversation),
      };
    }
    if (this.failNextAppend) {
      this.failNextAppend = false;
      throw new Error("Synthetic AI conversation append failure.");
    }
    conversation.messages.push(
      {
        id: newId(),
        role: "user",
        content: command.userMessage.content,
        safetyFlags: [...command.userMessage.safetyFlags],
        disclaimerShown: false,
        emergencyDetected: command.userMessage.emergencyDetected,
        createdAt: new Date(command.now),
      },
      {
        id: newId(),
        role: "assistant",
        content: command.assistantMessage.content,
        safetyFlags: [...command.assistantMessage.safetyFlags],
        disclaimerShown: command.assistantMessage.disclaimerShown,
        emergencyDetected: command.assistantMessage.emergencyDetected,
        createdAt: new Date(command.now),
      },
    );
    conversation.lastMessageAt = new Date(command.now);
    conversation.updatedAt = new Date(command.now);
    this.audits.push({
      ...command.audit,
      entityId: conversation.id,
      createdAt: new Date(command.now),
    });
    return { status: "updated", conversation: cloneConversation(conversation) };
  }

  async deleteConversation(
    command: DeleteAIConversationCommand,
  ): Promise<DeleteAIConversationResult> {
    const index = this.conversations.findIndex(
      (entry) =>
        entry.id === command.conversationId && entry.userId === command.userId,
    );
    if (index === -1) {
      return { status: "not-found" };
    }
    this.conversations.splice(index, 1);
    this.audits.push({
      ...command.audit,
      entityId: command.conversationId,
      createdAt: new Date(command.now),
    });
    return { status: "deleted" };
  }
}
