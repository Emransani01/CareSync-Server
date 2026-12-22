import { z } from "zod";

import type { AIConfig } from "../config/ai.js";
import {
  AIProviderRateLimitError,
  type AIGenerateRequest,
  type AIGenerateResult,
  type AIProvider,
} from "./aiProvider.js";

const chatCompletionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z
          .object({
            content: z.string().nullish(),
          })
          .optional(),
      }),
    )
    .min(1),
});

export interface OpenAICompatibleAIProviderDependencies {
  /** Loaded lazily so missing credentials only fail the assistant request. */
  getConfig: () => AIConfig;
  fetchImpl?: typeof fetch;
}

/**
 * Real LLM provider speaking the OpenAI-compatible Chat Completions protocol.
 * This works with OpenAI and compatible endpoints (for example Gemini's
 * OpenAI-compatible API) selected entirely through environment configuration.
 *
 * The API key is sent only in the server-to-server Authorization header. It is
 * never logged, returned, or included in error messages. Provider response
 * bodies are deliberately not surfaced to callers.
 */
export class OpenAICompatibleAIProvider implements AIProvider {
  public readonly providerName = "openai-compatible";
  public readonly external = true;

  private readonly getConfig: () => AIConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(dependencies: OpenAICompatibleAIProviderDependencies) {
    this.getConfig = dependencies.getConfig;
    this.fetchImpl = dependencies.fetchImpl ?? fetch;
  }

  get modelName(): string {
    return this.getConfig().model;
  }

  async generateReply(input: AIGenerateRequest): Promise<AIGenerateResult> {
    const config = this.getConfig();
    const messages = [
      ...(input.systemPrompt
        ? [{ role: "system" as const, content: input.systemPrompt }]
        : []),
      ...input.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
    ];

    let response: Response;
    try {
      response = await this.fetchImpl(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          temperature: 0.2,
          max_tokens: 800,
        }),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch {
      throw new Error("AI provider request failed");
    }

    if (response.status === 429) {
      throw new AIProviderRateLimitError();
    }
    if (!response.ok) {
      throw new Error("AI provider request failed");
    }

    let payload: z.infer<typeof chatCompletionSchema>;
    try {
      payload = chatCompletionSchema.parse(await response.json());
    } catch {
      throw new Error("AI provider returned an invalid response");
    }

    const content = payload.choices[0]?.message?.content?.trim() ?? "";
    if (content.length === 0) {
      throw new Error("AI provider returned an empty response");
    }
    return { content };
  }
}
