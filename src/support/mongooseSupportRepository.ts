import { Types } from "mongoose";

import { toAuditLogDocument } from "../audit/auditDocument.js";
import { withTransaction } from "../config/database.js";
import { AuditLog } from "../models/AuditLog.model.js";
import {
  SUPPORT_TICKET_MESSAGES_MAX_COUNT,
  SupportTicket,
  type SupportTicketDocument,
} from "../models/SupportTicket.model.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";
import type {
  AddSupportMessageCommand,
  AddSupportMessageResult,
  CreateSupportTicketCommand,
  ListSupportTicketsQuery,
  PaginatedSupportTickets,
  SupportMessageRecord,
  SupportRepository,
  SupportTicketRecord,
  UpdateSupportTicketCommand,
  UpdateSupportTicketResult,
} from "./supportRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toMessageRecord(message: {
  _id: Types.ObjectId;
  senderId: Types.ObjectId;
  senderRole: SupportMessageRecord["senderRole"];
  content: string;
  createdAt: Date;
}): SupportMessageRecord {
  return {
    id: message._id.toString(),
    senderId: message.senderId.toString(),
    senderRole: message.senderRole,
    content: message.content,
    createdAt: message.createdAt,
  };
}

function toTicketRecord(document: SupportTicketDocument): SupportTicketRecord {
  return {
    id: document._id.toString(),
    userId: document.userId.toString(),
    subject: document.subject,
    ...(document.category !== undefined ? { category: document.category } : {}),
    status: document.status,
    priority: document.priority,
    ...(document.assignedTo !== undefined
      ? { assignedTo: document.assignedTo.toString() }
      : {}),
    messages: document.messages.map((message) =>
      toMessageRecord(
        message as typeof message & { _id: Types.ObjectId },
      ),
    ),
    ...(document.lastMessageAt !== undefined
      ? { lastMessageAt: document.lastMessageAt }
      : {}),
    ...(document.closedAt !== undefined ? { closedAt: document.closedAt } : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongooseSupportRepository(): SupportRepository {
  return {
    async createTicket(
      command: CreateSupportTicketCommand,
    ): Promise<SupportTicketRecord> {
      return withTransaction(async (session) => {
        const [ticket] = await SupportTicket.create(
          [
            {
              userId: toObjectId(command.userId),
              subject: command.subject,
              ...(command.category !== undefined
                ? { category: command.category }
                : {}),
              status: "open",
              priority: command.priority ?? "medium",
              messages: [
                {
                  senderId: toObjectId(command.userId),
                  senderRole: command.senderRole,
                  content: command.content,
                  createdAt: command.now,
                },
              ],
              lastMessageAt: command.now,
            },
          ],
          { session },
        );
        if (!ticket) {
          throw new Error("Support ticket creation returned no document.");
        }
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: ticket._id.toString(),
            }),
          ],
          { session },
        );
        return toTicketRecord(ticket);
      });
    },

    async findTicketById(ticketId) {
      if (!isObjectIdHex(ticketId)) {
        return null;
      }
      const ticket = await SupportTicket.findById(ticketId).exec();
      return ticket ? toTicketRecord(ticket) : null;
    },

    async listTickets(
      query: ListSupportTicketsQuery,
    ): Promise<PaginatedSupportTickets> {
      const filter: Record<string, unknown> = {};
      if (query.userId) filter.userId = toObjectId(query.userId);
      if (query.statuses && query.statuses.length > 0) {
        filter.status = { $in: [...query.statuses] };
      }
      if (query.priority) filter.priority = query.priority;
      if (query.assignedTo) filter.assignedTo = toObjectId(query.assignedTo);
      const [items, totalItems] = await Promise.all([
        SupportTicket.find(filter)
          .sort({ updatedAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        SupportTicket.countDocuments(filter).exec(),
      ]);
      return { items: items.map(toTicketRecord), totalItems };
    },

    async addMessage(
      command: AddSupportMessageCommand,
    ): Promise<AddSupportMessageResult> {
      if (!isObjectIdHex(command.ticketId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const ticket = await SupportTicket.findById(command.ticketId)
          .session(session)
          .exec();
        if (!ticket) {
          return { status: "not-found" };
        }
        if (
          command.requireOwnerId !== undefined &&
          ticket.userId.toString() !== command.requireOwnerId
        ) {
          return { status: "not-found" };
        }
        if (ticket.status === "closed") {
          return { status: "closed", ticket: toTicketRecord(ticket) };
        }
        if (ticket.messages.length >= SUPPORT_TICKET_MESSAGES_MAX_COUNT) {
          return { status: "limit-reached", ticket: toTicketRecord(ticket) };
        }
        ticket.messages.push({
          senderId: toObjectId(command.senderId),
          senderRole: command.senderRole,
          content: command.content,
          createdAt: command.now,
        });
        ticket.lastMessageAt = command.now;
        ticket.updatedAt = command.now;
        await ticket.save({ session });
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: ticket._id.toString(),
            }),
          ],
          { session },
        );
        return { status: "added", ticket: toTicketRecord(ticket) };
      });
    },

    async updateTicket(
      command: UpdateSupportTicketCommand,
    ): Promise<UpdateSupportTicketResult> {
      if (!isObjectIdHex(command.ticketId)) {
        return { status: "not-found" };
      }
      return withTransaction(async (session) => {
        const ticket = await SupportTicket.findById(command.ticketId)
          .session(session)
          .exec();
        if (!ticket) {
          return { status: "not-found" };
        }
        if (ticket.status !== command.expectedStatus) {
          return { status: "conflict", ticket: toTicketRecord(ticket) };
        }
        if (command.nextStatus !== undefined) {
          ticket.status = command.nextStatus;
          if (command.nextStatus === "closed") {
            ticket.closedAt = command.now;
          } else {
            ticket.closedAt = undefined;
          }
        }
        if (command.priority !== undefined) {
          ticket.priority = command.priority;
        }
        if (command.assignedTo === null) {
          ticket.assignedTo = undefined;
        } else if (command.assignedTo !== undefined) {
          ticket.assignedTo = toObjectId(command.assignedTo);
        }
        ticket.updatedAt = command.now;
        await ticket.save({ session });
        await AuditLog.create(
          [
            toAuditLogDocument({
              ...command.audit,
              entityId: ticket._id.toString(),
            }),
          ],
          { session },
        );
        return { status: "updated", ticket: toTicketRecord(ticket) };
      });
    },

    async appendAudit(audit: AuditLogInput) {
      await AuditLog.create([toAuditLogDocument(audit)]);
    },
  };
}
