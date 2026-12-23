import {
  BMDC_EVIDENCE_SOURCES,
  BMDC_EVIDENCE_TYPES,
  VERIFICATION_DOCUMENT_TYPES,
  type BmdcEvidenceSource,
  type BmdcEvidenceType,
  type VerificationDocumentType,
} from "../models/shared/enums.js";

export const BMDC_REGISTRATION_NUMBER_MIN_LENGTH = 4;
export const BMDC_REGISTRATION_NUMBER_MAX_LENGTH = 64;
export const BMDC_REGISTRATION_NUMBER_ORIGINAL_MAX_LENGTH = 128;
export const BMDC_REVIEW_REASON_MAX_LENGTH = 500;

/** Canonical form after normalization: uppercase alphanumeric groups separated by single hyphens. */
export const BMDC_REGISTRATION_NUMBER_PATTERN = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

/** Raw input allows common separators; all other characters are rejected. */
export const BMDC_REGISTRATION_INPUT_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9\s\-_./]{2,126}[A-Za-z0-9]$/;

/**
 * Evidence originating directly from BM&DC (a BM&DC-issued certificate or
 * letter, or a record manually obtained from the official BM&DC portal).
 * Operator-uploaded scans alone never qualify as authoritative confirmation.
 */
export const BMDC_AUTHORITATIVE_EVIDENCE_SOURCES: readonly BmdcEvidenceSource[] =
  ["bmdc_official_document", "bmdc_official_portal"] as const;

export const BMDC_AUTHORITATIVE_EVIDENCE_TYPES: readonly BmdcEvidenceType[] = [
  "registration_certificate",
  "verification_letter",
  "official_portal_record",
] as const;

export const BMDC_AUTHORITATIVE_DOCUMENT_TYPES: readonly VerificationDocumentType[] =
  [
    "bmdc_registration_certificate",
    "bmdc_verification_letter",
    "bmdc_official_portal_record",
  ] as const;

export function isAuthoritativeBmdcEvidenceSource(
  source: BmdcEvidenceSource,
): boolean {
  return (BMDC_AUTHORITATIVE_EVIDENCE_SOURCES as readonly string[]).includes(
    source,
  );
}

export function isAuthoritativeBmdcEvidenceType(
  type: BmdcEvidenceType,
): boolean {
  return (BMDC_AUTHORITATIVE_EVIDENCE_TYPES as readonly string[]).includes(
    type,
  );
}

export function isAuthoritativeBmdcDocumentType(
  type: VerificationDocumentType,
): boolean {
  return (BMDC_AUTHORITATIVE_DOCUMENT_TYPES as readonly string[]).includes(
    type,
  );
}

/**
 * Returns a deterministic canonical registration number so equivalent spacing,
 * case, or separator variants cannot be claimed by multiple doctors.
 * The original submitted string is retained separately for audit review.
 */
export function normalizeBmdcRegistrationNumber(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[\s\-_./]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function isValidNormalizedBmdcRegistrationNumber(
  value: string,
): boolean {
  return (
    value.length >= BMDC_REGISTRATION_NUMBER_MIN_LENGTH &&
    value.length <= BMDC_REGISTRATION_NUMBER_MAX_LENGTH &&
    BMDC_REGISTRATION_NUMBER_PATTERN.test(value)
  );
}

// Re-export enums here so validation and DTO modules can import one boundary.
export {
  BMDC_EVIDENCE_SOURCES,
  BMDC_EVIDENCE_TYPES,
  VERIFICATION_DOCUMENT_TYPES,
};
