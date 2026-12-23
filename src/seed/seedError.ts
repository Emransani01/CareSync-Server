export type SeedErrorCode =
  | "SEED_PRODUCTION_BLOCKED"
  | "SEED_NOT_ENABLED"
  | "SEED_INVALID_CONFIGURATION"
  | "SEED_FIXTURE_REFERENCE_INVALID"
  | "SEED_UPSERT_FAILED";

/**
 * Safe, non-sensitive error surfaced by the synthetic seed framework.
 * Messages must never include environment values, URIs, credentials, or record data.
 */
export class SeedError extends Error {
  public readonly code: SeedErrorCode;

  constructor(code: SeedErrorCode, message: string) {
    super(message);
    this.name = "SeedError";
    this.code = code;
  }
}
