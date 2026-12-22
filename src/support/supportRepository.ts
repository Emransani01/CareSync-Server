import type {
  SupportTicketPriority,
  SupportTicketStatus,
  UserRole,
} from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export type PendingSupportAudit = Omit<AuditLogInput, "entityId">;

export interface SupportMessageRecord {
  id: string;
  senderId: string;
  senderRole: UserRole;
  content: string;
  createdAt: Date;
}

export interface SupportTicketRecord {
  id: string;
  userId: string;
  subject: string;
  category?: string;
  status: SupportTicketStatus;
  priority: SupportTicketPriority;
  assignedTo?: string;
  messages: SupportMessageRecord[];
  lastMessageAt?: Date;
  closedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateSupportTicketCommand {
  userId: string;
  subject: string;
  category?: string;
  senderRole: UserRole;
  content: string;
  priority?: SupportTicketPriority;
  now: Date;
  audit: PendingSupportAudit;
}

export type AddSupportMessageResult =
  | { status: "added"; ticket: SupportTicketRecord }
  | { status: "not-found" }
  | { status: "closed"; ticket: SupportTicketRecord }
  | { status: "limit-reached"; ticket: SupportTicketRecord };

export interface AddSupportMessageCommand {
  ticketId: string;
  senderId: string;
  senderRole: UserRole;
  content: string;
  requireOwnerId?: string;
  now: Date;
  audit: PendingSupportAudit;
}

export type UpdateSupportTicketResult =
  | { status: "updated"; ticket: SupportTicketRecord }
  | { status: "not-found" }
  | { status: "conflict"; ticket: SupportTicketRecord };

export interface UpdateSupportTicketCommand {
  ticketId: string;
  expectedStatus: SupportTicketStatus;
  nextStatus?: SupportTicketStatus;
  priority?: SupportTicketPriority;
  assignedTo?: string | null;
  now: Date;
  audit: PendingSupportAudit;
}

export interface ListSupportTicketsQuery {
  userId?: string;
  statuses?: readonly SupportTicketStatus[];
  priority?: SupportTicketPriority;
  assignedTo?: string;
  skip: number;
  limit: number;
}

export interface PaginatedSupportTickets {
  items: SupportTicketRecord[];
  totalItems: number;
}

export interface SupportRepository {
  createTicket(
    command: CreateSupportTicketCommand,
  ): Promise<SupportTicketRecord>;
  findTicketById(ticketId: string): Promise<SupportTicketRecord | null>;
  listTickets(
    query: ListSupportTicketsQuery,
  ): Promise<PaginatedSupportTickets>;
  addMessage(
    command: AddSupportMessageCommand,
  ): Promise<AddSupportMessageResult>;
  updateTicket(
    command: UpdateSupportTicketCommand,
  ): Promise<UpdateSupportTicketResult>;
  appendAudit(audit: AuditLogInput): Promise<void>;
}
