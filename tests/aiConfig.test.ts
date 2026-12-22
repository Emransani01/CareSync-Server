import { describe, expect, it } from "vitest";

import {
  DEFAULT_AI_BASE_URL,
  DEFAULT_AI_REQUEST_TIMEOUT_MS,
  loadAIConfig,
} from "../src/config/ai.js";
import { AppError } from "../src/utils/appError.js";

function captureError(operation: () => unknown): AppError {
  try {
    operation();
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected operation to fail.");
}

describe("AI configuration", () => {
  it("loads a trimmed key and model with defaults", () => {
    const config = loadAIConfig({
      AI_API_KEY: "  synthetic-ai-key  ",
      AI_MODEL: "  synthetic-model-v1  ",
    });
    expect(config.apiKey).toBe("synthetic-ai-key");
    expect(config.model).toBe("synthetic-model-v1");
    expect(config.baseUrl).toBe(DEFAULT_AI_BASE_URL);
    expect(config.timeoutMs).toBe(DEFAULT_AI_REQUEST_TIMEOUT_MS);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it("accepts a custom base URL and timeout", () => {
    const config = loadAIConfig({
      AI_API_KEY: "synthetic-ai-key",
      AI_MODEL: "synthetic-model-v1",
      AI_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      AI_REQUEST_TIMEOUT_MS: "15000",
    });
    expect(config.baseUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai",
    );
    expect(config.timeoutMs).toBe(15_000);
  });

  it("fails closed when credentials are missing and never echoes values", () => {
    const missingKey = captureError(() =>
      loadAIConfig({ AI_MODEL: "synthetic-model-v1" }),
    );
    expect(missingKey).toMatchObject({
      statusCode: 500,
      code: "AI_INVALID_CONFIGURATION",
    });
    expect(missingKey.message).toContain("AI_API_KEY");

    const missingModel = captureError(() =>
      loadAIConfig({ AI_API_KEY: "SENTINEL-AI-KEY" }),
    );
    expect(missingModel).toMatchObject({
      statusCode: 500,
      code: "AI_INVALID_CONFIGURATION",
    });
    expect(missingModel.message).toContain("AI_MODEL");
    expect(missingModel.message).not.toContain("SENTINEL-AI-KEY");
  });

  it("rejects invalid base URLs without leaking the API key", () => {
    for (const baseUrl of [
      "not-a-url",
      "ftp://api.example.test/v1",
      "https://user:secret@api.example.test/v1",
      "https://api.example.test/v1?key=value",
      "https://api.example.test/v1#fragment",
    ]) {
      const error = captureError(() =>
        loadAIConfig({
          AI_API_KEY: "SENTINEL-AI-KEY",
          AI_MODEL: "synthetic-model-v1",
          AI_BASE_URL: baseUrl,
        }),
      );
      expect(error).toMatchObject({
        statusCode: 500,
        code: "AI_INVALID_CONFIGURATION",
      });
      expect(error.message).toContain("AI_BASE_URL");
      expect(error.message).not.toContain("SENTINEL-AI-KEY");
    }
  });

  it("rejects invalid timeouts", () => {
    for (const timeout of ["abc", "0", "999", "120001", "1.5"]) {
      const error = captureError(() =>
        loadAIConfig({
          AI_API_KEY: "SENTINEL-AI-KEY",
          AI_MODEL: "synthetic-model-v1",
          AI_REQUEST_TIMEOUT_MS: timeout,
        }),
      );
      expect(error).toMatchObject({
        statusCode: 500,
        code: "AI_INVALID_CONFIGURATION",
      });
      expect(error.message).toContain("AI_REQUEST_TIMEOUT_MS");
      expect(error.message).not.toContain("SENTINEL-AI-KEY");
    }
  });
});
