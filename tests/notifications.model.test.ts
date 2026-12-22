import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Notification,
  NOTIFICATION_MODEL_NAME,
  NOTIFICATION_MESSAGE_MAX_LENGTH,
  NOTIFICATION_TITLE_MAX_LENGTH,
  type NotificationFields,
} from "../src/models/Notification.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { NOTIFICATION_TYPES } from "../src/models/shared/enums.js";

const USER_ID = new Types.ObjectId();
const RELATED_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof NotificationFields, unknown>>;

function validInput(
  overrides: Partial<NotificationFields> = {},
): Partial<NotificationFields> {
  return {
    userId: USER_ID,
    title: "Synthetic notification title",
    message: "Synthetic notification message",
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Notification(input as Partial<NotificationFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Notification model registration and conventions", () => {
  it("registers with the explicit notifications collection", () => {
    expect(Notification.modelName).toBe("Notification");
    expect(NOTIFICATION_MODEL_NAME).toBe("Notification");
    expect(Notification.collection.collectionName).toBe("notifications");
    expect(COLLECTION_NAMES.notifications).toBe("notifications");
    expect(mongoose.models.Notification).toBe(Notification);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Notification.schema.options.timestamps).toBe(true);
    expect(Notification.schema.options.versionKey).toBe(false);
    expect(Notification.schema.options.strict).toBe(true);
    expect(Notification.schema.options.autoIndex).toBe(false);
    expect(Notification.schema.path("createdAt")?.instance).toBe("Date");
    expect(Notification.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted in-app notification paths", () => {
    expect(Object.keys(Notification.schema.paths).sort()).toEqual(
      [
        "userId",
        "type",
        "title",
        "message",
        "readAt",
        "relatedEntityType",
        "relatedEntityId",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });

  it("does not define email, SMS, push, or WebSocket delivery fields", () => {
    for (const path of [
      "channel",
      "email",
      "emailSentAt",
      "smsSentAt",
      "pushSentAt",
      "deliveredAt",
      "socketEvent",
    ]) {
      expect(Notification.schema.path(path)).toBeUndefined();
    }
  });

  it("defines user/read/created and user/created indexes with no TTL", () => {
    const indexes = Notification.schema.indexes();
    const userRead = indexes.find(
      ([fields]) =>
        "userId" in fields && "readAt" in fields && "createdAt" in fields,
    );
    expect(userRead?.[0]).toEqual({ userId: 1, readAt: 1, createdAt: -1 });
    expect(userRead?.[1]).toMatchObject({
      name: "idx_notifications_user_read_created",
    });

    const userCreated = indexes.find(
      ([fields]) =>
        "userId" in fields && "createdAt" in fields && !("readAt" in fields),
    );
    expect(userCreated?.[0]).toEqual({ userId: 1, createdAt: -1 });
    expect(userCreated?.[1]).toMatchObject({
      name: "idx_notifications_user_created",
    });

    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("Notification fields and validation", () => {
  it("accepts a valid notification with defaults and remains unread", async () => {
    const notification = new Notification(validInput());
    await expect(notification.validate()).resolves.toBeUndefined();
    expect(notification.type).toBe("system");
    expect(notification.readAt).toBeUndefined();
    expect(notification.relatedEntityId).toBeUndefined();
  });

  it("requires userId, title, and message", async () => {
    const error = await validationErrorFor({});
    for (const field of ["userId", "title", "message"]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
  });

  it("references User for userId and casts related entity IDs", async () => {
    expect(Notification.schema.path("userId")?.options.ref).toBe("User");
    const notification = new Notification(
      validInput({
        relatedEntityType: "  appointment  ",
        relatedEntityId: RELATED_ID,
      }),
    );
    await expect(notification.validate()).resolves.toBeUndefined();
    expect(notification.relatedEntityType).toBe("appointment");
    expect(notification.relatedEntityId).toEqual(RELATED_ID);

    const error = await validationErrorFor({
      ...validInput(),
      userId: "bad",
      relatedEntityId: "bad",
    });
    expect(error.errors.userId?.kind).toBe("ObjectId");
    expect(error.errors.relatedEntityId?.kind).toBe("ObjectId");
  });

  it("accepts all approved notification types and rejects others", async () => {
    for (const type of NOTIFICATION_TYPES) {
      await expect(
        new Notification(validInput({ type })).validate(),
      ).resolves.toBeUndefined();
    }
    const error = await validationErrorFor(
      validInput({ type: "marketing" as never }),
    );
    expect(error.errors.type?.kind).toBe("enum");
  });

  it("trims text and enforces title and message length limits", async () => {
    const notification = new Notification(
      validInput({
        title: "  Synthetic title  ",
        message: "  Synthetic message  ",
      }),
    );
    expect(notification.title).toBe("Synthetic title");
    expect(notification.message).toBe("Synthetic message");

    const tooLong = await validationErrorFor(
      validInput({
        title: "x".repeat(NOTIFICATION_TITLE_MAX_LENGTH + 1),
        message: "x".repeat(NOTIFICATION_MESSAGE_MAX_LENGTH + 1),
      }),
    );
    expect(tooLong.errors.title?.kind).toBe("maxlength");
    expect(tooLong.errors.message?.kind).toBe("maxlength");
  });

  it("supports read timestamps and related entity metadata", async () => {
    const readAt = new Date("2030-01-01T10:00:00.000Z");
    const notification = new Notification(
      validInput({
        type: "appointment",
        readAt,
        relatedEntityType: "appointment",
        relatedEntityId: RELATED_ID,
      }),
    );
    await expect(notification.validate()).resolves.toBeUndefined();
    expect(notification.readAt?.toISOString()).toBe(readAt.toISOString());
  });
});
