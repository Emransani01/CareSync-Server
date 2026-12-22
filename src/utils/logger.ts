export const REDACTED_VALUE = "[REDACTED]";

const SENSITIVE_KEY_PATTERN =
  /password|passwd|secret|token|jwt|authorization|cookie|api[-_]?key|private[-_]?key|credential|medical[-_]?document|document[-_]?content|storage[-_]?key/i;

const MAX_REDACTION_DEPTH = 6;

/**
 * Recursively redacts values associated with sensitive keys before they can
 * reach structured logs. This is a defense-in-depth helper: callers must also
 * avoid passing secrets or PHI in free-form log messages.
 */
export function redactSensitiveData(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (depth >= MAX_REDACTION_DEPTH) {
    return "[Truncated]";
  }
  if (seen.has(value)) {
    return "[Circular]";
  }

  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1, seen));
  }

  if (value instanceof Error) {
    const errorWithCode = value as Error & { code?: unknown };
    return {
      name: value.name,
      ...(typeof errorWithCode.code === "string"
        ? { code: errorWithCode.code }
        : {}),
    };
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(
    value as Record<string, unknown>,
  )) {
    output[key] = SENSITIVE_KEY_PATTERN.test(key)
      ? REDACTED_VALUE
      : redactSensitiveData(entry, depth + 1, seen);
  }
  return output;
}

type LogLevel = "info" | "warn" | "error";
type LogMetadata = Record<string, unknown>;

function writeLog(
  level: LogLevel,
  message: string,
  metadata?: LogMetadata,
): void {
  const entry = {
    level,
    message,
    timestamp: new Date().toISOString(),
    ...(metadata ? { metadata: redactSensitiveData(metadata) } : {}),
  };
  const serialized = JSON.stringify(entry);

  if (level === "error") {
    console.error(serialized);
  } else if (level === "warn") {
    console.warn(serialized);
  } else {
    console.info(serialized);
  }
}

export const logger = {
  info(message: string, metadata?: LogMetadata): void {
    writeLog("info", message, metadata);
  },
  warn(message: string, metadata?: LogMetadata): void {
    writeLog("warn", message, metadata);
  },
  error(message: string, metadata?: LogMetadata): void {
    writeLog("error", message, metadata);
  },
};
