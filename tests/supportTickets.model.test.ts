import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  SupportTicket,
  SUPPORT_MESSAGE_CONTENT_MAX_LENGTH,
  SUPPORT_TICKET_MESSAGES_MAX_COUNT,
  SUPPORT_TICKET_MODEL_NAME,
  SUPPORT_TICKET_SUBJECT_MAX_LENGTH,
  type SupportTicketFields,
} from "../src/models/SupportTicket.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";
import {
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_STATUSES,
} from "../src/models/shared/enums.js";

const USER_ID = new Types.ObjectId();
const AGENT_ID = new Types.ObjectId();
const SENDER_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof SupportTicketFields, unknown>>;

function validInput(
  overrides: Partial<SupportTicketFields> = {},
): Partial<SupportTicketFields> {
  return {
    userId: USER_ID,
    subject: "Synthetic support subject",
    ...overrides,
  };
}

function validMessage(
  overrides: Partial<SupportTicketFields["messages"][number]> = {},
): SupportTicketFields["messages"][number] {
  return {
    senderId: SENDER_ID,
    senderRole: "patient",
    content: "Synthetic support message",
    createdAt: new Date("2030-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new SupportTicket(input as Partial<SupportTicketFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("SupportTicket model registration and conventions", () => {
  it("registers with the explicit support_tickets collection", () => {
    expect(SupportTicket.modelName).toBe("SupportTicket");
    expect(SUPPORT_TICKET_MODEL_NAME).toBe("SupportTicket");
    expect(SupportTicket.collection.collectionName).toBe("support_tickets");
    expect(COLLECTION_NAMES.supportTickets).toBe("support_tickets");
    expect(mongoose.models.SupportTicket).toBe(SupportTicket);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(SupportTicket.schema.options.timestamps).toBe(true);
    expect(SupportTicket.schema.options.versionKey).toBe(false);
    expect(SupportTicket.schema.options.strict).toBe(true);
    expect(SupportTicket.schema.options.autoIndex).toBe(false);
    expect(SupportTicket.schema.path("createdAt")?.instance).toBe("Date");
    expect(SupportTicket.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted top-level paths and no attachment fields", () => {
    expect(Object.keys(SupportTicket.schema.paths).sort()).toEqual(
      [
        "userId",
        "subject",
        "category",
        "status",
        "priority",
        "assignedTo",
        "messages",
        "lastMessageAt",
        "closedAt",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );

    const messagesPath = SupportTicket.schema.path("messages");
    expect(messagesPath).toBeDefined();
    expect(SupportTicket.schema.path("attachments")).toBeUndefined();
    expect(
      (messagesPath as unknown as { schema: mongoose.Schema }).schema.path(
        "attachments",
      ),
    ).toBeUndefined();
  });

  it("defines user, queue, and assignee indexes with no TTL", () => {
    const indexes = SupportTicket.schema.indexes();
    expect(
      indexes.find(
        ([fields]) =>
          "userId" in fields && "status" in fields && "updatedAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_support_tickets_user_status_updated" });
    expect(
      indexes.find(
        ([fields]) =>
          "status" in fields &&
          "priority" in fields &&
          "updatedAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_support_tickets_status_priority_updated" });
    expect(
      indexes.find(
        ([fields]) => "assignedTo" in fields && "status" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_support_tickets_assignee_status" });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("SupportTicket fields, embedded messages, and validation", () => {
  it("accepts a valid ticket with open/medium defaults and empty messages", async () => {
    const ticket = new SupportTicket(validInput());
    await expect(ticket.validate()).resolves.toBeUndefined();
    expect(ticket.status).toBe("open");
    expect(ticket.priority).toBe("medium");
    expect(ticket.messages).toEqual([]);
    expect(ticket.assignedTo).toBeUndefined();
    expect(ticket.closedAt).toBeUndefined();
  });

  it("requires userId and subject", async () => {
    const error = await validationErrorFor({});
    expect(error.errors.userId?.kind).toBe("required");
    expect(error.errors.subject?.kind).toBe("required");
  });

  it("references User for ownership, assignment, and message senders", async () => {
    expect(SupportTicket.schema.path("userId")?.options.ref).toBe("User");
    expect(SupportTicket.schema.path("assignedTo")?.options.ref).toBe("User");

    const messageSchema = (
      SupportTicket.schema.path("messages") as unknown as {
        schema: mongoose.Schema;
      }
    ).schema;
    expect(messageSchema.path("senderId")?.options.ref).toBe("User");
  });

  it("rejects invalid ObjectId references", async () => {
    const error = await validationErrorFor({
      ...validInput(),
      userId: "bad",
      assignedTo: "bad",
    });
    expect(error.errors.userId?.kind).toBe("ObjectId");
    expect(error.errors.assignedTo?.kind).toBe("ObjectId");
  });

  it("accepts all approved status and priority values and rejects others", async () => {
    for (const status of SUPPORT_TICKET_STATUSES) {
      await expect(
        new SupportTicket(validInput({ status })).validate(),
      ).resolves.toBeUndefined();
    }
    for (const priority of SUPPORT_TICKET_PRIORITIES) {
      await expect(
        new SupportTicket(validInput({ priority })).validate(),
      ).resolves.toBeUndefined();
    }

    const statusError = await validationErrorFor(
      validInput({ status: "new" as never }),
    );
    expect(statusError.errors.status?.kind).toBe("enum");
    const priorityError = await validationErrorFor(
      validInput({ priority: "critical" as never }),
    );
    expect(priorityError.errors.priority?.kind).toBe("enum");
  });

  it("validates embedded message fields, sender role, and content limits", async () => {
    const ticket = new SupportTicket(
      validInput({
        assignedTo: AGENT_ID,
        category: "  billing  ",
        messages: [
          validMessage({ content: "  Synthetic support message  " }),
          validMessage({ senderRole: "admin", content: "Synthetic reply" }),
        ],
        lastMessageAt: new Date("2030-01-01T01:00:00.000Z"),
      }),
    );
    await expect(ticket.validate()).resolves.toBeUndefined();
    expect(ticket.category).toBe("billing");
    expect(ticket.messages[0]?.content).toBe("Synthetic support message");

    const badMessage = await validationErrorFor(
      validInput({
        messages: [
          validMessage({
            senderId: "bad" as never,
            senderRole: "superuser" as never,
            content: "",
          }),
        ],
      }),
    );
    expect(
      Object.keys(badMessage.errors).some((path) =>
        path.startsWith("messages.0."),
      ),
    ).toBe(true);

    const tooLong = await validationErrorFor(
      validInput({
        messages: [
          validMessage({
            content: "x".repeat(SUPPORT_MESSAGE_CONTENT_MAX_LENGTH + 1),
          }),
        ],
      }),
    );
    expect(
      Object.keys(tooLong.errors).some((path) =>
        path.startsWith("messages.0.content"),
      ),
    ).toBe(true);
  });

  it("enforces the embedded message count limit", async () => {
    const messages = Array.from(
      { length: SUPPORT_TICKET_MESSAGES_MAX_COUNT + 1 },
      () => validMessage(),
    );
    const error = await validationErrorFor(validInput({ messages }));
    expect(error.errors.messages?.kind).toBe("user defined");

    const atLimit = new SupportTicket(
      validInput({
        messages: Array.from(
          { length: SUPPORT_TICKET_MESSAGES_MAX_COUNT },
          () => validMessage(),
        ),
      }),
    );
    await expect(atLimit.validate()).resolves.toBeUndefined();
  });

  it("trims subject and enforces subject length limit", async () => {
    const ticket = new SupportTicket(
      validInput({ subject: "  Synthetic subject  " }),
    );
    expect(ticket.subject).toBe("Synthetic subject");

    const tooLong = await validationErrorFor(
      validInput({
        subject: "x".repeat(SUPPORT_TICKET_SUBJECT_MAX_LENGTH + 1),
      }),
    );
    expect(tooLong.errors.subject?.kind).toBe("maxlength");
  });
});
