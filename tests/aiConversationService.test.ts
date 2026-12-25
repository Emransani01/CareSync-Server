import { describe, expect, it } from "vitest";

import {
  AI_DISCLAIMER,
  AI_EMERGENCY_GUIDANCE,
  AIConversationService,
} from "../src/ai/aiConversationService.js";
import type {
  AIGenerateRequest,
  AIGenerateResult,
  AIProvider,
} from "../src/ai/aiProvider.js";
import { AIProviderRateLimitError } from "../src/ai/aiProvider.js";
import { MockAIProvider } from "../src/ai/mockAIProvider.js";
import type { DiscoveryService } from "../src/discovery/discoveryService.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryAIConversationRepository } from "./helpers/inMemoryAIConversationRepository.js";

const NOW = new Date("2026-09-02T09:00:00.000Z");
const PATIENT_ID = "64c000000000000000000001";
const OTHER_PATIENT_ID = "64c000000000000000000002";

class RecordingProvider implements AIProvider {
  public readonly providerName = "recording-provider";
  public readonly modelName = "recording-model-v1";
  public external = false;
  public requests: AIGenerateRequest[] = [];
  public response: AIGenerateResult | Error = {
    content: "General health information for education.",
  };

  async generateReply(input: AIGenerateRequest): Promise<AIGenerateResult> {
    this.requests.push({
      messages: input.messages.map((message) => ({ ...message })),
      ...(input.systemPrompt !== undefined
        ? { systemPrompt: input.systemPrompt }
        : {}),
    });
    if (this.response instanceof Error) {
      throw this.response;
    }
    return this.response;
  }
}

function makeService(options: {
  provider?: AIProvider;
  discovery?: Pick<DiscoveryService, "listDepartments" | "listOperators">;
  privacyApproval?: boolean;
  maxRequestsPerWindow?: number;
  rateWindowMs?: number;
  now?: () => Date;
} = {}) {
  const repository = new InMemoryAIConversationRepository();
  let currentNow = options.now ?? (() => NOW);
  const provider = options.provider ?? new MockAIProvider();
  const service = new AIConversationService({
    repository,
    provider,
    ...(options.discovery !== undefined
      ? { discovery: options.discovery }
      : {}),
    ...(options.privacyApproval !== undefined
      ? { privacyApproval: options.privacyApproval }
      : {}),
    ...(options.maxRequestsPerWindow !== undefined
      ? { maxRequestsPerWindow: options.maxRequestsPerWindow }
      : {}),
    ...(options.rateWindowMs !== undefined
      ? { rateWindowMs: options.rateWindowMs }
      : {}),
    now: () => currentNow(),
  });
  return {
    service,
    repository,
    provider,
    setNow: (next: () => Date) => {
      currentNow = next;
    },
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<void> {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).statusCode).toBe(statusCode);
  expect((error as AppError).code).toBe(code);
}

function pagination(totalItems: number) {
  return {
    page: 1,
    limit: 10,
    totalItems,
    totalPages: totalItems === 0 ? 0 : 1,
    hasNextPage: false,
    hasPreviousPage: false,
  };
}

function fakeDiscovery(
  options: {
    departments?: Array<{ id: string; name: string; slug: string }>;
    operators?: Array<{ id: string; name: string; experienceYears?: number }>;
    fail?: boolean;
    calls?: Array<{ method: string; query: unknown }>;
  } = {},
): Pick<DiscoveryService, "listDepartments" | "listOperators"> {
  return {
    async listDepartments(query: unknown) {
      options.calls?.push({ method: "listDepartments", query });
      if (options.fail) {
        throw new Error("Synthetic discovery outage");
      }
      const items = options.departments ?? [];
      return { items, pagination: pagination(items.length) };
    },
    async listOperators(query: unknown) {
      options.calls?.push({ method: "listOperators", query });
      if (options.fail) {
        throw new Error("Synthetic discovery outage");
      }
      const items = options.operators ?? [];
      return { items, pagination: pagination(items.length) };
    },
  } as unknown as Pick<DiscoveryService, "listDepartments" | "listOperators">;
}

describe("AIConversationService orchestration and safety", () => {  it("persists conversation exchanges with disclaimers and excludes raw message content from audit summaries", async () => {
    const provider = new RecordingProvider();
    const { service, repository } = makeService({ provider });
    const conversation = await service.createConversation(PATIENT_ID, {
      title: "Synthetic private question",
    });
    expect(conversation).toMatchObject({
      userId: PATIENT_ID,
      title: "Synthetic private question",
      provider: "recording-provider",
      model: "recording-model-v1",
      messageCount: 0,
    });

    const updated = await service.sendMessage(PATIENT_ID, conversation.id, {
      content: "What general advice helps with a mild cold?",
    });
    expect(updated.messageCount).toBe(2);
    expect(updated.messages[0]).toMatchObject({
      role: "user",
      content: "What general advice helps with a mild cold?",
      disclaimerShown: false,
    });
    expect(updated.messages[1]?.role).toBe("assistant");
    expect(updated.messages[1]?.content).toContain("General health information for education.");
    expect(updated.messages[1]?.content).toContain(AI_DISCLAIMER);
    expect(updated.messages[1]?.disclaimerShown).toBe(true);
    expect(updated.messages[1]?.safetyFlags).toEqual(
      expect.arrayContaining(["disclaimer_shown", "non_diagnostic"]),
    );
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]?.messages).toEqual([
      { role: "user", content: "What general advice helps with a mild cold?" },
    ]);
    const systemPrompt = provider.requests[0]?.systemPrompt ?? "";
    expect(systemPrompt).toContain("Never claim a definitive diagnosis");
    expect(systemPrompt).toContain("never prescribe medication");
    expect(systemPrompt).toContain("professional medical advice");
    expect(systemPrompt).not.toContain(PATIENT_ID);

    const auditText = JSON.stringify(repository.audits);
    expect(auditText).not.toContain("mild cold");
    expect(auditText).not.toContain("Synthetic private question");
    expect(auditText).not.toContain("General health information");
    expect(repository.audits.map((entry) => entry.action)).toEqual([
      "ai.conversation_created",
      "ai.messages_exchanged",
    ]);

    const listed = await service.listMyConversations(PATIENT_ID, { page: "1", limit: "10" });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ id: conversation.id, messageCount: 2 });
    expect(JSON.stringify(listed)).not.toContain("mild cold");
    expect(JSON.stringify(listed)).not.toContain("messages");
  });

  it("returns immediate emergency guidance without calling the provider", async () => {
    const provider = new RecordingProvider();
    const { service, repository } = makeService({ provider });
    const conversation = await service.createConversation(PATIENT_ID, {});
    const updated = await service.sendMessage(PATIENT_ID, conversation.id, {
      content: "I have severe chest pain and cannot breathe.",
    });
    expect(provider.requests).toHaveLength(0);
    const assistant = updated.messages[1]!;
    expect(assistant.emergencyDetected).toBe(true);
    expect(assistant.disclaimerShown).toBe(true);
    expect(assistant.content).toContain(AI_EMERGENCY_GUIDANCE);
    expect(assistant.content).toContain(AI_DISCLAIMER);
    expect(assistant.content).not.toContain("diagnosis:");
    expect(assistant.safetyFlags).toEqual(
      expect.arrayContaining(["emergency_detected", "emergency_guidance", "disclaimer_shown"]),
    );
    expect(updated.messages[0]?.emergencyDetected).toBe(true);
    expect(updated.messages[0]?.safetyFlags).toContain("emergency_detected");
    expect(repository.audits[1]?.redactedSummary).toContain("emergencyDetected=true");
    expect(JSON.stringify(repository.audits)).not.toContain("chest pain");
  });

  it("grounds triage recommendations in real departments and available specialists", async () => {
    const provider = new RecordingProvider();
    const calls: Array<{ method: string; query: unknown }> = [];
    const discovery = fakeDiscovery({
      departments: [
        { id: "dept-card", name: "Cardiology", slug: "cardiology" },
      ],
      operators: [
        { id: "op-1", name: "Dr. Ayesha Rahman", experienceYears: 12 },
      ],
      calls,
    });
    const { service } = makeService({ provider, discovery });
    const conversation = await service.createConversation(PATIENT_ID, {});
    const updated = await service.sendMessage(PATIENT_ID, conversation.id, {
      content: "I have palpitations and high blood pressure.",
    });

    const assistant = updated.messages[1]!;
    expect(assistant.content).toContain("Recommended department: Cardiology.");
    expect(assistant.content).toContain("Available CareSync specialists:");
    expect(assistant.content).toContain("Dr. Ayesha Rahman");
    expect(assistant.content).toContain("12 years of experience");
    expect(assistant.content).toContain(AI_DISCLAIMER);
    expect(assistant.safetyFlags).toEqual(
      expect.arrayContaining(["department_recommended", "specialists_suggested"]),
    );
    expect(calls[0]).toMatchObject({
      method: "listDepartments",
      query: { q: "cardio" },
    });
    expect(calls[1]).toMatchObject({
      method: "listOperators",
      query: { departmentId: "dept-card" },
    });
  });

  it("omits specialist suggestions when none are available and degrades safely on directory failure", async () => {
    const provider = new RecordingProvider();
    const noSpecialists = await (async () => {
      const { service } = makeService({
        provider,
        discovery: fakeDiscovery({
          departments: [
            { id: "dept-neuro", name: "Neurology", slug: "neurology" },
          ],
          operators: [],
        }),
      });
      const conversation = await service.createConversation(PATIENT_ID, {});
      return service.sendMessage(PATIENT_ID, conversation.id, {
        content: "I have had a headache and dizziness.",
      });
    })();
    const noSpecialistAssistant = noSpecialists.messages[1]!;
    expect(noSpecialistAssistant.content).toContain(
      "Recommended department: Neurology.",
    );
    expect(noSpecialistAssistant.content).not.toContain(
      "Available CareSync specialists:",
    );
    expect(noSpecialistAssistant.safetyFlags).toContain(
      "department_recommended",
    );
    expect(noSpecialistAssistant.safetyFlags).not.toContain(
      "specialists_suggested",
    );

    const { service: failingService } = makeService({
      provider,
      discovery: fakeDiscovery({ fail: true }),
    });
    const failingConversation = await failingService.createConversation(
      PATIENT_ID,
      {},
    );
    const degraded = await failingService.sendMessage(
      PATIENT_ID,
      failingConversation.id,
      { content: "I have a rash and itching." },
    );
    const degradedAssistant = degraded.messages[1]!;
    expect(degradedAssistant.content).toContain(
      "General health information for education.",
    );
    expect(degradedAssistant.content).toContain(AI_DISCLAIMER);
    expect(degradedAssistant.safetyFlags).not.toContain(
      "department_recommended",
    );
  });

  it("does not query the directory for emergency messages", async () => {
    const provider = new RecordingProvider();
    const calls: Array<{ method: string; query: unknown }> = [];
    const { service } = makeService({
      provider,
      discovery: fakeDiscovery({ calls }),
    });
    const conversation = await service.createConversation(PATIENT_ID, {});
    const updated = await service.sendMessage(PATIENT_ID, conversation.id, {
      content: "I have severe chest pain and cannot breathe.",
    });
    expect(updated.messages[1]?.content).toContain(AI_EMERGENCY_GUIDANCE);
    expect(updated.messages[1]?.content).not.toContain(
      "Recommended department",
    );
    expect(calls).toHaveLength(0);
  });

  it("flags diagnosis and prescription requests and never returns prohibited provider output", async () => {
    const provider = new RecordingProvider();
    provider.response = {
      content:
        "You definitely have diabetes. I prescribe metformin 500mg three times daily.",
    };
    const { service } = makeService({ provider });
    const conversation = await service.createConversation(PATIENT_ID, {});
    const updated = await service.sendMessage(PATIENT_ID, conversation.id, {
      content: "Do I have diabetes? Can you prescribe medicine for me?",
    });
    expect(updated.messages[0]?.safetyFlags).toEqual(
      expect.arrayContaining([
        "diagnosis_request_flagged",
        "prescription_request_flagged",
      ]),
    );
    const assistant = updated.messages[1]!;
    expect(assistant.safetyFlags).toEqual(
      expect.arrayContaining(["unsafe_output_blocked", "disclaimer_shown", "non_diagnostic"]),
    );
    expect(assistant.content).toContain("cannot provide a diagnosis or prescribe");
    expect(assistant.content).not.toContain("You definitely have diabetes");
    expect(assistant.content).not.toContain("metformin 500mg");
    expect(assistant.content).toContain(AI_DISCLAIMER);
  });

  it("blocks external providers until explicit privacy approval and sends no patient identifiers", async () => {
    const provider = new RecordingProvider();
    provider.external = true;
    const blocked = makeService({ provider, privacyApproval: false });
    const conversation = await blocked.service.createConversation(PATIENT_ID, {});
    await expectAppError(
      blocked.service.sendMessage(PATIENT_ID, conversation.id, {
        content: "Tell me about hydration.",
      }),
      503,
      "AI_EXTERNAL_PROVIDER_NOT_APPROVED",
    );
    expect(provider.requests).toHaveLength(0);
    expect(blocked.repository.conversations[0]?.messages).toHaveLength(0);
    expect(blocked.repository.audits.map((entry) => entry.action)).toEqual([
      "ai.conversation_created",
    ]);

    const approved = makeService({ provider, privacyApproval: true });
    const approvedConversation = await approved.service.createConversation(
      "patient-private@example.test",
      {},
    );
    const updated = await approved.service.sendMessage(
      "patient-private@example.test",
      approvedConversation.id,
      { content: "Tell me about hydration." },
    );
    expect(updated.messageCount).toBe(2);
    expect(provider.requests).toHaveLength(1);
    const sentPayload = JSON.stringify(provider.requests[0]);
    expect(sentPayload).not.toContain("patient-private@example.test");
    expect(sentPayload).not.toContain("userId");
    expect(sentPayload).not.toContain("appointment");
  });

  it("limits provider history to bounded recent turns and keeps provider errors safe", async () => {
    const provider = new RecordingProvider();
    const { service, repository } = makeService({ provider });
    const conversation = await service.createConversation(PATIENT_ID, {});
    for (let index = 0; index < 12; index += 1) {
      await service.sendMessage(PATIENT_ID, conversation.id, {
        content: `Synthetic turn ${index}`,
      });
    }
    expect(provider.requests).toHaveLength(12);
    expect(provider.requests[11]?.messages).toHaveLength(21);
    expect(provider.requests[11]?.messages[0]?.content).toBe("Synthetic turn 1");

    provider.response = new Error("Synthetic provider outage with secret-key=abc123");
    const beforeCount = repository.conversations[0]!.messages.length;
    await expectAppError(
      service.sendMessage(PATIENT_ID, conversation.id, {
        content: "Synthetic failing turn",
      }),
      502,
      "AI_PROVIDER_UNAVAILABLE",
    );
    expect(repository.conversations[0]!.messages).toHaveLength(beforeCount);
    expect(repository.audits).toHaveLength(13);

    provider.response = { content: "   " };
    await expectAppError(
      service.sendMessage(PATIENT_ID, conversation.id, {
        content: "Synthetic empty turn",
      }),
      502,
      "AI_PROVIDER_UNAVAILABLE",
    );
  });

  it("maps provider rate limits to the assistant rate-limit error", async () => {
    const provider = new RecordingProvider();
    provider.response = new AIProviderRateLimitError();
    const { service } = makeService({ provider });
    const conversation = await service.createConversation(PATIENT_ID, {});
    await expectAppError(
      service.sendMessage(PATIENT_ID, conversation.id, {
        content: "Synthetic rate-limited turn",
      }),
      429,
      "AI_RATE_LIMITED",
    );
  });

  it("enforces per-user rate limits using an injectable clock", async () => {
    let tick = 0;
    const provider = new RecordingProvider();
    const { service } = makeService({
      provider,
      maxRequestsPerWindow: 2,
      rateWindowMs: 60_000,
      now: () => new Date(NOW.getTime() + tick),
    });
    const conversation = await service.createConversation(PATIENT_ID, {});
    const otherConversation = await service.createConversation(OTHER_PATIENT_ID, {});
    await service.sendMessage(PATIENT_ID, conversation.id, { content: "First request" });
    await service.sendMessage(PATIENT_ID, conversation.id, { content: "Second request" });
    await expectAppError(
      service.sendMessage(PATIENT_ID, conversation.id, { content: "Third request" }),
      429,
      "AI_RATE_LIMITED",
    );
    const other = await service.sendMessage(OTHER_PATIENT_ID, otherConversation.id, {
      content: "Other user's first request",
    });
    expect(other.messageCount).toBe(2);

    tick = 60_001;
    const afterWindow = await service.sendMessage(PATIENT_ID, conversation.id, {
      content: "After window",
    });
    expect(afterWindow.messageCount).toBe(6);
  });

  it("enforces ownership, bounded message count, and request validation without leaking existence", async () => {
    const { service, repository } = makeService();
    const conversation = await service.createConversation(PATIENT_ID, {});
    await expectAppError(
      service.getMyConversation(OTHER_PATIENT_ID, conversation.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.sendMessage(OTHER_PATIENT_ID, conversation.id, { content: "Hello" }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.getMyConversation(PATIENT_ID, "64c000000000000000000099"),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.getMyConversation(PATIENT_ID, "not-an-object-id"),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.sendMessage(PATIENT_ID, conversation.id, { content: "   " }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.sendMessage(PATIENT_ID, conversation.id, { content: "x".repeat(10001) }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.sendMessage(PATIENT_ID, conversation.id, {
        content: "Hello",
        unexpected: "field",
      }),
      400,
      "VALIDATION_ERROR",
    );
    await expectAppError(
      service.listMyConversations(PATIENT_ID, { page: "1", limit: "51" }),
      400,
      "VALIDATION_ERROR",
    );

    const target = repository.conversations[0]!;
    target.messages = Array.from({ length: 499 }, (_value, index) => ({
      id: `m-${index}`,
      role: "user" as const,
      content: "Seed",
      safetyFlags: [],
      disclaimerShown: false,
      emergencyDetected: false,
      createdAt: NOW,
    }));
    await expectAppError(
      service.sendMessage(PATIENT_ID, conversation.id, { content: "Would exceed limit" }),
      409,
      "AI_CONVERSATION_MESSAGE_LIMIT_REACHED",
    );
    expect(target.messages).toHaveLength(499);
    expect(repository.audits.filter((entry) => entry.action === "ai.messages_exchanged")).toHaveLength(0);
  });

  it("deletes only owned conversations, hides non-owned ids, and audits without message content", async () => {
    const provider = new RecordingProvider();
    const { service, repository } = makeService({ provider });
    const conversation = await service.createConversation(PATIENT_ID, {
      title: "Synthetic private history",
    });
    await service.sendMessage(PATIENT_ID, conversation.id, {
      content: "Synthetic sensitive symptom detail",
    });
    const auditCountBeforeDelete = repository.audits.length;

    await expectAppError(
      service.deleteMyConversation(OTHER_PATIENT_ID, conversation.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.deleteMyConversation(PATIENT_ID, "not-an-object-id"),
      400,
      "VALIDATION_ERROR",
    );
    expect(repository.conversations).toHaveLength(1);
    expect(repository.audits).toHaveLength(auditCountBeforeDelete);

    const deleted = await service.deleteMyConversation(
      PATIENT_ID,
      conversation.id.toUpperCase(),
    );
    expect(deleted).toEqual({ conversationId: conversation.id, deleted: true });
    expect(repository.conversations).toHaveLength(0);
    await expectAppError(
      service.getMyConversation(PATIENT_ID, conversation.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      service.sendMessage(PATIENT_ID, conversation.id, { content: "Hello" }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    const listed = await service.listMyConversations(PATIENT_ID, {
      page: "1",
      limit: "10",
    });
    expect(listed.items).toEqual([]);

    const deleteAudits = repository.audits.filter(
      (entry) => entry.action === "ai.conversation_deleted",
    );
    expect(deleteAudits).toHaveLength(1);
    expect(deleteAudits[0]).toMatchObject({
      actorType: "user",
      actorId: PATIENT_ID,
      actorRole: "patient",
      entityType: "AIConversation",
      entityId: conversation.id,
    });
    const auditText = JSON.stringify(repository.audits);
    expect(auditText).not.toContain("Synthetic sensitive symptom detail");
    expect(auditText).not.toContain("Synthetic private history");

    // A second delete is indistinguishable from a missing conversation and
    // appends no further audit entry.
    const auditsAfterDelete = repository.audits.length;
    await expectAppError(
      service.deleteMyConversation(PATIENT_ID, conversation.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expect(repository.audits).toHaveLength(auditsAfterDelete);
  });
});
