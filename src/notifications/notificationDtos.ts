import type { NotificationType } from "../models/shared/enums.js";
import type { NotificationRecord } from "./notificationRepository.js";

export interface NotificationDto {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  isRead: boolean;
  readAt?: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  createdAt: string;
  updatedAt: string;
}

export function toNotificationDto(record: NotificationRecord): NotificationDto {
  return {
    id: record.id,
    type: record.type,
    title: record.title,
    message: record.message,
    isRead: record.readAt !== undefined,
    ...(record.readAt ? { readAt: record.readAt.toISOString() } : {}),
    ...(record.relatedEntityType !== undefined
      ? { relatedEntityType: record.relatedEntityType }
      : {}),
    ...(record.relatedEntityId !== undefined
      ? { relatedEntityId: record.relatedEntityId }
      : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
