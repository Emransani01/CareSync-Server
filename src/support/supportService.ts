import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { AuthRepository } from "../auth/authRepository.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import type { SupportTicketStatus } from "../models/shared/enums.js";
import { notifySafely, type NotificationSink } from "../notifications/notificationSink.js";
import { computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  supportAdminUpdateSchema,
  supportMessageCreateSchema,
  supportTicketCreateSchema,
  supportTicketIdParamSchema,
  supportTicketListQuerySchema,
} from "../validation/support.schemas.js";
import { toSupportTicketDto, type SupportTicketDto } from "./supportDtos.js";
import {
  supportTicketAssigneeInvalid,
  supportTicketClosed,
  supportTicketInvalidTransition,
  supportTicketMessageLimitReached,
  supportTicketNotFound,
} from "./supportErrors.js";
import type { SupportRepository, SupportTicketRecord } from "./supportRepository.js";

export interface SupportServiceDependencies {
  repository: SupportRepository;
  users: Pick<AuthRepository, "findUserById">;
  notifier?: NotificationSink;
  now?: () => Date;
}

export type SupportActorRole = "patient" | "operator" | "admin";

export interface SupportTicketListResult {
  items: SupportTicketDto[];
  pagination: PaginationMetadata;
}

const ALLOWED_STATUS_TRANSITIONS: Record<
  SupportTicketStatus,
  readonly SupportTicketStatus[]
> = {
  open: ["in_progress", "resolved", "closed"],
  in_progress: ["resolved", "closed", "open"],
  resolved: ["in_progress", "closed"],
  closed: [],
};

function buildPagination(
  page: number,
  limit: number,
  totalItems: number,
): PaginationMetadata {
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

export class SupportService {
  private readonly repository: SupportRepository;
  private readonly users: Pick<AuthRepository, "findUserById">;
  private readonly notifier: NotificationSink | undefined;
  private readonly now: () => Date;

  constructor(dependencies: SupportServiceDependencies) {
    this.repository = dependencies.repository;
    this.users = dependencies.users;
    this.notifier = dependencies.notifier;
    this.now = dependencies.now ?? (() => new Date());
  }

  async createTicket(
    userId: string,
    role: SupportActorRole,
    rawInput: unknown,
  ): Promise<SupportTicketDto> {
    const input = parseWithZod(supportTicketCreateSchema, rawInput);
    const now = this.now();
    const ticket = await this.repository.createTicket({
      userId,
      subject: input.subject,
      ...(input.category !== undefined ? { category: input.category } : {}),
      senderRole: role,
      content: input.message,
      now,
      audit: {
        actorType: "user",
        actorId: userId,
        actorRole: role,
        action: "support.ticket_created",
        entityType: "SupportTicket",
        redactedSummary: buildAuditSummary("Support ticket created", {
          category: input.category ?? null,
          priority: "medium",
        }),
      },
    });
    return toSupportTicketDto(ticket);
  }

  async listMyTickets(
    userId: string,
    rawQuery: unknown,
  ): Promise<SupportTicketListResult> {
    const query = parseWithZod(supportTicketListQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listTickets({
      userId,
      ...(query.status ? { statuses: [query.status] } : {}),
      ...(query.priority ? { priority: query.priority } : {}),
      ...(query.assignedTo ? { assignedTo: query.assignedTo } : {}),
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toSupportTicketDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  private async getOwnedTicket(
    userId: string,
    rawTicketId: unknown,
  ): Promise<SupportTicketRecord> {
    const ticketId = parseWithZod(
      supportTicketIdParamSchema,
      rawTicketId,
    ).toLowerCase();
    const ticket = await this.repository.findTicketById(ticketId);
    if (!ticket || ticket.userId !== userId) {
      throw supportTicketNotFound();
    }
    return ticket;
  }

  async getMyTicket(
    userId: string,
    rawTicketId: unknown,
  ): Promise<SupportTicketDto> {
    return toSupportTicketDto(
      await this.getOwnedTicket(userId, rawTicketId),
    );
  }

  async addMyMessage(
    userId: string,
    role: SupportActorRole,
    rawTicketId: unknown,
    rawInput: unknown,
  ): Promise<SupportTicketDto> {
    const ticket = await this.getOwnedTicket(userId, rawTicketId);
    const input = parseWithZod(supportMessageCreateSchema, rawInput);
    const result = await this.repository.addMessage({
      ticketId: ticket.id,
      senderId: userId,
      senderRole: role,
      content: input.content,
      requireOwnerId: userId,
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: userId,
        actorRole: role,
        action: "support.message_added",
        entityType: "SupportTicket",
        redactedSummary: buildAuditSummary("Support ticket message added", {
          ticketId: ticket.id,
        }),
      },
    });
    switch (result.status) {
      case "not-found":
        throw supportTicketNotFound();
      case "closed":
        throw supportTicketClosed();
      case "limit-reached":
        throw supportTicketMessageLimitReached();
      case "added":
        return toSupportTicketDto(result.ticket);
    }
  }

  private async notifyOwner(
    ticket: SupportTicketRecord,
    title: string,
    message: string,
  ): Promise<void> {
    await notifySafely(this.notifier, {
      userId: ticket.userId,
      type: "support",
      title,
      message,
      relatedEntityType: "SupportTicket",
      relatedEntityId: ticket.id,
    });
  }

  async listTicketsForAdmin(
    rawQuery: unknown,
  ): Promise<SupportTicketListResult> {
    const query = parseWithZod(supportTicketListQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listTickets({
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.status ? { statuses: [query.status] } : {}),
      ...(query.priority ? { priority: query.priority } : {}),
      ...(query.assignedTo ? { assignedTo: query.assignedTo } : {}),
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toSupportTicketDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async getTicketForAdmin(rawTicketId: unknown): Promise<SupportTicketDto> {
    const ticketId = parseWithZod(
      supportTicketIdParamSchema,
      rawTicketId,
    ).toLowerCase();
    const ticket = await this.repository.findTicketById(ticketId);
    if (!ticket) {
      throw supportTicketNotFound();
    }
    return toSupportTicketDto(ticket);
  }

  async addAdminMessage(
    adminId: string,
    rawTicketId: unknown,
    rawInput: unknown,
  ): Promise<SupportTicketDto> {
    const ticketId = parseWithZod(
      supportTicketIdParamSchema,
      rawTicketId,
    ).toLowerCase();
    const ticket = await this.repository.findTicketById(ticketId);
    if (!ticket) {
      throw supportTicketNotFound();
    }
    const input = parseWithZod(supportMessageCreateSchema, rawInput);
    const result = await this.repository.addMessage({
      ticketId,
      senderId: adminId,
      senderRole: "admin",
      content: input.content,
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: adminId,
        actorRole: "admin",
        action: "support.message_added",
        entityType: "SupportTicket",
        redactedSummary: buildAuditSummary("Support ticket message added", {
          ticketId,
          senderRole: "admin",
        }),
      },
    });
    switch (result.status) {
      case "not-found":
        throw supportTicketNotFound();
      case "closed":
        throw supportTicketClosed();
      case "limit-reached":
        throw supportTicketMessageLimitReached();
      case "added":
        await this.notifyOwner(
          result.ticket,
          "Support ticket updated",
          "A support agent added a reply to your support ticket.",
        );
        return toSupportTicketDto(result.ticket);
    }
  }

  async updateTicketForAdmin(
    adminId: string,
    rawTicketId: unknown,
    rawInput: unknown,
  ): Promise<SupportTicketDto> {
    const ticketId = parseWithZod(
      supportTicketIdParamSchema,
      rawTicketId,
    ).toLowerCase();
    const input = parseWithZod(supportAdminUpdateSchema, rawInput);
    const current = await this.repository.findTicketById(ticketId);
    if (!current) {
      throw supportTicketNotFound();
    }
    if (
      input.status !== undefined &&
      input.status !== current.status &&
      !ALLOWED_STATUS_TRANSITIONS[current.status].includes(input.status)
    ) {
      throw supportTicketInvalidTransition();
    }
    if (typeof input.assignedTo === "string") {
      const assignee = await this.users.findUserById(input.assignedTo);
      if (!assignee || assignee.role !== "admin" || assignee.status !== "active") {
        throw supportTicketAssigneeInvalid();
      }
    }

    const result = await this.repository.updateTicket({
      ticketId,
      expectedStatus: current.status,
      ...(input.status !== undefined ? { nextStatus: input.status } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.assignedTo !== undefined
        ? { assignedTo: input.assignedTo }
        : {}),
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: adminId,
        actorRole: "admin",
        action: "support.ticket_updated",
        entityType: "SupportTicket",
        redactedSummary: buildAuditSummary("Support ticket updated", {
          ticketId,
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.priority !== undefined
            ? { priority: input.priority }
            : {}),
          ...(input.assignedTo !== undefined
            ? { assigned: input.assignedTo !== null }
            : {}),
        }),
      },
    });
    switch (result.status) {
      case "not-found":
        throw supportTicketNotFound();
      case "conflict":
        throw supportTicketInvalidTransition();
      case "updated":
        await this.notifyOwner(
          result.ticket,
          "Support ticket updated",
          `Your support ticket is now ${result.ticket.status}.`,
        );
        return toSupportTicketDto(result.ticket);
    }
  }
}
