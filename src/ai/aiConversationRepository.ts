import type { AIMessageRole } from "../models/shared/enums.js";

export interface AIMessageRecord {
  id?: string;
  role: AIMessageRole;
  content: string;
  safetyFlags: string[];
  disclaimerShown: boolean;
  emergencyDetected: boolean;
  createdAt: Date;
}

export interface AIConversationRecord {
  id: string;
  userId: string;
  title?: string;
  provider?: string;
  model?: string;
  messages: AIMessageRecord[];
  lastMessageAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface AIConversationSummaryRecord {
  id: string;
  userId: string;
  title?: string;
  provider?: string;
  model?: string;
  messageCount: number;
  lastMessageAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type PendingAIAudit = {
  actorType: "user";
  actorId: string;
  actorRole: "patient";
  action: string;
  entityType: string;
  redactedSummary: string;
};

export interface CreateAIConversationCommand {
  userId: string;
  title?: string;
  provider: string;
  model: string;
  now: Date;
  audit: PendingAIAudit;
}

export interface AppendAIExchangeCommand {
  conversationId: string;
  userId: string;
  userMessage: {
    content: string;
    safetyFlags: string[];
    emergencyDetected: boolean;
  };
  assistantMessage: {
    content: string;
    safetyFlags: string[];
    disclaimerShown: boolean;
    emergencyDetected: boolean;
  };
  now: Date;
  audit: PendingAIAudit;
}

export type AppendAIExchangeResult =
  | { status: "updated"; conversation: AIConversationRecord }
  | { status: "not-found" }
  | { status: "limit-reached"; conversation: AIConversationRecord };

export interface DeleteAIConversationCommand {
  conversationId: string;
  userId: string;
  now: Date;
  audit: PendingAIAudit;
}

export type DeleteAIConversationResult =
  | { status: "deleted" }
  | { status: "not-found" };

export interface ListAIConversationsQuery {
  userId: string;
  skip: number;
  limit: number;
}

export interface PaginatedAIConversations {
  items: AIConversationSummaryRecord[];
  totalItems: number;
}

export interface AIConversationRepository {
  createConversation(
    command: CreateAIConversationCommand,
  ): Promise<AIConversationRecord>;
  findConversationById(
    conversationId: string,
  ): Promise<AIConversationRecord | null>;
  listConversations(
    query: ListAIConversationsQuery,
  ): Promise<PaginatedAIConversations>;
  appendExchange(
    command: AppendAIExchangeCommand,
  ): Promise<AppendAIExchangeResult>;
  /**
   * Permanently removes an owner's conversation and all embedded messages.
   * Missing and non-owned ids both return `not-found` without side effects.
   */
  deleteConversation(
    command: DeleteAIConversationCommand,
  ): Promise<DeleteAIConversationResult>;
}
