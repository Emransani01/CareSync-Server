/**
 * Escapes user-supplied search text before constructing a RegExp for a
 * case-insensitive substring/exact-match filter. Callers still validate and
 * length-limit search strings before using these helpers.
 */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function caseInsensitiveContainsPattern(value: string): RegExp {
  return new RegExp(escapeRegex(value), "i");
}

export function caseInsensitiveExactPattern(value: string): RegExp {
  return new RegExp(`^${escapeRegex(value)}$`, "i");
}
