import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { Notification } from "../src/models/Notification.model.js";
import { SupportTicket } from "../src/models/SupportTicket.model.js";
import { createMongooseNotificationRepository } from "../src/notifications/mongooseNotificationRepository.js";
import { createMongooseSupportRepository } from "../src/support/mongooseSupportRepository.js";

const TEST_DB_NAME = "caresync_notifications_support_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-08-05T10:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let notifications: ReturnType<typeof createMongooseNotificationRepository>;
let support: ReturnType<typeof createMongooseSupportRepository>;

function assertIsolatedTestConnection(): void {
  const connection = mongoose.connection;
  if (
    !replSet ||
    expectedMongoPort <= 0 ||
    connection.readyState !== 1 ||
    connection.name !== TEST_DB_NAME ||
    connection.host !== LOCAL_HOST ||
    connection.port !== expectedMongoPort
  ) {
    throw new Error(
      "Refusing to run support integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await Promise.all([
    Notification.deleteMany({}),
    SupportTicket.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: {
      count: 1,
      dbName: TEST_DB_NAME,
      storageEngine: "wiredTiger",
    },
  });
  const port = replSet.servers[0]?.instanceInfo?.port;
  if (!port) {
    throw new Error("In-memory MongoDB replica set did not expose a port.");
  }
  expectedMongoPort = port;
  await connectDatabase(replSet.getUri(TEST_DB_NAME));
  assertIsolatedTestConnection();
  await Promise.all([
    Notification.createIndexes(),
    SupportTicket.createIndexes(),
    AuditLog.createIndexes(),
  ]);
  notifications = createMongooseNotificationRepository();
  support = createMongooseSupportRepository();
}, 180_000);

afterAll(async () => {
  const memoryServer = replSet;
  try {
    if (
      memoryServer &&
      expectedMongoPort > 0 &&
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME &&
      mongoose.connection.host === LOCAL_HOST &&
      mongoose.connection.port === expectedMongoPort
    ) {
      await mongoose.connection.dropDatabase();
    }
  } finally {
    try {
      await disconnectDatabase();
    } finally {
      if (memoryServer) {
        await memoryServer.stop();
      }
    }
  }
}, 60_000);

beforeEach(async () => {
  await clearCollections();
});

describe("notification and support Mongoose repositories", () => {
  it("creates, paginates, filters, counts, and marks notifications for the owner only", async () => {
    const userId = new Types.ObjectId();
    const otherUserId = new Types.ObjectId();
    const first = await notifications.createNotification({
      userId: userId.toString(),
      type: "appointment",
      title: "Synthetic appointment",
      message: "Synthetic appointment notification.",
      relatedEntityType: "Appointment",
      relatedEntityId: new Types.ObjectId().toString(),
      now: NOW,
    });
    const second = await notifications.createNotification({
      userId: userId.toString(),
      type: "payment",
      title: "Synthetic payment",
      message: "Synthetic payment notification.",
      now: new Date(NOW.getTime() + 1_000),
    });
    await notifications.createNotification({
      userId: otherUserId.toString(),
      type: "system",
      title: "Synthetic other",
      message: "Synthetic other notification.",
      now: new Date(NOW.getTime() + 2_000),
    });

    const page = await notifications.listNotifications({
      userId: userId.toString(),
      skip: 0,
      limit: 10,
    });
    expect(page.totalItems).toBe(2);
    expect(page.items.map((item) => item.id)).toContain(first.id);
    expect(page.items.map((item) => item.id)).toContain(second.id);
    expect(await notifications.countUnread(userId.toString())).toBe(2);

    expect(
      await notifications.markNotificationRead(
        first.id,
        otherUserId.toString(),
        new Date(NOW.getTime() + 3_000),
      ),
    ).toBeNull();
    const read = await notifications.markNotificationRead(
      first.id,
      userId.toString(),
      new Date(NOW.getTime() + 3_000),
    );
    expect(read?.readAt).toEqual(new Date(NOW.getTime() + 3_000));
    const idempotent = await notifications.markNotificationRead(
      first.id,
      userId.toString(),
      new Date(NOW.getTime() + 4_000),
    );
    expect(idempotent?.readAt).toEqual(new Date(NOW.getTime() + 3_000));

    const unread = await notifications.listNotifications({
      userId: userId.toString(),
      unreadOnly: true,
      skip: 0,
      limit: 10,
    });
    expect(unread.totalItems).toBe(1);
    expect(unread.items[0]?.id).toBe(second.id);
    expect(await notifications.countUnread(userId.toString())).toBe(1);

    expect(
      await notifications.markAllNotificationsRead(
        userId.toString(),
        new Date(NOW.getTime() + 5_000),
      ),
    ).toBe(1);
    expect(await notifications.countUnread(userId.toString())).toBe(0);
    expect(await notifications.countUnread(otherUserId.toString())).toBe(1);
  });

  it("persists support tickets and messages transactionally with audit pairing and rollback", async () => {
    const patientId = new Types.ObjectId().toString();
    const adminId = new Types.ObjectId().toString();
    const created = await support.createTicket({
      userId: patientId,
      subject: "Synthetic support subject",
      category: "appointments",
      senderRole: "patient",
      content: "Synthetic initial support content.",
      now: NOW,
      audit: {
        actorType: "user",
        actorId: patientId,
        actorRole: "patient",
        action: "support.ticket_created",
        entityType: "SupportTicket",
        redactedSummary: "Synthetic ticket created",
      },
    });
    expect(created.status).toBe("open");
    expect(created.messages).toHaveLength(1);
    expect(await AuditLog.countDocuments({ action: "support.ticket_created" })).toBe(1);

    const added = await support.addMessage({
      ticketId: created.id,
      senderId: adminId,
      senderRole: "admin",
      content: "Synthetic admin reply.",
      now: new Date(NOW.getTime() + 1_000),
      audit: {
        actorType: "user",
        actorId: adminId,
        actorRole: "admin",
        action: "support.message_added",
        entityType: "SupportTicket",
        redactedSummary: "Synthetic message added",
      },
    });
    expect(added.status).toBe("added");
    if (added.status === "added") {
      expect(added.ticket.messages).toHaveLength(2);
    }
    expect(await AuditLog.countDocuments({ action: "support.message_added" })).toBe(1);

    await expect(
      support.addMessage({
        ticketId: created.id,
        senderId: adminId,
        senderRole: "admin",
        content: "Synthetic message that must roll back.",
        now: new Date(NOW.getTime() + 2_000),
        audit: {
          actorType: "user",
          actorId: adminId,
          actorRole: "admin",
          action: "x".repeat(101),
          entityType: "SupportTicket",
          redactedSummary: "Synthetic invalid audit",
        },
      }),
    ).rejects.toThrow();
    const stored = await SupportTicket.findById(created.id).exec();
    expect(stored?.messages).toHaveLength(2);
    expect(await AuditLog.countDocuments({ entityId: created.id })).toBe(2);

    const updated = await support.updateTicket({
      ticketId: created.id,
      expectedStatus: "open",
      nextStatus: "in_progress",
      priority: "high",
      assignedTo: adminId,
      now: new Date(NOW.getTime() + 3_000),
      audit: {
        actorType: "user",
        actorId: adminId,
        actorRole: "admin",
        action: "support.ticket_updated",
        entityType: "SupportTicket",
        redactedSummary: "Synthetic ticket updated",
      },
    });
    expect(updated.status).toBe("updated");
    if (updated.status === "updated") {
      expect(updated.ticket).toMatchObject({
        status: "in_progress",
        priority: "high",
        assignedTo: adminId,
      });
    }
    const conflict = await support.updateTicket({
      ticketId: created.id,
      expectedStatus: "open",
      nextStatus: "closed",
      now: new Date(NOW.getTime() + 4_000),
      audit: {
        actorType: "user",
        actorId: adminId,
        actorRole: "admin",
        action: "support.ticket_updated",
        entityType: "SupportTicket",
        redactedSummary: "Synthetic stale update",
      },
    });
    expect(conflict.status).toBe("conflict");

    const listed = await support.listTickets({
      userId: patientId,
      statuses: ["in_progress"],
      priority: "high",
      assignedTo: adminId,
      skip: 0,
      limit: 10,
    });
    expect(listed.totalItems).toBe(1);
    expect(listed.items[0]?.id).toBe(created.id);
  });
});
