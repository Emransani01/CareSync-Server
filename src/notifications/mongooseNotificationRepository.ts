import { Types } from "mongoose";

import { Notification, type NotificationDocument } from "../models/Notification.model.js";
import type {
  CreateNotificationCommand,
  ListNotificationsQuery,
  NotificationRecord,
  NotificationRepository,
  PaginatedNotificationRecords,
} from "./notificationRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function toObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

function toNotificationRecord(document: NotificationDocument): NotificationRecord {
  return {
    id: document._id.toString(),
    userId: document.userId.toString(),
    type: document.type,
    title: document.title,
    message: document.message,
    ...(document.readAt !== undefined ? { readAt: document.readAt } : {}),
    ...(document.relatedEntityType !== undefined
      ? { relatedEntityType: document.relatedEntityType }
      : {}),
    ...(document.relatedEntityId !== undefined
      ? { relatedEntityId: document.relatedEntityId.toString() }
      : {}),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createMongooseNotificationRepository(): NotificationRepository {
  return {
    async createNotification(
      command: CreateNotificationCommand,
    ): Promise<NotificationRecord> {
      const [document] = await Notification.create([
        {
          userId: toObjectId(command.userId),
          type: command.type,
          title: command.title,
          message: command.message,
          ...(command.relatedEntityType !== undefined
            ? { relatedEntityType: command.relatedEntityType }
            : {}),
          ...(command.relatedEntityId !== undefined
            ? { relatedEntityId: toObjectId(command.relatedEntityId) }
            : {}),
          ...(command.now ? { createdAt: command.now, updatedAt: command.now } : {}),
        },
      ]);
      if (!document) {
        throw new Error("Notification creation returned no document.");
      }
      return toNotificationRecord(document);
    },

    async findNotificationById(notificationId) {
      if (!OBJECT_ID_HEX_PATTERN.test(notificationId)) {
        return null;
      }
      const document = await Notification.findById(notificationId).exec();
      return document ? toNotificationRecord(document) : null;
    },

    async listNotifications(
      query: ListNotificationsQuery,
    ): Promise<PaginatedNotificationRecords> {
      const filter: Record<string, unknown> = {
        userId: toObjectId(query.userId),
      };
      if (query.unreadOnly) {
        filter.readAt = { $exists: false };
      }
      const [items, totalItems] = await Promise.all([
        Notification.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        Notification.countDocuments(filter).exec(),
      ]);
      return { items: items.map(toNotificationRecord), totalItems };
    },

    async countUnread(userId) {
      if (!OBJECT_ID_HEX_PATTERN.test(userId)) {
        return 0;
      }
      return Notification.countDocuments({
        userId: toObjectId(userId),
        readAt: { $exists: false },
      }).exec();
    },

    async markNotificationRead(notificationId, userId, now) {
      if (
        !OBJECT_ID_HEX_PATTERN.test(notificationId) ||
        !OBJECT_ID_HEX_PATTERN.test(userId)
      ) {
        return null;
      }
      const filter = {
        _id: toObjectId(notificationId),
        userId: toObjectId(userId),
      };
      const existing = await Notification.findOne(filter).exec();
      if (!existing) {
        return null;
      }
      if (existing.readAt === undefined) {
        existing.readAt = now;
        existing.updatedAt = now;
        await existing.save();
      }
      return toNotificationRecord(existing);
    },

    async markAllNotificationsRead(userId, now) {
      if (!OBJECT_ID_HEX_PATTERN.test(userId)) {
        return 0;
      }
      const result = await Notification.updateMany(
        {
          userId: toObjectId(userId),
          readAt: { $exists: false },
        },
        { $set: { readAt: now, updatedAt: now } },
      ).exec();
      return result.modifiedCount;
    },
  };
}
