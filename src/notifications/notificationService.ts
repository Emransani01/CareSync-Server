import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import { computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  notificationListQuerySchema,
  notificationParamSchema,
} from "../validation/notification.schemas.js";
import { toNotificationDto, type NotificationDto } from "./notificationDtos.js";
import { notificationNotFound } from "./notificationErrors.js";
import type {
  NotificationRecord,
  NotificationRepository,
} from "./notificationRepository.js";
import type {
  NotificationSink,
  NotificationSinkInput,
} from "./notificationSink.js";

export interface NotificationServiceDependencies {
  repository: NotificationRepository;
  now?: () => Date;
}

export interface NotificationListResult {
  items: NotificationDto[];
  pagination: PaginationMetadata;
  unreadCount: number;
}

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

export class NotificationService implements NotificationSink {
  private readonly repository: NotificationRepository;
  private readonly now: () => Date;

  constructor(dependencies: NotificationServiceDependencies) {
    this.repository = dependencies.repository;
    this.now = dependencies.now ?? (() => new Date());
  }

  async notify(input: NotificationSinkInput): Promise<void> {
    await this.repository.createNotification({
      userId: input.userId,
      type: input.type,
      title: input.title,
      message: input.message,
      ...(input.relatedEntityType !== undefined
        ? { relatedEntityType: input.relatedEntityType }
        : {}),
      ...(input.relatedEntityId !== undefined
        ? { relatedEntityId: input.relatedEntityId }
        : {}),
      now: this.now(),
    });
  }

  async listMyNotifications(
    userId: string,
    rawQuery: unknown,
  ): Promise<NotificationListResult> {
    const query = parseWithZod(notificationListQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const [result, unreadCount] = await Promise.all([
      this.repository.listNotifications({
        userId,
        ...(query.unread !== undefined ? { unreadOnly: query.unread } : {}),
        skip,
        limit: query.limit,
      }),
      this.repository.countUnread(userId),
    ]);
    return {
      items: result.items.map(toNotificationDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
      unreadCount,
    };
  }

  async getMyNotification(
    userId: string,
    rawNotificationId: unknown,
  ): Promise<NotificationDto> {
    const notificationId = parseWithZod(
      notificationParamSchema,
      rawNotificationId,
    ).toLowerCase();
    const record = await this.repository.findNotificationById(notificationId);
    if (!record || record.userId !== userId) {
      throw notificationNotFound();
    }
    return toNotificationDto(record);
  }

  async markMyNotificationRead(
    userId: string,
    rawNotificationId: unknown,
  ): Promise<NotificationDto> {
    const notificationId = parseWithZod(
      notificationParamSchema,
      rawNotificationId,
    ).toLowerCase();
    const record = await this.repository.markNotificationRead(
      notificationId,
      userId,
      this.now(),
    );
    if (!record || record.userId !== userId) {
      throw notificationNotFound();
    }
    return toNotificationDto(record);
  }

  async markAllMyNotificationsRead(
    userId: string,
  ): Promise<{ updatedCount: number; unreadCount: number }> {
    const updatedCount = await this.repository.markAllNotificationsRead(
      userId,
      this.now(),
    );
    return { updatedCount, unreadCount: 0 };
  }

  async getUnreadCount(userId: string): Promise<{ unreadCount: number }> {
    const unreadCount = await this.repository.countUnread(userId);
    return { unreadCount };
  }

  toDto(record: NotificationRecord): NotificationDto {
    return toNotificationDto(record);
  }
}
