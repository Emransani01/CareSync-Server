import { Types } from "mongoose";

import type {
  CreateNotificationCommand,
  ListNotificationsQuery,
  NotificationRecord,
  NotificationRepository,
  PaginatedNotificationRecords,
} from "../../src/notifications/notificationRepository.js";

function cloneNotification(record: NotificationRecord): NotificationRecord {
  return {
    ...record,
    ...(record.readAt ? { readAt: new Date(record.readAt) } : {}),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

export class InMemoryNotificationRepository implements NotificationRepository {
  public readonly notifications: NotificationRecord[] = [];
  public failNextCreate = false;

  async createNotification(
    command: CreateNotificationCommand,
  ): Promise<NotificationRecord> {
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error("Synthetic notification persistence failure.");
    }
    const timestamp = new Date(command.now);
    const record: NotificationRecord = {
      id: new Types.ObjectId().toHexString(),
      userId: command.userId,
      type: command.type,
      title: command.title,
      message: command.message,
      ...(command.relatedEntityType !== undefined
        ? { relatedEntityType: command.relatedEntityType }
        : {}),
      ...(command.relatedEntityId !== undefined
        ? { relatedEntityId: command.relatedEntityId }
        : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.notifications.push(record);
    return cloneNotification(record);
  }

  async findNotificationById(
    notificationId: string,
  ): Promise<NotificationRecord | null> {
    const record = this.notifications.find(
      (entry) => entry.id === notificationId,
    );
    return record ? cloneNotification(record) : null;
  }

  async listNotifications(
    query: ListNotificationsQuery,
  ): Promise<PaginatedNotificationRecords> {
    const filtered = this.notifications
      .filter(
        (entry) =>
          entry.userId === query.userId &&
          (!query.unreadOnly || entry.readAt === undefined),
      )
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          right.id.localeCompare(left.id),
      );
    return {
      items: filtered
        .slice(query.skip, query.skip + query.limit)
        .map(cloneNotification),
      totalItems: filtered.length,
    };
  }

  async countUnread(userId: string): Promise<number> {
    return this.notifications.filter(
      (entry) => entry.userId === userId && entry.readAt === undefined,
    ).length;
  }

  async markNotificationRead(
    notificationId: string,
    userId: string,
    now: Date,
  ): Promise<NotificationRecord | null> {
    const record = this.notifications.find(
      (entry) => entry.id === notificationId && entry.userId === userId,
    );
    if (!record) return null;
    if (!record.readAt) {
      record.readAt = new Date(now);
      record.updatedAt = new Date(now);
    }
    return cloneNotification(record);
  }

  async markAllNotificationsRead(userId: string, now: Date): Promise<number> {
    let updated = 0;
    for (const record of this.notifications) {
      if (record.userId === userId && record.readAt === undefined) {
        record.readAt = new Date(now);
        record.updatedAt = new Date(now);
        updated += 1;
      }
    }
    return updated;
  }
}
