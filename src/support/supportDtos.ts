import type {
  SupportTicketPriority,
  SupportTicketStatus,
  UserRole,
} from "../models/shared/enums.js";
import type {
  SupportMessageRecord,
  SupportTicketRecord,
} from "./supportRepository.js";

export interface SupportMessageDto {
  id: string;
  senderId: string;
  senderRole: UserRole;
  content: string;
  createdAt: string;
}

export interface SupportTicketDto {
  id: string;
  userId: string;
  subject: string;
  category?: string;
  status: SupportTicketStatus;
  priority: SupportTicketPriority;
  assignedTo?: string;
  messages: SupportMessageDto[];
  messageCount: number;
  lastMessageAt?: string;
  closedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export function toSupportMessageDto(
  message: SupportMessageRecord,
): SupportMessageDto {
  return {
    id: message.id,
    senderId: message.senderId,
    senderRole: message.senderRole,
    content: message.content,
    createdAt: message.createdAt.toISOString(),
  };
}

export function toSupportTicketDto(
  record: SupportTicketRecord,
): SupportTicketDto {
  return {
    id: record.id,
    userId: record.userId,
    subject: record.subject,
    ...(record.category !== undefined ? { category: record.category } : {}),
    status: record.status,
    priority: record.priority,
    ...(record.assignedTo !== undefined
      ? { assignedTo: record.assignedTo }
      : {}),
    messages: record.messages.map(toSupportMessageDto),
    messageCount: record.messages.length,
    ...(record.lastMessageAt !== undefined
      ? { lastMessageAt: record.lastMessageAt.toISOString() }
      : {}),
    ...(record.closedAt !== undefined
      ? { closedAt: record.closedAt.toISOString() }
      : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
