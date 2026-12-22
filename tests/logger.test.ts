import { afterEach, describe, expect, it, vi } from "vitest";

import {
  logger,
  REDACTED_VALUE,
  redactSensitiveData,
} from "../src/utils/logger.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("safe structured logging", () => {
  it("redacts sensitive keys recursively without removing safe metadata", () => {
    const redacted = redactSensitiveData({
      requestId: "request-1",
      password: "secret-password",
      nested: {
        refreshToken: "secret-token",
        safe: "visible",
      },
      items: [{ apiKey: "secret-key", label: "safe-label" }],
      medicalDocumentContent: "private content",
    });

    expect(redacted).toEqual({
      requestId: "request-1",
      password: REDACTED_VALUE,
      nested: {
        refreshToken: REDACTED_VALUE,
        safe: "visible",
      },
      items: [{ apiKey: REDACTED_VALUE, label: "safe-label" }],
      medicalDocumentContent: REDACTED_VALUE,
    });
  });

  it("handles circular references and Error objects safely", () => {
    const circular: Record<string, unknown> = { safe: "value" };
    circular.self = circular;

    expect(redactSensitiveData(circular)).toEqual({
      safe: "value",
      self: "[Circular]",
    });
    expect(
      redactSensitiveData(Object.assign(new Error("secret message"), { code: "SAFE_CODE" })),
    ).toEqual({ name: "Error", code: "SAFE_CODE" });
  });

  it("serializes structured log entries and never includes secret metadata values", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    logger.error("Synthetic failure", {
      password: "secret-password",
      nested: { refreshToken: "secret-refresh-token" },
      requestId: "request-1",
    });

    expect(consoleError).toHaveBeenCalledTimes(1);
    const serialized = String(consoleError.mock.calls[0]?.[0]);
    expect(serialized).not.toContain("secret-password");
    expect(serialized).not.toContain("secret-refresh-token");
    expect(serialized).toContain(REDACTED_VALUE);
    expect(serialized).toContain("request-1");

    const parsed = JSON.parse(serialized) as {
      level: string;
      message: string;
      timestamp: string;
      metadata: {
        password: string;
        nested: { refreshToken: string };
        requestId: string;
      };
    };
    expect(parsed.level).toBe("error");
    expect(parsed.message).toBe("Synthetic failure");
    expect(parsed.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(parsed.metadata.password).toBe(REDACTED_VALUE);
    expect(parsed.metadata.nested.refreshToken).toBe(REDACTED_VALUE);
    expect(parsed.metadata.requestId).toBe("request-1");
  });
});
