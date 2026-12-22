import type { NotificationType } from "../models/shared/enums.js";
import {
  NOTIFICATION_MESSAGE_MAX_LENGTH,
  NOTIFICATION_RELATED_ENTITY_TYPE_MAX_LENGTH,
  NOTIFICATION_TITLE_MAX_LENGTH,
} from "../models/Notification.model.js";
import { logger } from "../utils/logger.js";

export interface NotificationSinkInput {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
}

export interface NotificationSink {
  notify(input: NotificationSinkInput): Promise<void>;
}

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

/**
 * Notification delivery is deliberately best-effort: booking, payment, refund,
 * and support mutations must never fail because an in-app notification could
 * not be persisted. All failures are logged without notification content.
 */
export async function notifySafely(
  sink: NotificationSink | undefined,
  input: NotificationSinkInput,
): Promise<void> {
  if (!sink) {
    return;
  }
  try {
    if (!OBJECT_ID_HEX_PATTERN.test(input.userId)) {
      return;
    }
    const title = input.title.trim().slice(0, NOTIFICATION_TITLE_MAX_LENGTH);
    const message = input.message.trim().slice(0, NOTIFICATION_MESSAGE_MAX_LENGTH);
    if (title.length === 0 || message.length === 0) {
      return;
    }
    await sink.notify({
      ...input,
      title,
      message,
      ...(input.relatedEntityType !== undefined
        ? {
            relatedEntityType: input.relatedEntityType.slice(
              0,
              NOTIFICATION_RELATED_ENTITY_TYPE_MAX_LENGTH,
            ),
          }
        : {}),
    });
  } catch (error) {
    logger.warn("Failed to deliver in-app notification", {
      type: input.type,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
}
