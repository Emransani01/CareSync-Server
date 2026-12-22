import type { AIMessageRole } from "../models/shared/enums.js";
import type {
  AIConversationRecord,
  AIConversationSummaryRecord,
  AIMessageRecord,
} from "./aiConversationRepository.js";

export interface AIMessageDto {
  id?: string;
  role: AIMessageRole;
  content: string;
  safetyFlags: string[];
  disclaimerShown: boolean;
  emergencyDetected: boolean;
  createdAt: string;
}

export interface AIConversationDto {
  id: string;
  userId: string;
  title?: string;
  provider?: string;
  model?: string;
  messages: AIMessageDto[];
  messageCount: number;
  lastMessageAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AIConversationSummaryDto {
  id: string;
  userId: string;
  title?: string;
  provider?: string;
  model?: string;
  messageCount: number;
  lastMessageAt?: string;
  createdAt: string;
  updatedAt: string;
}

function toMessageDto(message: AIMessageRecord): AIMessageDto {
  return {
    ...(message.id !== undefined ? { id: message.id } : {}),
    role: message.role,
    content: message.content,
    safetyFlags: [...message.safetyFlags],
    disclaimerShown: message.disclaimerShown,
    emergencyDetected: message.emergencyDetected,
    createdAt: message.createdAt.toISOString(),
  };
}

export function toAIConversationDto(
  record: AIConversationRecord,
): AIConversationDto {
  return {
    id: record.id,
    userId: record.userId,
    ...(record.title !== undefined ? { title: record.title } : {}),
    ...(record.provider !== undefined ? { provider: record.provider } : {}),
    ...(record.model !== undefined ? { model: record.model } : {}),
    messages: record.messages.map(toMessageDto),
    messageCount: record.messages.length,
    ...(record.lastMessageAt !== undefined
      ? { lastMessageAt: record.lastMessageAt.toISOString() }
      : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toAIConversationSummaryDto(
  record: AIConversationSummaryRecord,
): AIConversationSummaryDto {
  return {
    id: record.id,
    userId: record.userId,
    ...(record.title !== undefined ? { title: record.title } : {}),
    ...(record.provider !== undefined ? { provider: record.provider } : {}),
    ...(record.model !== undefined ? { model: record.model } : {}),
    messageCount: record.messageCount,
    ...(record.lastMessageAt !== undefined
      ? { lastMessageAt: record.lastMessageAt.toISOString() }
      : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
