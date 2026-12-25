import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createMongooseAIConversationRepository } from "../src/ai/mongooseAIConversationRepository.js";
import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { AIConversation } from "../src/models/AIConversation.model.js";
import { AuditLog } from "../src/models/AuditLog.model.js";

const TEST_DB_NAME = "caresync_ai_conversations_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-09-02T09:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let conversations: ReturnType<typeof createMongooseAIConversationRepository>;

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
      "Refusing to run AI conversation integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await Promise.all([
    AIConversation.deleteMany({}),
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
  await Promise.all([AIConversation.createIndexes(), AuditLog.createIndexes()]);
  conversations = createMongooseAIConversationRepository();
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

function createCommand(userId: string, overrides: { title?: string; action?: string } = {}) {
  return {
    userId,
    ...(overrides.title !== undefined ? { title: overrides.title } : {}),
    provider: "mock-ai",
    model: "mock-general-health-v1",
    now: NOW,
    audit: {
      actorType: "user" as const,
      actorId: userId,
      actorRole: "patient" as const,
      action: overrides.action ?? "ai.conversation_created",
      entityType: "AIConversation",
      redactedSummary: "AI conversation created; provider=mock-ai",
    },
  };
}

function exchangeCommand(
  conversationId: string,
  userId: string,
  overrides: { action?: string; content?: string } = {},
) {
  return {
    conversationId,
    userId,
    userMessage: {
      content: overrides.content ?? "Synthetic general health question",
      safetyFlags: ["disclaimer_required"],
      emergencyDetected: false,
    },
    assistantMessage: {
      content: "Synthetic general health information with disclaimer.",
      safetyFlags: ["disclaimer_shown", "non_diagnostic"],
      disclaimerShown: true,
      emergencyDetected: false,
    },
    now: new Date(NOW.getTime() + 1000),
    audit: {
      actorType: "user" as const,
      actorId: userId,
      actorRole: "patient" as const,
      action: overrides.action ?? "ai.messages_exchanged",
      entityType: "AIConversation",
      redactedSummary: "AI conversation messages exchanged; messageCount=2",
    },
  };
}

describe("AI conversation Mongoose repository", () => {
  it("persists exchanges transactionally, hides message history by default, and aggregates list summaries", async () => {
    const userId = new Types.ObjectId().toString();
    const otherUserId = new Types.ObjectId().toString();
    const created = await conversations.createConversation(
      createCommand(userId, { title: "Synthetic conversation" }),
    );
    expect(created.messages).toEqual([]);
    expect(await AuditLog.countDocuments({ entityId: created.id })).toBe(1);

    const storedDefault = await AIConversation.findById(created.id).exec();
    expect(storedDefault?.messages).toBeUndefined();

    const appended = await conversations.appendExchange(
      exchangeCommand(created.id, userId, { content: "Sensitive synthetic question" }),
    );
    expect(appended.status).toBe("updated");
    if (appended.status === "updated") {
      expect(appended.conversation.messages).toHaveLength(2);
      expect(appended.conversation.messages[0]).toMatchObject({
        role: "user",
        content: "Sensitive synthetic question",
        disclaimerShown: false,
      });
      expect(appended.conversation.messages[1]).toMatchObject({
        role: "assistant",
        disclaimerShown: true,
        emergencyDetected: false,
      });
      expect(appended.conversation.lastMessageAt?.toISOString()).toBe(
        "2026-09-02T09:00:01.000Z",
      );
    }
    expect(await AuditLog.countDocuments({ entityId: created.id })).toBe(2);
    const exchangeAudit = await AuditLog.findOne({
      entityId: created.id,
      action: "ai.messages_exchanged",
    }).exec();
    expect(exchangeAudit?.redactedSummary).not.toContain("Sensitive synthetic question");

    const foreign = await conversations.appendExchange(
      exchangeCommand(created.id, otherUserId),
    );
    expect(foreign).toEqual({ status: "not-found" });
    expect(await AuditLog.countDocuments({ entityId: created.id })).toBe(2);

    const second = await conversations.createConversation(createCommand(otherUserId));
    const third = await conversations.createConversation(createCommand(userId));
    const listed = await conversations.listConversations({
      userId,
      skip: 0,
      limit: 10,
    });
    expect(listed.totalItems).toBe(2);
    expect(listed.items.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([created.id, third.id]),
    );
    expect(listed.items.map((entry) => entry.id)).not.toContain(second.id);
    const withMessages = listed.items.find((entry) => entry.id === created.id);
    expect(withMessages?.messageCount).toBe(2);
    expect(JSON.stringify(listed)).not.toContain("Sensitive synthetic question");
    expect(JSON.stringify(listed)).not.toContain("messages");
  });

  it("rolls back conversation creation and exchanges when audit writes fail and enforces message limits", async () => {
    const userId = new Types.ObjectId().toString();
    await expect(
      conversations.createConversation(
        createCommand(userId, { action: "x".repeat(101) }),
      ),
    ).rejects.toThrow();
    expect(await AIConversation.countDocuments({})).toBe(0);
    expect(await AuditLog.countDocuments({})).toBe(0);

    const created = await conversations.createConversation(createCommand(userId));
    const first = await conversations.appendExchange(exchangeCommand(created.id, userId));
    expect(first.status).toBe("updated");
    expect(await AuditLog.countDocuments({})).toBe(2);

    await expect(
      conversations.appendExchange(
        exchangeCommand(created.id, userId, { action: "x".repeat(101) }),
      ),
    ).rejects.toThrow();
    const afterRollback = await conversations.findConversationById(created.id);
    expect(afterRollback?.messages).toHaveLength(2);
    expect(
      await AuditLog.countDocuments({ action: "ai.messages_exchanged" }),
    ).toBe(1);

    const messages = Array.from({ length: 499 }, (_value, index) => ({
      role: "user" as const,
      content: `Seed message ${index}`,
      safetyFlags: [],
      disclaimerShown: false,
      emergencyDetected: false,
      createdAt: NOW,
    }));
    await AIConversation.updateOne(
      { _id: created.id },
      { $set: { messages, lastMessageAt: NOW } },
    ).exec();
    const limitResult = await conversations.appendExchange(
      exchangeCommand(created.id, userId),
    );
    expect(limitResult.status).toBe("limit-reached");
    if (limitResult.status === "limit-reached") {
      expect(limitResult.conversation.messages).toHaveLength(499);
    }
    expect(await AuditLog.countDocuments({ action: "ai.messages_exchanged" })).toBe(1);
  });

  it("deletes owned conversations transactionally, blocks foreign deletes, and rolls back audit failures", async () => {
    const userId = new Types.ObjectId().toString();
    const otherUserId = new Types.ObjectId().toString();
    const created = await conversations.createConversation(
      createCommand(userId, { title: "Synthetic deletion title" }),
    );
    const appended = await conversations.appendExchange(
      exchangeCommand(created.id, userId, {
        content: "Synthetic deletion secret symptom",
      }),
    );
    expect(appended.status).toBe("updated");

    const deleteCommand = (
      conversationId: string,
      actorId: string,
      overrides: { action?: string } = {},
    ) => ({
      conversationId,
      userId: actorId,
      now: new Date(NOW.getTime() + 2000),
      audit: {
        actorType: "user" as const,
        actorId,
        actorRole: "patient" as const,
        action: overrides.action ?? "ai.conversation_deleted",
        entityType: "AIConversation",
        redactedSummary: "AI conversation deleted; deletedBy=patient",
      },
    });

    expect(
      await conversations.deleteConversation(deleteCommand(created.id, otherUserId)),
    ).toEqual({ status: "not-found" });
    expect(await AIConversation.countDocuments({ _id: created.id })).toBe(1);
    expect(
      await AuditLog.countDocuments({ action: "ai.conversation_deleted" }),
    ).toBe(0);

    // Audit failure rolls back the destructive delete.
    await expect(
      conversations.deleteConversation(
        deleteCommand(created.id, userId, { action: "x".repeat(101) }),
      ),
    ).rejects.toThrow();
    expect(await AIConversation.countDocuments({ _id: created.id })).toBe(1);
    expect(
      await AuditLog.countDocuments({ action: "ai.conversation_deleted" }),
    ).toBe(0);

    expect(
      await conversations.deleteConversation(deleteCommand(created.id, userId)),
    ).toEqual({ status: "deleted" });
    expect(await AIConversation.countDocuments({ _id: created.id })).toBe(0);
    expect(
      await conversations.findConversationById(created.id),
    ).toBeNull();
    const deleteAudit = await AuditLog.findOne({
      entityId: created.id,
      action: "ai.conversation_deleted",
    }).exec();
    expect(deleteAudit).not.toBeNull();
    expect(deleteAudit?.actorId?.toString()).toBe(userId);
    expect(deleteAudit?.redactedSummary).not.toContain("secret symptom");
    expect(deleteAudit?.redactedSummary).not.toContain("deletion title");

    // Repeated or invalid ids do not append audit records.
    expect(
      await conversations.deleteConversation(deleteCommand(created.id, userId)),
    ).toEqual({ status: "not-found" });
    expect(
      await conversations.deleteConversation(deleteCommand("not-an-object-id", userId)),
    ).toEqual({ status: "not-found" });
    expect(
      await AuditLog.countDocuments({ action: "ai.conversation_deleted" }),
    ).toBe(1);
  });
});
