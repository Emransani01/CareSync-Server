import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { AIConversationService } from "../src/ai/aiConversationService.js";
import type {
  AIGenerateResult,
  AIProvider,
} from "../src/ai/aiProvider.js";
import { MockAIProvider } from "../src/ai/mockAIProvider.js";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAIConversationRepository } from "./helpers/inMemoryAIConversationRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const NOW = new Date("2026-09-02T09:00:00.000Z");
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
  aiRepository: InMemoryAIConversationRepository;
  seedUser: (role: "admin" | "operator" | "patient") => Promise<{ id: string; token: string }>;
}

async function startTestApp(options: {
  provider?: AIProvider;
  privacyApproval?: boolean;
  maxRequestsPerWindow?: number;
} = {}): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const aiRepository = new InMemoryAIConversationRepository();
  const authService = new AuthService({ repository: authRepository, config, now });
  const provider = options.provider ?? new MockAIProvider();
  const aiService = new AIConversationService({
    repository: aiRepository,
    provider,
    ...(options.privacyApproval !== undefined
      ? { privacyApproval: options.privacyApproval }
      : {}),
    ...(options.maxRequestsPerWindow !== undefined
      ? { maxRequestsPerWindow: options.maxRequestsPerWindow }
      : {}),
    now,
  });
  const app = createApp({
    config,
    repository: authRepository,
    authService,
    aiConversationRepository: aiRepository,
    aiConversationService: aiService,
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
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    authRepository,
    aiRepository,
    seedUser: async (role) => {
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
    },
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
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: text.length > 0 ? JSON.parse(text) : undefined, text };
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

describe("AI conversation HTTP endpoints", () => {
  it("scopes patient conversations, persists safe exchanges, and enforces auth and ownership", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const otherPatient = await context.seedUser("patient");
    const operator = await context.seedUser("operator");
    const admin = await context.seedUser("admin");

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/ai/conversations"),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/ai/conversations", {
        token: operator.token,
        body: {},
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/ai/conversations", { token: admin.token }),
      403,
      "AUTH_FORBIDDEN",
    );

    const createdResult = await request(
      context.baseUrl,
      "POST",
      "/api/v1/ai/conversations",
      { token: patient.token, body: { title: "Synthetic health question" } },
    );
    expect(createdResult.status).toBe(201);
    const created = dataOf<{ conversation: { id: string; messageCount: number } }>(
      createdResult,
    ).conversation;
    expect(created.messageCount).toBe(0);

    const replyResult = await request(
      context.baseUrl,
      "POST",
      `/api/v1/ai/conversations/${created.id}/messages`,
      {
        token: patient.token,
        body: { content: "I have a fever and a cold. What general measures help?" },
      },
    );
    expect(replyResult.status).toBe(201);
    const reply = dataOf<{
      conversation: {
        id: string;
        messageCount: number;
        messages: Array<{ role: string; content: string; disclaimerShown: boolean }>;
      };
    }>(replyResult).conversation;
    expect(reply.messageCount).toBe(2);
    expect(reply.messages[1]?.role).toBe("assistant");
    expect(reply.messages[1]?.disclaimerShown).toBe(true);
    expect(reply.messages[1]?.content).toContain("not a medical diagnosis or prescription");

    const emergencyResult = await request(
      context.baseUrl,
      "POST",
      `/api/v1/ai/conversations/${created.id}/messages`,
      {
        token: patient.token,
        body: { content: "I have severe chest pain and difficulty breathing." },
      },
    );
    expect(emergencyResult.status).toBe(201);
    const emergency = dataOf<{
      conversation: { messages: Array<{ emergencyDetected: boolean; content: string }> };
    }>(emergencyResult).conversation;
    expect(emergency.messages[3]?.emergencyDetected).toBe(true);
    expect(emergency.messages[3]?.content).toContain("999");

    const listed = await request(context.baseUrl, "GET", "/api/v1/ai/conversations", {
      token: patient.token,
    });
    expect(listed.status).toBe(200);
    const listData = dataOf<{
      items: Array<{ id: string; messageCount: number }>;
      pagination: { totalItems: number };
    }>(listed);
    expect(listData.items).toEqual([expect.objectContaining({ id: created.id, messageCount: 4 })]);
    expect(listData.pagination.totalItems).toBe(1);
    expect(listed.text).not.toContain("chest pain");
    expect(listed.text).not.toContain("fever");

    const fetched = await request(
      context.baseUrl,
      "GET",
      `/api/v1/ai/conversations/${created.id}`,
      { token: patient.token },
    );
    expect(fetched.status).toBe(200);
    expect(fetched.text).toContain("fever");

    expectError(
      await request(context.baseUrl, "GET", `/api/v1/ai/conversations/${created.id}`, {
        token: otherPatient.token,
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/ai/conversations/${created.id}/messages`,
        { token: otherPatient.token, body: { content: "Hello" } },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "GET", `/api/v1/ai/conversations/${created.id}`, {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/ai/conversations", {
        token: patient.token,
        body: { unexpected: true },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/ai/conversations/${created.id}/messages`,
        { token: patient.token, body: { content: "   " } },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expect(JSON.stringify(context.aiRepository.audits)).not.toContain("chest pain");
    expect(JSON.stringify(context.aiRepository.audits)).not.toContain("fever");
  });

  it("deletes owned conversations end-to-end with owner scoping, audit logging, and non-enumeration", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const otherPatient = await context.seedUser("patient");
    const operator = await context.seedUser("operator");
    const admin = await context.seedUser("admin");

    const created = dataOf<{ conversation: { id: string } }>(
      await request(context.baseUrl, "POST", "/api/v1/ai/conversations", {
        token: patient.token,
        body: { title: "Synthetic deletion target" },
      }),
    ).conversation;
    const sent = await request(
      context.baseUrl,
      "POST",
      `/api/v1/ai/conversations/${created.id}/messages`,
      {
        token: patient.token,
        body: { content: "Synthetic private symptom for deletion" },
      },
    );
    expect(sent.status).toBe(201);

    const target = `/api/v1/ai/conversations/${created.id}`;
    expectError(
      await request(context.baseUrl, "DELETE", target),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "DELETE", target, { token: otherPatient.token }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "DELETE", target, { token: operator.token }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "DELETE", target, { token: admin.token }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(
        context.baseUrl,
        "DELETE",
        "/api/v1/ai/conversations/not-an-object-id",
        { token: patient.token },
      ),
      400,
      "VALIDATION_ERROR",
    );
    expect(context.aiRepository.conversations).toHaveLength(1);

    const deleted = await request(context.baseUrl, "DELETE", target, {
      token: patient.token,
    });
    expect(deleted.status).toBe(200);
    expect(dataOf(deleted)).toEqual({
      conversationId: created.id,
      deleted: true,
    });
    expect(context.aiRepository.conversations).toHaveLength(0);

    expectError(
      await request(context.baseUrl, "GET", target, { token: patient.token }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(
        context.baseUrl,
        "POST",
        `/api/v1/ai/conversations/${created.id}/messages`,
        { token: patient.token, body: { content: "Hello again" } },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(context.baseUrl, "DELETE", target, { token: patient.token }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    const listed = await request(
      context.baseUrl,
      "GET",
      "/api/v1/ai/conversations",
      { token: patient.token },
    );
    expect(listed.status).toBe(200);
    expect(
      dataOf<{ items: unknown[]; pagination: { totalItems: number } }>(listed),
    ).toMatchObject({ items: [], pagination: { totalItems: 0 } });

    const deleteAudits = context.aiRepository.audits.filter(
      (entry) => entry.action === "ai.conversation_deleted",
    );
    expect(deleteAudits).toHaveLength(1);
    expect(deleteAudits[0]).toMatchObject({
      actorId: patient.id,
      actorRole: "patient",
      entityId: created.id,
    });
    const auditText = JSON.stringify(context.aiRepository.audits);
    expect(auditText).not.toContain("Synthetic private symptom for deletion");
    expect(auditText).not.toContain("Synthetic deletion target");
  });

  it("rejects external providers until privacy approval and enforces AI rate limits", async () => {
    let providerCalls = 0;
    const provider: AIProvider = {
      providerName: "blocked-external-ai",
      modelName: "external-model",
      external: true,
      async generateReply(): Promise<AIGenerateResult> {
        providerCalls += 1;
        return { content: "Should never be reached." };
      },
    };
    const blocked = await startTestApp({ provider, privacyApproval: false });
    const patient = await blocked.seedUser("patient");
    const conversation = dataOf<{ conversation: { id: string } }>(
      await request(blocked.baseUrl, "POST", "/api/v1/ai/conversations", {
        token: patient.token,
        body: {},
      }),
    ).conversation;
    expectError(
      await request(
        blocked.baseUrl,
        "POST",
        `/api/v1/ai/conversations/${conversation.id}/messages`,
        { token: patient.token, body: { content: "General wellness question" } },
      ),
      503,
      "AI_EXTERNAL_PROVIDER_NOT_APPROVED",
    );
    expect(providerCalls).toBe(0);
    expect(blocked.aiRepository.conversations[0]?.messages).toHaveLength(0);

    const limited = await startTestApp({ maxRequestsPerWindow: 2 });
    const limitedPatient = await limited.seedUser("patient");
    const limitedConversation = dataOf<{ conversation: { id: string } }>(
      await request(limited.baseUrl, "POST", "/api/v1/ai/conversations", {
        token: limitedPatient.token,
        body: {},
      }),
    ).conversation;
    for (let index = 0; index < 2; index += 1) {
      const ok = await request(
        limited.baseUrl,
        "POST",
        `/api/v1/ai/conversations/${limitedConversation.id}/messages`,
        { token: limitedPatient.token, body: { content: `Synthetic request ${index}` } },
      );
      expect(ok.status).toBe(201);
    }
    expectError(
      await request(
        limited.baseUrl,
        "POST",
        `/api/v1/ai/conversations/${limitedConversation.id}/messages`,
        { token: limitedPatient.token, body: { content: "Synthetic third request" } },
      ),
      429,
      "AI_RATE_LIMITED",
    );
  });
});
