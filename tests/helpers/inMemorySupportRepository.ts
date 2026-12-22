import { Types } from "mongoose";

import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import { SUPPORT_TICKET_MESSAGES_MAX_COUNT } from "../../src/models/SupportTicket.model.js";
import type {
  AddSupportMessageCommand,
  AddSupportMessageResult,
  CreateSupportTicketCommand,
  ListSupportTicketsQuery,
  PaginatedSupportTickets,
  SupportRepository,
  SupportTicketRecord,
  UpdateSupportTicketCommand,
  UpdateSupportTicketResult,
} from "../../src/support/supportRepository.js";

function cloneTicket(ticket: SupportTicketRecord): SupportTicketRecord {
  return {
    ...ticket,
    messages: ticket.messages.map((message) => ({
      ...message,
      createdAt: new Date(message.createdAt),
    })),
    ...(ticket.lastMessageAt
      ? { lastMessageAt: new Date(ticket.lastMessageAt) }
      : {}),
    ...(ticket.closedAt ? { closedAt: new Date(ticket.closedAt) } : {}),
    createdAt: new Date(ticket.createdAt),
    updatedAt: new Date(ticket.updatedAt),
  };
}

export class InMemorySupportRepository implements SupportRepository {
  public readonly tickets: SupportTicketRecord[] = [];
  public readonly audits: AuditLogInput[] = [];
  public failNextAuditAppend = false;

  private pushAudit(audit: AuditLogInput): void {
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic support audit append failure.");
    }
    this.audits.push({ ...audit });
  }

  async createTicket(
    command: CreateSupportTicketCommand,
  ): Promise<SupportTicketRecord> {
    const id = new Types.ObjectId().toHexString();
    const ticket: SupportTicketRecord = {
      id,
      userId: command.userId,
      subject: command.subject,
      ...(command.category !== undefined ? { category: command.category } : {}),
      status: "open",
      priority: command.priority ?? "medium",
      messages: [
        {
          id: new Types.ObjectId().toHexString(),
          senderId: command.userId,
          senderRole: command.senderRole,
          content: command.content,
          createdAt: new Date(command.now),
        },
      ],
      lastMessageAt: new Date(command.now),
      createdAt: new Date(command.now),
      updatedAt: new Date(command.now),
    };
    this.pushAudit({ ...command.audit, entityId: id });
    this.tickets.push(ticket);
    return cloneTicket(ticket);
  }

  async findTicketById(ticketId: string): Promise<SupportTicketRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === ticketId);
    return ticket ? cloneTicket(ticket) : null;
  }

  async listTickets(
    query: ListSupportTicketsQuery,
  ): Promise<PaginatedSupportTickets> {
    const filtered = this.tickets
      .filter((entry) => {
        if (query.userId && entry.userId !== query.userId) return false;
        if (
          query.statuses &&
          query.statuses.length > 0 &&
          !query.statuses.includes(entry.status)
        ) {
          return false;
        }
        if (query.priority && entry.priority !== query.priority) return false;
        if (query.assignedTo && entry.assignedTo !== query.assignedTo) {
          return false;
        }
        return true;
      })
      .sort(
        (left, right) =>
          right.updatedAt.getTime() - left.updatedAt.getTime() ||
          right.id.localeCompare(left.id),
      );
    return {
      items: filtered
        .slice(query.skip, query.skip + query.limit)
        .map(cloneTicket),
      totalItems: filtered.length,
    };
  }

  async addMessage(
    command: AddSupportMessageCommand,
  ): Promise<AddSupportMessageResult> {
    const ticket = this.tickets.find((entry) => entry.id === command.ticketId);
    if (!ticket) return { status: "not-found" };
    if (
      command.requireOwnerId !== undefined &&
      ticket.userId !== command.requireOwnerId
    ) {
      return { status: "not-found" };
    }
    if (ticket.status === "closed") {
      return { status: "closed", ticket: cloneTicket(ticket) };
    }
    if (ticket.messages.length >= SUPPORT_TICKET_MESSAGES_MAX_COUNT) {
      return { status: "limit-reached", ticket: cloneTicket(ticket) };
    }
    this.pushAudit({ ...command.audit, entityId: ticket.id });
    ticket.messages.push({
      id: new Types.ObjectId().toHexString(),
      senderId: command.senderId,
      senderRole: command.senderRole,
      content: command.content,
      createdAt: new Date(command.now),
    });
    ticket.lastMessageAt = new Date(command.now);
    ticket.updatedAt = new Date(command.now);
    return { status: "added", ticket: cloneTicket(ticket) };
  }

  async updateTicket(
    command: UpdateSupportTicketCommand,
  ): Promise<UpdateSupportTicketResult> {
    const ticket = this.tickets.find((entry) => entry.id === command.ticketId);
    if (!ticket) return { status: "not-found" };
    if (ticket.status !== command.expectedStatus) {
      return { status: "conflict", ticket: cloneTicket(ticket) };
    }
    this.pushAudit({ ...command.audit, entityId: ticket.id });
    if (command.nextStatus !== undefined) {
      ticket.status = command.nextStatus;
      if (command.nextStatus === "closed") {
        ticket.closedAt = new Date(command.now);
      } else {
        delete ticket.closedAt;
      }
    }
    if (command.priority !== undefined) {
      ticket.priority = command.priority;
    }
    if (command.assignedTo === null) {
      delete ticket.assignedTo;
    } else if (command.assignedTo !== undefined) {
      ticket.assignedTo = command.assignedTo;
    }
    ticket.updatedAt = new Date(command.now);
    return { status: "updated", ticket: cloneTicket(ticket) };
  }

  async appendAudit(audit: AuditLogInput): Promise<void> {
    this.pushAudit(audit);
  }
}
