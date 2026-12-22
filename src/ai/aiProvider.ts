export interface AIChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AIGenerateRequest {
  messages: readonly AIChatMessage[];
  /** Safety/behavior instructions prepended by the server orchestrator. */
  systemPrompt?: string;
}

export interface AIGenerateResult {
  content: string;
}

/**
 * Typed provider signal for HTTP 429 responses so the orchestrator can map
 * them to the assistant's own rate-limit error instead of a generic outage.
 */
export class AIProviderRateLimitError extends Error {
  constructor() {
    super("AI provider rate limit exceeded");
    this.name = "AIProviderRateLimitError";
  }
}

/**
 * Provider-neutral AI boundary. `external` implementations must not receive
 * any patient information until an explicit privacy approval enables them.
 * The server-side orchestrator sends only bounded conversation turns and never
 * forwards user identifiers, email addresses, appointment data, or documents.
 */
export interface AIProvider {
  readonly providerName: string;
  readonly modelName: string;
  readonly external: boolean;
  generateReply(input: AIGenerateRequest): Promise<AIGenerateResult>;
}
