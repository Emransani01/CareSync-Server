import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  AIConversation,
  AI_CONVERSATION_MESSAGES_MAX_COUNT,
  AI_CONVERSATION_MODEL_NAME,
  AI_CONVERSATION_TITLE_MAX_LENGTH,
  AI_MESSAGE_CONTENT_MAX_LENGTH,
  AI_MESSAGE_SAFETY_FLAGS_MAX_COUNT,
  type AIConversationFields,
} from "../src/models/AIConversation.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import { AI_MESSAGE_ROLES } from "../src/models/shared/enums.js";

const USER_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof AIConversationFields, unknown>>;

function validMessage(
  overrides: Partial<AIConversationFields["messages"][number]> = {},
): AIConversationFields["messages"][number] {
  return {
    role: "user",
    content: "Synthetic conversation message",
    safetyFlags: [],
    disclaimerShown: false,
    emergencyDetected: false,
    createdAt: new Date("2030-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function validInput(
  overrides: Partial<AIConversationFields> = {},
): Partial<AIConversationFields> {
  return {
    userId: USER_ID,
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new AIConversation(input as Partial<AIConversationFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("AIConversation model registration and conventions", () => {
  it("registers with the explicit ai_conversations collection", () => {
    expect(AIConversation.modelName).toBe("AIConversation");
    expect(AI_CONVERSATION_MODEL_NAME).toBe("AIConversation");
    expect(AIConversation.collection.collectionName).toBe("ai_conversations");
    expect(COLLECTION_NAMES.aiConversations).toBe("ai_conversations");
    expect(mongoose.models.AIConversation).toBe(AIConversation);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(AIConversation.schema.options.timestamps).toBe(true);
    expect(AIConversation.schema.options.versionKey).toBe(false);
    expect(AIConversation.schema.options.strict).toBe(true);
    expect(AIConversation.schema.options.autoIndex).toBe(false);
    expect(AIConversation.schema.path("createdAt")?.instance).toBe("Date");
    expect(AIConversation.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted provider-neutral conversation paths", () => {
    expect(Object.keys(AIConversation.schema.paths).sort()).toEqual(
      [
        "userId",
        "title",
        "provider",
        "model",
        "messages",
        "lastMessageAt",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
    for (const path of ["apiKey", "rawProviderPayload", "prompt", "response"]) {
      expect(AIConversation.schema.path(path)).toBeUndefined();
    }
  });

  it("defines user/updated and user/created indexes with no TTL", () => {
    const indexes = AIConversation.schema.indexes();
    expect(
      indexes.find(
        ([fields]) => "userId" in fields && "updatedAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_ai_conversations_user_updated" });
    expect(
      indexes.find(
        ([fields]) => "userId" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_ai_conversations_user_created" });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("AIConversation fields, safety metadata, and validation", () => {
  it("accepts an empty conversation owned by a user without provider details", async () => {
    const conversation = new AIConversation(validInput());
    await expect(conversation.validate()).resolves.toBeUndefined();
    expect(conversation.messages).toEqual([]);
    expect(conversation.provider).toBeUndefined();
    expect(conversation.model).toBeUndefined();
    expect(conversation.title).toBeUndefined();
  });

  it("requires userId and references User", async () => {
    const error = await validationErrorFor({});
    expect(error.errors.userId?.kind).toBe("required");
    expect(AIConversation.schema.path("userId")?.options.ref).toBe("User");

    const badId = await validationErrorFor(validInput({ userId: "bad" }));
    expect(badId.errors.userId?.kind).toBe("ObjectId");
  });

  it("supports provider-neutral metadata and trims text", async () => {
    const conversation = new AIConversation(
      validInput({
        title: "  Synthetic conversation  ",
        provider: "  synthetic-provider  ",
        model: "  synthetic-model  ",
        lastMessageAt: new Date("2030-01-01T00:00:00.000Z"),
      }),
    );
    await expect(conversation.validate()).resolves.toBeUndefined();
    expect(conversation.title).toBe("Synthetic conversation");
    expect(conversation.provider).toBe("synthetic-provider");
    expect(conversation.model).toBe("synthetic-model");

    const tooLong = await validationErrorFor(
      validInput({
        title: "x".repeat(AI_CONVERSATION_TITLE_MAX_LENGTH + 1),
      }),
    );
    expect(tooLong.errors.title?.kind).toBe("maxlength");
  });

  it("validates embedded message roles, content, and safety metadata", async () => {
    const conversation = new AIConversation(
      validInput({
        messages: [
          validMessage({
            role: "user",
            content: "  Synthetic patient question  ",
          }),
          validMessage({
            role: "assistant",
            content: "Synthetic assistant response",
            safetyFlags: ["disclaimer_shown", "non_diagnostic"],
            disclaimerShown: true,
            emergencyDetected: false,
          }),
          validMessage({
            role: "system",
            content: "Synthetic system note",
            emergencyDetected: true,
          }),
        ],
      }),
    );
    await expect(conversation.validate()).resolves.toBeUndefined();
    expect(conversation.messages[0]?.content).toBe(
      "Synthetic patient question",
    );
    expect(conversation.messages[1]?.safetyFlags).toEqual([
      "disclaimer_shown",
      "non_diagnostic",
    ]);
    expect(conversation.messages[1]?.disclaimerShown).toBe(true);
    expect(conversation.messages[2]?.emergencyDetected).toBe(true);

    for (const role of AI_MESSAGE_ROLES) {
      await expect(
        new AIConversation(
          validInput({ messages: [validMessage({ role })] }),
        ).validate(),
      ).resolves.toBeUndefined();
    }

    const badMessage = await validationErrorFor(
      validInput({
        messages: [
          validMessage({
            role: "doctor" as never,
            content: "x".repeat(AI_MESSAGE_CONTENT_MAX_LENGTH + 1),
          }),
        ],
      }),
    );
    expect(
      Object.keys(badMessage.errors).some((path) =>
        path.startsWith("messages.0."),
      ),
    ).toBe(true);
  });

  it("limits embedded safety flags by count, length, and non-empty content", async () => {
    const tooManyFlags = await validationErrorFor(
      validInput({
        messages: [
          validMessage({
            safetyFlags: Array.from(
              { length: AI_MESSAGE_SAFETY_FLAGS_MAX_COUNT + 1 },
              (_value, index) => `flag_${index}`,
            ),
          }),
        ],
      }),
    );
    expect(
      Object.keys(tooManyFlags.errors).some((path) =>
        path.startsWith("messages.0.safetyFlags"),
      ),
    ).toBe(true);

    const longFlag = await validationErrorFor(
      validInput({
        messages: [validMessage({ safetyFlags: ["x".repeat(65)] })],
      }),
    );
    expect(
      Object.keys(longFlag.errors).some((path) =>
        path.startsWith("messages.0.safetyFlags"),
      ),
    ).toBe(true);

    const emptyFlag = await validationErrorFor(
      validInput({ messages: [validMessage({ safetyFlags: [""] })] }),
    );
    expect(
      Object.keys(emptyFlag.errors).some((path) =>
        path.startsWith("messages.0.safetyFlags"),
      ),
    ).toBe(true);
  });

  it("enforces the embedded message count limit", async () => {
    const messages = Array.from(
      { length: AI_CONVERSATION_MESSAGES_MAX_COUNT + 1 },
      () => validMessage(),
    );
    const error = await validationErrorFor(validInput({ messages }));
    expect(error.errors.messages?.kind).toBe("user defined");

    const atLimit = new AIConversation(
      validInput({
        messages: Array.from(
          { length: AI_CONVERSATION_MESSAGES_MAX_COUNT },
          () => validMessage(),
        ),
      }),
    );
    await expect(atLimit.validate()).resolves.toBeUndefined();
  });

  it("marks conversation history select:false and strips it from JSON/object serialization", async () => {
    expect(AIConversation.schema.path("messages")?.options.select).toBe(false);

    const conversation = new AIConversation(
      validInput({
        title: "Synthetic conversation",
        messages: [validMessage({ content: "Sensitive synthetic history" })],
      }),
    );
    await expect(conversation.validate()).resolves.toBeUndefined();

    expect(conversation.messages).toHaveLength(1);
    const json = conversation.toJSON() as Record<string, unknown>;
    const object = conversation.toObject() as Record<string, unknown>;
    expect(json.messages).toBeUndefined();
    expect(object.messages).toBeUndefined();
    expect(JSON.stringify(conversation)).not.toContain(
      "Sensitive synthetic history",
    );
  });
});
