import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { NotificationService } from "../src/notifications/notificationService.js";
import { SupportService } from "../src/support/supportService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryNotificationRepository } from "./helpers/inMemoryNotificationRepository.js";
import { InMemorySupportRepository } from "./helpers/inMemorySupportRepository.js";

const NOW = new Date("2026-08-05T10:00:00.000Z");
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) continue;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

interface TestContext {
  baseUrl: string;
  authRepository: InMemoryAuthRepository;
  notificationRepository: InMemoryNotificationRepository;
  notificationService: NotificationService;
  supportRepository: InMemorySupportRepository;
  seedUser: (role: "admin" | "operator" | "patient") => Promise<{
    id: string;
    token: string;
  }>;
}

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const notificationRepository = new InMemoryNotificationRepository();
  const notificationService = new NotificationService({
    repository: notificationRepository,
    now,
  });
  const supportRepository = new InMemorySupportRepository();
  const supportService = new SupportService({
    repository: supportRepository,
    users: authRepository,
    notifier: notificationService,
    now,
  });
  const authService = new AuthService({ repository: authRepository, config, now });
  const app = createApp({
    config,
    repository: authRepository,
    authService,
    notificationRepository,
    notificationService,
    supportRepository,
    supportService,
    authRateLimit: { limit: 10_000, windowMs: 60_000 },
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  openServers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP port.");
  }
  const seedUser: TestContext["seedUser"] = async (role) => {
    const suffix = new Types.ObjectId().toHexString();
    const user = await authRepository.createUser({
      name: `Synthetic ${role} ${suffix}`,
      email: `${role}-${suffix}@example.test`,
      role,
      status: "active",
      emailVerified: true,
    });
    const session = await authService.issueSessionForUser(user);
    return { id: user.id, token: session.accessToken };
  };
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    authRepository,
    notificationRepository,
    notificationService,
    supportRepository,
    seedUser,
  };
}

interface HttpResult {
  status: number;
  body: unknown;
  text: string;
}

async function request(
  baseUrl: string,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
    },
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });
  const text = await response.text();
  const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: response.status, body, text };
}

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({ success: false, error: { code } });
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

describe("in-app notification and support ticket HTTP endpoints", () => {
  it("lists, paginates, filters, and marks only the caller's notifications", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const other = await context.seedUser("patient");
    const operator = await context.seedUser("operator");

    await context.notificationService.notify({
      userId: patient.id,
      type: "appointment",
      title: "First notification",
      message: "Synthetic first notification body.",
      relatedEntityType: "Appointment",
      relatedEntityId: new Types.ObjectId().toHexString(),
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await context.notificationService.notify({
      userId: patient.id,
      type: "payment",
      title: "Second notification",
      message: "Synthetic second notification body.",
    });
    await context.notificationService.notify({
      userId: other.id,
      type: "system",
      title: "Other user notification",
      message: "Synthetic other body.",
    });

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/notifications"),
      401,
      "AUTH_REQUIRED",
    );

    const listed = await request(
      context.baseUrl,
      "GET",
      "/api/v1/notifications?page=1&limit=1",
      { token: patient.token },
    );
    expect(listed.status).toBe(200);
    const page = dataOf<{
      items: Array<{ id: string; title: string; isRead: boolean }>;
      pagination: { totalItems: number; totalPages: number; hasNextPage: boolean };
      unreadCount: number;
    }>(listed);
    expect(page.pagination).toMatchObject({
      totalItems: 2,
      totalPages: 2,
      hasNextPage: true,
    });
    expect(page.unreadCount).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(listed.text).not.toContain(other.id);

    const unreadCount = await request(
      context.baseUrl,
      "GET",
      "/api/v1/notifications/unread-count",
      { token: patient.token },
    );
    expect(dataOf<{ unreadCount: number }>(unreadCount).unreadCount).toBe(2);

    const target = page.items[0]!;
    expectError(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/notifications/${target.id}`,
        { token: other.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `/api/v1/notifications/${target.id}/read`,
        { token: other.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const read = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/notifications/${target.id}/read`,
      { token: patient.token },
    );
    expect(read.status).toBe(200);
    expect(
      dataOf<{ notification: { isRead: boolean; readAt?: string } }>(read)
        .notification,
    ).toMatchObject({ isRead: true });
    expect(
      dataOf<{ notification: { readAt?: string } }>(read).notification.readAt,
    ).toBeDefined();

    const unreadOnly = await request(
      context.baseUrl,
      "GET",
      "/api/v1/notifications?unread=true",
      { token: patient.token },
    );
    const unreadPage = dataOf<{
      items: Array<{ id: string }>;
      unreadCount: number;
    }>(unreadOnly);
    expect(unreadPage.items).toHaveLength(1);
    expect(unreadPage.items[0]?.id).not.toBe(target.id);
    expect(unreadPage.unreadCount).toBe(1);

    const readAll = await request(
      context.baseUrl,
      "POST",
      "/api/v1/notifications/read-all",
      { token: patient.token },
    );
    expect(readAll.status).toBe(200);
    expect(
      dataOf<{ updatedCount: number; unreadCount: number }>(readAll),
    ).toEqual({ updatedCount: 1, unreadCount: 0 });

    const operatorList = await request(
      context.baseUrl,
      "GET",
      "/api/v1/notifications",
      { token: operator.token },
    );
    expect(dataOf<{ items: unknown[] }>(operatorList).items).toEqual([]);
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/support-tickets"),
      401,
      "AUTH_REQUIRED",
    );
  });

  it("enforces support ticket ownership, validation bounds, admin workflow, and audit", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const otherPatient = await context.seedUser("patient");
    const operator = await context.seedUser("operator");
    const admin = await context.seedUser("admin");

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/support-tickets", {
        token: admin.token,
        body: { subject: "Admin self ticket", message: "Synthetic" },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/support-tickets", {
        token: patient.token,
        body: { subject: "x".repeat(201), message: "Synthetic" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/support-tickets", {
        token: patient.token,
        body: { subject: "Valid", message: "x".repeat(5001) },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/support-tickets", {
        token: patient.token,
        body: { subject: "Valid", message: "   " },
      }),
      400,
      "VALIDATION_ERROR",
    );

    const created = await request(
      context.baseUrl,
      "POST",
      "/api/v1/support-tickets",
      {
        token: patient.token,
        body: {
          subject: "Synthetic appointment question",
          category: "appointments",
          message: "Synthetic initial support message.",
        },
      },
    );
    expect(created.status).toBe(201);
    const ticket = dataOf<{
      ticket: {
        id: string;
        status: string;
        priority: string;
        userId: string;
        messages: Array<{ content: string; senderRole: string }>;
        messageCount: number;
      };
    }>(created).ticket;
    expect(ticket).toMatchObject({
      status: "open",
      priority: "medium",
      userId: patient.id,
      messageCount: 1,
    });
    expect(ticket.messages[0]).toMatchObject({
      content: "Synthetic initial support message.",
      senderRole: "patient",
    });
    expect(
      context.supportRepository.audits.map((audit) => audit.action),
    ).toContain("support.ticket_created");

    expectError(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/support-tickets/${ticket.id}`,
        { token: otherPatient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/support-tickets/${ticket.id}/messages`,
        { token: otherPatient.token, body: { content: "Synthetic intrusion." } },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const ownMessage = await request(
      context.baseUrl,
      "POST",
      `/api/v1/support-tickets/${ticket.id}/messages`,
      {
        token: patient.token,
        body: { content: "Synthetic follow-up from patient." },
      },
    );
    expect(ownMessage.status).toBe(201);
    expect(
      dataOf<{ ticket: { messageCount: number } }>(ownMessage).ticket
        .messageCount,
    ).toBe(2);

    const operatorTicket = await request(
      context.baseUrl,
      "POST",
      "/api/v1/support-tickets",
      {
        token: operator.token,
        body: { subject: "Synthetic operator ticket", message: "Synthetic" },
      },
    );
    expect(operatorTicket.status).toBe(201);
    expect(
      dataOf<{ ticket: { messages: Array<{ senderRole: string }> } }>(
        operatorTicket,
      ).ticket.messages[0]?.senderRole,
    ).toBe("operator");
    const patientList = await request(
      context.baseUrl,
      "GET",
      "/api/v1/support-tickets",
      { token: patient.token },
    );
    expect(
      dataOf<{ items: Array<{ id: string }> }>(patientList).items.map(
        (item) => item.id,
      ),
    ).toEqual([ticket.id]);

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/admin/support-tickets", {
        token: patient.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    const adminList = await request(
      context.baseUrl,
      "GET",
      "/api/v1/admin/support-tickets?status=open&page=1&limit=1",
      { token: admin.token },
    );
    expect(adminList.status).toBe(200);
    expect(
      dataOf<{
        items: unknown[];
        pagination: { totalItems: number; totalPages: number };
      }>(adminList).pagination,
    ).toMatchObject({ totalItems: 2, totalPages: 2 });

    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `/api/v1/admin/support-tickets/${ticket.id}`,
        { token: admin.token, body: { assignedTo: otherPatient.id } },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `/api/v1/admin/support-tickets/${ticket.id}`,
        { token: admin.token, body: {} },
      ),
      400,
      "VALIDATION_ERROR",
    );

    const inProgress = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/admin/support-tickets/${ticket.id}`,
      {
        token: admin.token,
        body: {
          status: "in_progress",
          priority: "high",
          assignedTo: admin.id,
        },
      },
    );
    expect(inProgress.status).toBe(200);
    expect(
      dataOf<{
        ticket: { status: string; priority: string; assignedTo: string };
      }>(inProgress).ticket,
    ).toMatchObject({
      status: "in_progress",
      priority: "high",
      assignedTo: admin.id,
    });

    context.notificationRepository.failNextCreate = true;
    const adminReply = await request(
      context.baseUrl,
      "POST",
      `/api/v1/admin/support-tickets/${ticket.id}/messages`,
      { token: admin.token, body: { content: "Synthetic admin reply." } },
    );
    expect(adminReply.status).toBe(201);
    expect(
      dataOf<{ ticket: { messageCount: number } }>(adminReply).ticket
        .messageCount,
    ).toBe(3);

    const resolved = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/admin/support-tickets/${ticket.id}`,
      { token: admin.token, body: { status: "resolved" } },
    );
    expect(resolved.status).toBe(200);
    const closed = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/admin/support-tickets/${ticket.id}`,
      { token: admin.token, body: { status: "closed" } },
    );
    expect(closed.status).toBe(200);
    const closedTicket = dataOf<{
      ticket: { status: string; closedAt?: string };
    }>(closed).ticket;
    expect(closedTicket.status).toBe("closed");
    expect(closedTicket.closedAt).toBeDefined();

    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `/api/v1/admin/support-tickets/${ticket.id}`,
        { token: admin.token, body: { status: "open" } },
      ),
      409,
      "SUPPORT_TICKET_INVALID_TRANSITION",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/support-tickets/${ticket.id}/messages`,
        { token: patient.token, body: { content: "Synthetic after close." } },
      ),
      409,
      "SUPPORT_TICKET_CLOSED",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/admin/support-tickets/${ticket.id}/messages`,
        { token: admin.token, body: { content: "Synthetic admin after close." } },
      ),
      409,
      "SUPPORT_TICKET_CLOSED",
    );

    const actions = context.supportRepository.audits.map(
      (audit) => audit.action,
    );
    expect(actions.filter((action) => action === "support.ticket_created")).toHaveLength(2);
    expect(actions.filter((action) => action === "support.message_added")).toHaveLength(2);
    expect(actions.filter((action) => action === "support.ticket_updated")).toHaveLength(3);
    expect(
      context.supportRepository.audits.every(
        (audit) => audit.redactedSummary.length > 0,
      ),
    ).toBe(true);
  });

  it("rejects a message when the embedded message bound is exhausted", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const now = new Date();
    context.supportRepository.tickets.push({
      id: new Types.ObjectId().toHexString(),
      userId: patient.id,
      subject: "Bound test",
      status: "open",
      priority: "medium",
      messages: Array.from({ length: 200 }, (_, index) => ({
        id: new Types.ObjectId().toHexString(),
        senderId: patient.id,
        senderRole: "patient" as const,
        content: `Synthetic message ${index}`,
        createdAt: now,
      })),
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const ticketId = context.supportRepository.tickets[0]!.id;
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/support-tickets/${ticketId}/messages`,
        { token: patient.token, body: { content: "Synthetic overflow." } },
      ),
      409,
      "SUPPORT_TICKET_MESSAGE_LIMIT_REACHED",
    );
    expect(context.supportRepository.tickets[0]!.messages).toHaveLength(200);
  });
});
