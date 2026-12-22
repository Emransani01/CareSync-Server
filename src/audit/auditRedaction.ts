import { createHash } from "node:crypto";

/**
 * Append-only audit redaction helpers.
 *
 * Audit entries never store credentials, tokens, gateway payloads, document
 * contents, storage keys, or raw patient medical text. Callers pass short
 * descriptive summaries; this module strips common secret-like patterns as a
 * defense-in-depth layer before persistence.
 */
export const AUDIT_REDACTED_PLACEHOLDER = "[REDACTED]";

const SENSITIVE_PATTERNS: RegExp[] = [
  /(password|passwd|pwd)\s*[:=]\s*\S+/gi,
  /(access[_-]?token|refresh[_-]?token|id[_-]?token|jwt)\s*[:=]\s*\S+/gi,
  /\b(token|session[_-]?id|csrf[_-]?token|otp|pin)\s*[:=]\s*\S+/gi,
  /(authorization|bearer)\s*[:=]?\s*(bearer\s+)?[A-Za-z0-9._~+/=-]+/gi,
  /(api[_-]?key|secret|private[_-]?key|client[_-]?secret)\s*[:=]\s*\S+/gi,
  /(cookie|set-cookie)\s*[:=]\s*\S+/gi,
  /(storage[_-]?key|storageKey)\s*[:=]\s*\S+/gi,
  /\b(content|body|payload|documentContents)\s*[:=]\s*[^;,\n]+/gi,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /[a-f0-9]{64}/gi,
];

const SENSITIVE_KEY_PATTERN =
  /password|passwd|secret|token|jwt|authorization|cookie|api[-_]?key|private[-_]?key|credential|content|body|storage[-_]?key|storageKey|payload|document|file/i;

export function redactAuditText(input: string): string {
  let output = input;
  for (const pattern of SENSITIVE_PATTERNS) {
    output = output.replace(pattern, AUDIT_REDACTED_PLACEHOLDER);
  }
  return output;
}

/**
 * Allowlists scalar metadata keys and redacts sensitive ones. Returns a
 * compact, log-safe map suitable for building an audit summary string.
 */
export function sanitizeAuditMetadata(
  metadata: Readonly<Record<string, unknown>>,
): Record<string, string | number | boolean> {
  const output: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = AUDIT_REDACTED_PLACEHOLDER;
      continue;
    }
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      output[key] =
        typeof value === "string" ? redactAuditText(value).slice(0, 200) : value;
    }
  }
  return output;
}

export function buildAuditSummary(
  message: string,
  metadata: Readonly<Record<string, unknown>> = {},
): string {
  const safeMessage = redactAuditText(message);
  const safeMetadata = sanitizeAuditMetadata(metadata);
  const entries = Object.entries(safeMetadata).map(
    ([key, value]) => `${key}=${String(value)}`,
  );
  const combined =
    entries.length > 0 ? `${safeMessage}; ${entries.join(", ")}` : safeMessage;
  return combined.slice(0, 1900);
}

export function hashRequestPayload(payload: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
}
