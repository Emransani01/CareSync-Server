import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  NOTIFICATION_TYPES,
  type NotificationType,
} from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const NOTIFICATION_MODEL_NAME = "Notification" as const;
export const NOTIFICATION_TITLE_MAX_LENGTH = 160;
export const NOTIFICATION_MESSAGE_MAX_LENGTH = 2000;
export const NOTIFICATION_RELATED_ENTITY_TYPE_MAX_LENGTH = 64;

export interface NotificationFields {
  userId: Types.ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  readAt?: Date;
  relatedEntityType?: string;
  relatedEntityId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<NotificationFields>(
  {
    userId: objectIdRef("User"),
    type: {
      type: String,
      enum: [...NOTIFICATION_TYPES],
      required: true,
      default: "system",
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: NOTIFICATION_TITLE_MAX_LENGTH,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: NOTIFICATION_MESSAGE_MAX_LENGTH,
    },
    // Unread while unset; set to the read timestamp when marked read.
    readAt: {
      type: Date,
    },
    relatedEntityType: {
      type: String,
      trim: true,
      maxlength: NOTIFICATION_RELATED_ENTITY_TYPE_MAX_LENGTH,
    },
    relatedEntityId: {
      type: Schema.Types.ObjectId,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(notificationSchema);

notificationSchema.index(
  { userId: 1, readAt: 1, createdAt: -1 },
  { name: "idx_notifications_user_read_created" },
);

notificationSchema.index(
  { userId: 1, createdAt: -1 },
  { name: "idx_notifications_user_created" },
);

// No TTL index: notification retention has not been approved.

export const Notification = registerModel<NotificationFields>(
  NOTIFICATION_MODEL_NAME,
  COLLECTION_NAMES.notifications,
  notificationSchema,
);

export type NotificationDocument = HydratedDocument<NotificationFields>;
