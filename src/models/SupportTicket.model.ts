import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_STATUSES,
  USER_ROLES,
  type SupportTicketPriority,
  type SupportTicketStatus,
  type UserRole,
} from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const SUPPORT_TICKET_MODEL_NAME = "SupportTicket" as const;
export const SUPPORT_TICKET_SUBJECT_MAX_LENGTH = 200;
export const SUPPORT_TICKET_CATEGORY_MAX_LENGTH = 100;
export const SUPPORT_MESSAGE_CONTENT_MAX_LENGTH = 5000;
export const SUPPORT_TICKET_MESSAGES_MAX_COUNT = 200;

export interface SupportMessageFields {
  senderId: Types.ObjectId;
  senderRole: UserRole;
  content: string;
  createdAt: Date;
}

export interface SupportTicketFields {
  userId: Types.ObjectId;
  subject: string;
  category?: string;
  status: SupportTicketStatus;
  priority: SupportTicketPriority;
  assignedTo?: Types.ObjectId;
  messages: SupportMessageFields[];
  lastMessageAt?: Date;
  closedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const supportMessageSchema = new Schema<SupportMessageFields>(
  {
    senderId: objectIdRef("User"),
    senderRole: {
      type: String,
      enum: [...USER_ROLES],
      required: true,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      maxlength: SUPPORT_MESSAGE_CONTENT_MAX_LENGTH,
    },
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  { _id: true, versionKey: false },
);

const supportTicketSchema = new Schema<SupportTicketFields>(
  {
    userId: objectIdRef("User"),
    subject: {
      type: String,
      required: true,
      trim: true,
      maxlength: SUPPORT_TICKET_SUBJECT_MAX_LENGTH,
    },
    category: {
      type: String,
      trim: true,
      maxlength: SUPPORT_TICKET_CATEGORY_MAX_LENGTH,
    },
    status: {
      type: String,
      enum: [...SUPPORT_TICKET_STATUSES],
      required: true,
      default: "open",
    },
    priority: {
      type: String,
      enum: [...SUPPORT_TICKET_PRIORITIES],
      required: true,
      default: "medium",
    },
    assignedTo: objectIdRef("User", false),
    // Embedded conversation messages only. Attachments are deferred.
    messages: {
      type: [supportMessageSchema],
      default: [],
      validate: {
        validator: (messages: SupportMessageFields[]) =>
          messages.length <= SUPPORT_TICKET_MESSAGES_MAX_COUNT,
        message: `messages cannot exceed ${SUPPORT_TICKET_MESSAGES_MAX_COUNT} entries`,
      },
    },
    lastMessageAt: {
      type: Date,
    },
    closedAt: {
      type: Date,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(supportTicketSchema);

supportTicketSchema.index(
  { userId: 1, status: 1, updatedAt: -1 },
  { name: "idx_support_tickets_user_status_updated" },
);

supportTicketSchema.index(
  { status: 1, priority: 1, updatedAt: -1 },
  { name: "idx_support_tickets_status_priority_updated" },
);

supportTicketSchema.index(
  { assignedTo: 1, status: 1 },
  { name: "idx_support_tickets_assignee_status" },
);

export const SupportTicket = registerModel<SupportTicketFields>(
  SUPPORT_TICKET_MODEL_NAME,
  COLLECTION_NAMES.supportTickets,
  supportTicketSchema,
);

export type SupportTicketDocument = HydratedDocument<SupportTicketFields>;
export type SupportMessageDocument = HydratedDocument<SupportMessageFields>;
