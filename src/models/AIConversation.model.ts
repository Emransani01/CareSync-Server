import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { AI_MESSAGE_ROLES, type AIMessageRole } from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const AI_CONVERSATION_MODEL_NAME = "AIConversation" as const;
export const AI_CONVERSATION_TITLE_MAX_LENGTH = 200;
export const AI_CONVERSATION_PROVIDER_MAX_LENGTH = 64;
export const AI_CONVERSATION_MODEL_MAX_LENGTH = 128;
export const AI_MESSAGE_CONTENT_MAX_LENGTH = 10000;
export const AI_MESSAGE_SAFETY_FLAG_MAX_LENGTH = 64;
export const AI_MESSAGE_SAFETY_FLAGS_MAX_COUNT = 20;
export const AI_CONVERSATION_MESSAGES_MAX_COUNT = 500;

export interface AIMessageFields {
  role: AIMessageRole;
  content: string;
  safetyFlags: string[];
  disclaimerShown: boolean;
  emergencyDetected: boolean;
  createdAt: Date;
}

export interface AIConversationFields {
  userId: Types.ObjectId;
  title?: string;
  provider?: string;
  model?: string;
  messages: AIMessageFields[];
  lastMessageAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

function isValidSafetyFlags(value: string[]): boolean {
  return (
    value.length <= AI_MESSAGE_SAFETY_FLAGS_MAX_COUNT &&
    value.every(
      (flag) =>
        flag.length > 0 && flag.length <= AI_MESSAGE_SAFETY_FLAG_MAX_LENGTH,
    )
  );
}

const aiMessageSchema = new Schema<AIMessageFields>(
  {
    role: {
      type: String,
      enum: [...AI_MESSAGE_ROLES],
      required: true,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      maxlength: AI_MESSAGE_CONTENT_MAX_LENGTH,
    },
    safetyFlags: {
      type: [String],
      default: [],
      validate: {
        validator: isValidSafetyFlags,
        message: `safetyFlags cannot exceed ${AI_MESSAGE_SAFETY_FLAGS_MAX_COUNT} entries of at most ${AI_MESSAGE_SAFETY_FLAG_MAX_LENGTH} characters`,
      },
    },
    disclaimerShown: {
      type: Boolean,
      required: true,
      default: false,
    },
    emergencyDetected: {
      type: Boolean,
      required: true,
      default: false,
    },
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  { _id: true, versionKey: false },
);

const aiConversationSchema = new Schema<AIConversationFields>(
  {
    userId: objectIdRef("User"),
    title: {
      type: String,
      trim: true,
      maxlength: AI_CONVERSATION_TITLE_MAX_LENGTH,
    },
    // Provider-neutral metadata; no provider SDK or external client is
    // implemented by this model.
    provider: {
      type: String,
      trim: true,
      maxlength: AI_CONVERSATION_PROVIDER_MAX_LENGTH,
    },
    model: {
      type: String,
      trim: true,
      maxlength: AI_CONVERSATION_MODEL_MAX_LENGTH,
    },
    messages: {
      type: [aiMessageSchema],
      default: [],
      validate: {
        validator: (messages: AIMessageFields[]) =>
          messages.length <= AI_CONVERSATION_MESSAGES_MAX_COUNT,
        message: `messages cannot exceed ${AI_CONVERSATION_MESSAGES_MAX_COUNT} entries`,
      },
    },
    lastMessageAt: {
      type: Date,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

// Conversation history contains sensitive health-related content. It is
// excluded from default selection and normal serialization until an
// authorized service explicitly projects it.
applyModelConventions(aiConversationSchema, {
  sensitiveFields: ["messages"],
});

aiConversationSchema.index(
  { userId: 1, updatedAt: -1 },
  { name: "idx_ai_conversations_user_updated" },
);

aiConversationSchema.index(
  { userId: 1, createdAt: -1 },
  { name: "idx_ai_conversations_user_created" },
);

// No TTL index: AI conversation retention policy is not approved.

export const AIConversation = registerModel<AIConversationFields>(
  AI_CONVERSATION_MODEL_NAME,
  COLLECTION_NAMES.aiConversations,
  aiConversationSchema,
);

export type AIConversationDocument =
  HydratedDocument<AIConversationFields>;
export type AIMessageDocument = HydratedDocument<AIMessageFields>;
