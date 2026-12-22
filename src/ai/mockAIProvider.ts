import type {
  AIGenerateRequest,
  AIGenerateResult,
  AIProvider,
} from "./aiProvider.js";

/**
 * Deterministic, local mock AI provider for development and tests. It makes
 * no network requests and stores no state between requests.
 */
export class MockAIProvider implements AIProvider {
  public readonly providerName = "mock-ai";
  public readonly modelName = "mock-general-health-v1";
  public readonly external = false;

  async generateReply(input: AIGenerateRequest): Promise<AIGenerateResult> {
    const lastUserMessage =
      [...input.messages].reverse().find((message) => message.role === "user")
        ?.content ?? "";
    const normalized = lastUserMessage.toLowerCase();
    let content =
      "I can share general health information and help you prepare questions for a licensed healthcare professional. I cannot diagnose conditions or prescribe medications.";
    if (normalized.includes("appointment") || normalized.includes("book")) {
      content =
        "You can book an appointment through CareSync by choosing a verified doctor, selecting an available slot, and confirming the booking. A licensed professional can review your concerns during the visit.";
    } else if (normalized.includes("fever") || normalized.includes("cold")) {
      content =
        "Rest, fluids, and monitoring symptoms are general measures commonly discussed for mild respiratory symptoms. If symptoms are severe, worsening, or persistent, please seek evaluation by a licensed healthcare professional.";
    }
    return { content };
  }
}
