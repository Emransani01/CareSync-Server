import type { NotificationType } from "../models/shared/enums.js";

export interface NotificationRecord {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  readAt?: Date;
  relatedEntityType?: string;
  relatedEntityId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateNotificationCommand {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  now: Date;
}

export interface ListNotificationsQuery {
  userId: string;
  unreadOnly?: boolean;
  skip: number;
  limit: number;
}

export interface PaginatedNotificationRecords {
  items: NotificationRecord[];
  totalItems: number;
}

export interface NotificationRepository {
  createNotification(
    command: CreateNotificationCommand,
  ): Promise<NotificationRecord>;
  findNotificationById(notificationId: string): Promise<NotificationRecord | null>;
  listNotifications(
    query: ListNotificationsQuery,
  ): Promise<PaginatedNotificationRecords>;
  countUnread(userId: string): Promise<number>;
  markNotificationRead(
    notificationId: string,
    userId: string,
    now: Date,
  ): Promise<NotificationRecord | null>;
  markAllNotificationsRead(userId: string, now: Date): Promise<number>;
}
