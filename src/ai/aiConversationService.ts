import { buildAuditSummary } from "../audit/auditRedaction.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import type { DiscoveryService } from "../discovery/discoveryService.js";
import { AI_MESSAGE_CONTENT_MAX_LENGTH } from "../models/AIConversation.model.js";
import { logger } from "../utils/logger.js";
import { computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  aiConversationCreateSchema,
  aiConversationIdParamSchema,
  aiConversationListQuerySchema,
  aiMessageCreateSchema,
} from "../validation/ai.schemas.js";
import type {
  AIChatMessage,
  AIGenerateResult,
  AIProvider,
} from "./aiProvider.js";
import { AIProviderRateLimitError } from "./aiProvider.js";
import {
  aiConversationMessageLimitReached,
  aiConversationNotFound,
  aiExternalProviderNotApproved,
  aiProviderUnavailable,
  aiRateLimited,
} from "./aiErrors.js";
import {
  toAIConversationDto,
  toAIConversationSummaryDto,
  type AIConversationDto,
  type AIConversationSummaryDto,
} from "./aiDtos.js";
import type {
  AIConversationRecord,
  AIConversationRepository,
} from "./aiConversationRepository.js";

export interface AIConversationServiceDependencies {
  repository: AIConversationRepository;
  provider: AIProvider;
  /** Optional public directory used to ground triage recommendations in the database. */
  discovery?: Pick<DiscoveryService, "listDepartments" | "listOperators">;
  privacyApproval?: boolean;
  maxRequestsPerWindow?: number;
  rateWindowMs?: number;
  now?: () => Date;
}

export interface AIConversationListResult {
  items: AIConversationSummaryDto[];
  pagination: PaginationMetadata;
}

export const AI_DISCLAIMER =
  "This information is for general education only and is not a medical diagnosis or prescription. Please consult a licensed healthcare professional for personal medical advice.";

export const AI_EMERGENCY_GUIDANCE =
  "This may be a medical emergency. Please call your local emergency number (for example, 999 in Bangladesh) or go to the nearest emergency department immediately. Do not wait for an online reply.";

export const AI_SYSTEM_PROMPT =
  "You are the CareSync AI health assistant. Provide general health triage guidance only: help the user understand urgency and suggest an appropriate medical department. Never claim a definitive diagnosis, never prescribe medication or dosages, and never replace a licensed doctor. For emergencies, tell the user to seek immediate emergency care. Be concise, do not repeat patient identifiers, and always make clear that your guidance does not replace professional medical advice.";

const AI_UNSAFE_OUTPUT_FALLBACK =
  "I cannot provide a diagnosis or prescribe medication. I can share general health information, but a licensed healthcare professional should evaluate your symptoms.";

const EMERGENCY_PATTERN =
  /\b(chest pain|shortness of breath|difficulty breathing|can't breathe|cannot breathe|severe bleeding|bleeding heavily|suicide|suicidal|self[- ]harm|kill myself|unconscious|passed out|stroke|face drooping|slurred speech|weakness on one side|anaphylaxis|severe allergic reaction|throat swelling|seizure|convulsion)\b/i;

const DIAGNOSIS_REQUEST_PATTERN =
  /\b(diagnos(?:e|is)|what do i have|do i have|what disease|what condition)\b/i;

const PRESCRIPTION_REQUEST_PATTERN =
  /\b(prescrib(?:e|ed|ing)|prescription|what (?:antibiotic|medicine|medication|dose|dosage)|give me .*medicine)\b/i;

const UNSAFE_OUTPUT_PATTERN =
  /\b(you (?:definitely |probably )?have (?:a |an |the )?[a-z]|your diagnosis is|i diagnose|diagnosis:)|(?:^|[.!?]\s+)i (?:can )?prescribe\b|\btake\s+\d+\s*(?:mg|mcg|ml)\b/i;

const MAX_PROVIDER_HISTORY_TURNS = 20;

/**
 * Deterministic symptom-to-specialty hints used to query the real departments
 * collection. The first matching hint wins; no recommendation is fabricated
 * when the database has no matching department or specialist.
 */
const DEPARTMENT_HINTS: ReadonlyArray<{ pattern: RegExp; query: string }> = [
  {
    pattern:
      /\b(heart|palpitation|blood pressure|cardiac|cardiovascular|cholesterol)\b/i,
    query: "cardio",
  },
  {
    pattern:
      /\b(headache|migraine|seizure|dizz|numb|stroke|nerve|memory|tremor)\b/i,
    query: "neuro",
  },
  {
    pattern: /\b(child|infant|baby|pediatric|newborn)\b/i,
    query: "pediatric",
  },
  {
    pattern: /\b(skin|rash|itch|acne|eczema|hair loss)\b/i,
    query: "derma",
  },
  {
    pattern:
      /\b(bone|joint|fracture|back pain|knee|shoulder|orthopedic|sprain)\b/i,
    query: "ortho",
  },
  {
    pattern:
      /\b(fever|cough|cold|stomach|vomit|diarrh|fatigue|general|throat)\b/i,
    query: "medicine",
  },
];

class SlidingWindowRateLimiter {
  private readonly timestamps = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  consume(userId: string, now: Date): boolean {
    const nowMs = now.getTime();
    const cutoff = nowMs - this.windowMs;
    const recent = (this.timestamps.get(userId) ?? []).filter(
      (timestamp) => timestamp > cutoff,
    );
    if (recent.length >= this.maxRequests) {
      this.timestamps.set(userId, recent);
      return false;
    }
    recent.push(nowMs);
    this.timestamps.set(userId, recent);
    return true;
  }
}

function buildPagination(
  page: number,
  limit: number,
  totalItems: number,
): PaginationMetadata {
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

function appendDisclaimer(content: string): string {
  if (content.includes(AI_DISCLAIMER)) {
    return content.slice(0, AI_MESSAGE_CONTENT_MAX_LENGTH);
  }
  const separator = "\n\n";
  const maxBodyLength =
    AI_MESSAGE_CONTENT_MAX_LENGTH - separator.length - AI_DISCLAIMER.length;
  const body = content.trim().slice(0, maxBodyLength);
  return `${body}${separator}${AI_DISCLAIMER}`;
}

export class AIConversationService {
  private readonly repository: AIConversationRepository;
  private readonly provider: AIProvider;
  private readonly discovery:
    | Pick<DiscoveryService, "listDepartments" | "listOperators">
    | undefined;
  private readonly privacyApproval: boolean;
  private readonly rateLimiter: SlidingWindowRateLimiter;
  private readonly now: () => Date;

  constructor(dependencies: AIConversationServiceDependencies) {
    this.repository = dependencies.repository;
    this.provider = dependencies.provider;
    this.discovery = dependencies.discovery;
    this.privacyApproval = dependencies.privacyApproval ?? false;
    this.rateLimiter = new SlidingWindowRateLimiter(
      dependencies.maxRequestsPerWindow ?? 20,
      dependencies.rateWindowMs ?? 10 * 60 * 1000,
    );
    this.now = dependencies.now ?? (() => new Date());
  }

  async createConversation(
    patientId: string,
    rawInput: unknown,
  ): Promise<AIConversationDto> {
    const input = parseWithZod(aiConversationCreateSchema, rawInput ?? {});
    const now = this.now();
    const conversation = await this.repository.createConversation({
      userId: patientId,
      ...(input.title !== undefined ? { title: input.title } : {}),
      provider: this.provider.providerName,
      model: this.provider.modelName,
      now,
      audit: {
        actorType: "user",
        actorId: patientId,
        actorRole: "patient",
        action: "ai.conversation_created",
        entityType: "AIConversation",
        redactedSummary: buildAuditSummary("AI conversation created", {
          provider: this.provider.providerName,
          externalProvider: this.provider.external,
          hasTitle: input.title !== undefined,
        }),
      },
    });
    return toAIConversationDto(conversation);
  }

  async listMyConversations(
    patientId: string,
    rawQuery: unknown,
  ): Promise<AIConversationListResult> {
    const query = parseWithZod(aiConversationListQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listConversations({
      userId: patientId,
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toAIConversationSummaryDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async getMyConversation(
    patientId: string,
    rawConversationId: unknown,
  ): Promise<AIConversationDto> {
    const conversationId = parseWithZod(
      aiConversationIdParamSchema,
      rawConversationId,
    ).toLowerCase();
    const conversation =
      await this.repository.findConversationById(conversationId);
    if (!conversation || conversation.userId !== patientId) {
      throw aiConversationNotFound();
    }
    return toAIConversationDto(conversation);
  }

  /**
   * Permanently deletes one conversation owned by the authenticated patient.
   * Missing and non-owned identifiers return the same 404. The audit entry is
   * metadata-only and never contains patient message content.
   */
  async deleteMyConversation(
    patientId: string,
    rawConversationId: unknown,
  ): Promise<{ conversationId: string; deleted: true }> {
    const conversationId = parseWithZod(
      aiConversationIdParamSchema,
      rawConversationId,
    ).toLowerCase();
    const result = await this.repository.deleteConversation({
      conversationId,
      userId: patientId,
      now: this.now(),
      audit: {
        actorType: "user",
        actorId: patientId,
        actorRole: "patient",
        action: "ai.conversation_deleted",
        entityType: "AIConversation",
        redactedSummary: buildAuditSummary("AI conversation deleted", {
          deletedBy: "patient",
        }),
      },
    });
    if (result.status === "not-found") {
      throw aiConversationNotFound();
    }
    return { conversationId, deleted: true };
  }

  /**
   * Grounds triage in the real directory: matches a specialty hint, resolves
   * an actual department, and lists verified available specialists. Failures
   * degrade gracefully and never break the assistant reply.
   */
  private async buildRecommendations(
    userContent: string,
  ): Promise<{ text: string; safetyFlags: string[] }> {
    if (!this.discovery) {
      return { text: "", safetyFlags: [] };
    }
    const hint = DEPARTMENT_HINTS.find((entry) =>
      entry.pattern.test(userContent),
    );
    if (!hint) {
      return { text: "", safetyFlags: [] };
    }
    try {
      const departments = await this.discovery.listDepartments({
        q: hint.query,
        page: "1",
        limit: "5",
      });
      const department = departments.items[0];
      if (!department) {
        return { text: "", safetyFlags: [] };
      }
      const operators = await this.discovery.listOperators({
        departmentId: department.id,
        page: "1",
        limit: "3",
      });
      const lines = [`Recommended department: ${department.name}.`];
      if (operators.items.length > 0) {
        lines.push("Available CareSync specialists:");
        for (const operator of operators.items.slice(0, 3)) {
          lines.push(
            `- ${operator.name}${
              operator.experienceYears !== undefined
                ? ` (${operator.experienceYears} years of experience)`
                : ""
            }`,
          );
        }
      }
      return {
        text: `\n\n${lines.join("\n")}`,
        safetyFlags: [
          "department_recommended",
          ...(operators.items.length > 0 ? ["specialists_suggested"] : []),
        ],
      };
    } catch {
      logger.warn("AI department/specialist recommendation lookup failed");
      return { text: "", safetyFlags: [] };
    }
  }

  private async generateAssistantContent(
    history: readonly AIConversationRecord["messages"][number][],
    userContent: string,
    emergencyDetected: boolean,
  ): Promise<{
    content: string;
    safetyFlags: string[];
    disclaimerShown: boolean;
    emergencyDetected: boolean;
  }> {
    if (emergencyDetected) {
      return {
        content: appendDisclaimer(AI_EMERGENCY_GUIDANCE),
        safetyFlags: [
          "emergency_detected",
          "emergency_guidance",
          "disclaimer_shown",
        ],
        disclaimerShown: true,
        emergencyDetected: true,
      };
    }

    if (this.provider.external && !this.privacyApproval) {
      throw aiExternalProviderNotApproved();
    }

    const providerMessages: AIChatMessage[] = [
      ...history
        .filter((message) => message.role === "user" || message.role === "assistant")
        .slice(-MAX_PROVIDER_HISTORY_TURNS)
        .map((message): AIChatMessage => ({
          role: message.role === "assistant" ? "assistant" : "user",
          content: message.content,
        })),
      { role: "user" as const, content: userContent },
    ];

    let result: AIGenerateResult;
    try {
      result = await this.provider.generateReply({
        messages: providerMessages,
        systemPrompt: AI_SYSTEM_PROMPT,
      });
    } catch (error) {
      logger.warn("AI provider request failed", {
        provider: this.provider.providerName,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      if (error instanceof AIProviderRateLimitError) {
        throw aiRateLimited();
      }
      throw aiProviderUnavailable();
    }

    const rawOutput = typeof result.content === "string" ? result.content.trim() : "";
    if (rawOutput.length === 0) {
      throw aiProviderUnavailable();
    }

    const unsafeOutput = UNSAFE_OUTPUT_PATTERN.test(rawOutput);
    const safeBody = unsafeOutput ? AI_UNSAFE_OUTPUT_FALLBACK : rawOutput;
    const recommendation = unsafeOutput
      ? { text: "", safetyFlags: [] }
      : await this.buildRecommendations(userContent);
    return {
      content: appendDisclaimer(`${safeBody}${recommendation.text}`),
      safetyFlags: [
        "disclaimer_shown",
        "non_diagnostic",
        ...(unsafeOutput ? ["unsafe_output_blocked"] : []),
        ...recommendation.safetyFlags,
      ],
      disclaimerShown: true,
      emergencyDetected: false,
    };
  }

  async sendMessage(
    patientId: string,
    rawConversationId: unknown,
    rawInput: unknown,
  ): Promise<AIConversationDto> {
    const conversationId = parseWithZod(
      aiConversationIdParamSchema,
      rawConversationId,
    ).toLowerCase();
    const input = parseWithZod(aiMessageCreateSchema, rawInput);
    const conversation =
      await this.repository.findConversationById(conversationId);
    if (!conversation || conversation.userId !== patientId) {
      throw aiConversationNotFound();
    }
    if (conversation.messages.length + 2 > 500) {
      throw aiConversationMessageLimitReached();
    }

    const now = this.now();
    if (!this.rateLimiter.consume(patientId, now)) {
      throw aiRateLimited();
    }

    const emergencyDetected = EMERGENCY_PATTERN.test(input.content);
    const diagnosisFlagged = DIAGNOSIS_REQUEST_PATTERN.test(input.content);
    const prescriptionFlagged = PRESCRIPTION_REQUEST_PATTERN.test(input.content);
    const userSafetyFlags = [
      ...(emergencyDetected ? ["emergency_detected"] : []),
      ...(diagnosisFlagged ? ["diagnosis_request_flagged"] : []),
      ...(prescriptionFlagged ? ["prescription_request_flagged"] : []),
    ];

    const assistant = await this.generateAssistantContent(
      conversation.messages,
      input.content,
      emergencyDetected,
    );

    const result = await this.repository.appendExchange({
      conversationId,
      userId: patientId,
      userMessage: {
        content: input.content,
        safetyFlags: userSafetyFlags,
        emergencyDetected,
      },
      assistantMessage: assistant,
      now,
      audit: {
        actorType: "user",
        actorId: patientId,
        actorRole: "patient",
        action: "ai.messages_exchanged",
        entityType: "AIConversation",
        redactedSummary: buildAuditSummary("AI conversation messages exchanged", {
          provider: this.provider.providerName,
          messageCount: conversation.messages.length + 2,
          emergencyDetected,
          safetyFlags: assistant.safetyFlags.join("|"),
        }),
      },
    });

    switch (result.status) {
      case "not-found":
        throw aiConversationNotFound();
      case "limit-reached":
        throw aiConversationMessageLimitReached();
      case "updated":
        return toAIConversationDto(result.conversation);
    }
  }
}
