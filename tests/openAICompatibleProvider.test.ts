import { describe, expect, it } from "vitest";

import { AIProviderRateLimitError } from "../src/ai/aiProvider.js";
import { OpenAICompatibleAIProvider } from "../src/ai/openAICompatibleProvider.js";
import type { AIConfig } from "../src/config/ai.js";
import { AppError } from "../src/utils/appError.js";

const CONFIG: AIConfig = Object.freeze({
  apiKey: "SENTINEL-AI-KEY",
  model: "synthetic-model-v1",
  baseUrl: "https://ai.example.test/v1",
  timeoutMs: 5_000,
});

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function providerWith(
  response: Response | Error,
  calls: FetchCall[] = [],
  config: AIConfig = CONFIG,
): OpenAICompatibleAIProvider {
  const fetchImpl = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    calls.push({ url: String(url), ...(init ? { init } : {}) });
    if (response instanceof Error) {
      throw response;
    }
    return response;
  }) as typeof fetch;
  return new OpenAICompatibleAIProvider({
    getConfig: () => config,
    fetchImpl,
  });
}

async function captureError(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail.");
}

describe("OpenAICompatibleAIProvider", () => {
  it("sends bounded chat messages with the system prompt and returns the reply", async () => {
    const calls: FetchCall[] = [];
    const provider = providerWith(
      jsonResponse({
        choices: [{ message: { content: "  General triage guidance.  " } }],
      }),
      calls,
    );

    const result = await provider.generateReply({
      systemPrompt: "Safety instructions.",
      messages: [
        { role: "user", content: "I have a mild headache." },
        { role: "assistant", content: "Earlier general guidance." },
        { role: "user", content: "What department should I see?" },
      ],
    });

    expect(result).toEqual({ content: "General triage guidance." });
    expect(JSON.stringify(result)).not.toContain(CONFIG.apiKey);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://ai.example.test/v1/chat/completions");
    expect(calls[0]?.init?.method).toBe("POST");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${CONFIG.apiKey}`);
    expect(headers["content-type"]).toBe("application/json");
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
      temperature: number;
      max_tokens: number;
    };
    expect(body.model).toBe(CONFIG.model);
    expect(body.messages).toEqual([
      { role: "system", content: "Safety instructions." },
      { role: "user", content: "I have a mild headache." },
      { role: "assistant", content: "Earlier general guidance." },
      { role: "user", content: "What department should I see?" },
    ]);
    expect(body.temperature).toBeGreaterThanOrEqual(0);
    expect(body.max_tokens).toBeGreaterThan(0);
  });

  it("exposes provider metadata and the configured model", () => {
    const provider = providerWith(jsonResponse({}));
    expect(provider.providerName).toBe("openai-compatible");
    expect(provider.external).toBe(true);
    expect(provider.modelName).toBe(CONFIG.model);
  });

  it("maps HTTP 429 to a typed rate-limit error", async () => {
    const provider = providerWith(jsonResponse({ error: "slow down" }, 429));
    const error = await captureError(
      provider.generateReply({ messages: [{ role: "user", content: "Hi" }] }),
    );
    expect(error).toBeInstanceOf(AIProviderRateLimitError);
  });

  it("maps provider outages to a generic error without leaking secrets or bodies", async () => {
    for (const response of [
      jsonResponse({ error: { message: `bad key ${CONFIG.apiKey}` } }, 500),
      jsonResponse({ nope: true }),
      jsonResponse({ choices: [] }),
      jsonResponse({ choices: [{ message: { content: null } }] }),
      jsonResponse({ choices: [{ message: { content: "   " } }] }),
      new Response("not-json", { status: 200 }),
      new Error(`network failure ${CONFIG.apiKey}`),
      Object.assign(new Error("timeout"), { name: "TimeoutError" }),
    ]) {
      const error = await captureError(
        providerWith(response).generateReply({
          messages: [{ role: "user", content: "Hi" }],
        }),
      );
      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).not.toContain(CONFIG.apiKey);
      expect(message).not.toContain("bad key");
      expect(message).not.toContain("network failure");
      expect(message.length).toBeLessThan(200);
    }
  });

  it("propagates configuration errors from the lazy loader", async () => {
    const provider = new OpenAICompatibleAIProvider({
      getConfig: () => {
        throw new AppError(
          500,
          "AI_INVALID_CONFIGURATION",
          "Invalid AI environment configuration: AI_API_KEY: AI_API_KEY is required",
        );
      },
      fetchImpl: (async () => jsonResponse({})) as typeof fetch,
    });
    expect(() => provider.modelName).toThrowError(
      expect.objectContaining({ code: "AI_INVALID_CONFIGURATION" }),
    );
    await expect(
      provider.generateReply({ messages: [{ role: "user", content: "Hi" }] }),
    ).rejects.toMatchObject({
      statusCode: 500,
      code: "AI_INVALID_CONFIGURATION",
    });
  });
});
