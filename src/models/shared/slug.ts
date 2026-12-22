/**
 * Shared URL-slug convention for public discovery models.
 *
 * Slugs are stored trimmed and lowercased so a plain unique index is
 * sufficient without a case-insensitive collation.
 */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function normalizeSlug(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeSlugSetter(value: unknown): unknown {
  return typeof value === "string" ? normalizeSlug(value) : value;
}
