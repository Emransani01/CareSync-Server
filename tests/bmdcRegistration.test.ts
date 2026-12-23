import { describe, expect, it } from "vitest";

import {
  isAuthoritativeBmdcDocumentType,
  isAuthoritativeBmdcEvidenceSource,
  isAuthoritativeBmdcEvidenceType,
  isValidNormalizedBmdcRegistrationNumber,
  normalizeBmdcRegistrationNumber,
} from "../src/operators/bmdcRegistration.js";
import {
  ALLOWED_BMDC_TRANSITIONS,
  isBmdcTransitionAllowed,
} from "../src/operators/operatorAdminService.js";
import {
  bmdcDecisionSchema,
  bmdcRegistrationSubmitSchema,
} from "../src/validation/bmdc.schemas.js";

const DOCUMENT_ID = "670000000000000000000001";

describe("BM&DC registration normalization and authoritative evidence rules", () => {
  it("normalizes equivalent spacing, case, and separator variants to one canonical key", () => {
    const variants = [
      "  bmdc / 123-45 ",
      "BMDC-123-45",
      "bmdc_123.45",
      "BMDC 123/45",
    ];
    const normalized = variants.map(normalizeBmdcRegistrationNumber);
    expect(new Set(normalized)).toEqual(new Set(["BMDC-123-45"]));
    for (const value of normalized) {
      expect(isValidNormalizedBmdcRegistrationNumber(value)).toBe(true);
    }
  });

  it("rejects unsafe or degenerate registration numbers at the input boundary", () => {
    for (const value of [
      "",
      "AB",
      "BMDC-12345; DROP",
      "BMDC/123<script>",
      "BMDC-12345@evil.example",
      "   ",
      "---1---",
    ]) {
      expect(bmdcRegistrationSubmitSchema.safeParse({ registrationNumber: value }).success).toBe(
        false,
      );
    }
    expect(
      bmdcRegistrationSubmitSchema.safeParse({ registrationNumber: "A-12345" }),
    ).toMatchObject({ success: true });
    // No extra fields such as confirmationStatus or personal BM&DC details.
    expect(
      bmdcRegistrationSubmitSchema.safeParse({
        registrationNumber: "A-12345",
        confirmationStatus: "officially_confirmed",
      }).success,
    ).toBe(false);
  });

  it("separates BM&DC-issued authoritative evidence from doctor uploads", () => {
    expect(isAuthoritativeBmdcEvidenceSource("bmdc_official_document")).toBe(
      true,
    );
    expect(isAuthoritativeBmdcEvidenceSource("bmdc_official_portal")).toBe(true);
    expect(isAuthoritativeBmdcEvidenceSource("operator_upload")).toBe(false);
    expect(isAuthoritativeBmdcEvidenceType("registration_certificate")).toBe(
      true,
    );
    expect(isAuthoritativeBmdcEvidenceType("verification_letter")).toBe(true);
    expect(isAuthoritativeBmdcEvidenceType("official_portal_record")).toBe(true);
    expect(isAuthoritativeBmdcEvidenceType("other")).toBe(false);
    expect(
      isAuthoritativeBmdcDocumentType("bmdc_registration_certificate"),
    ).toBe(true);
    expect(isAuthoritativeBmdcDocumentType("bmdc_verification_letter")).toBe(
      true,
    );
    expect(isAuthoritativeBmdcDocumentType("bmdc_official_portal_record")).toBe(
      true,
    );
    expect(isAuthoritativeBmdcDocumentType("medical_license")).toBe(false);
  });

  it("requires authoritative source/type and explicit attestation for official confirmation", () => {
    expect(
      bmdcDecisionSchema.safeParse({
        decision: "officially_confirmed",
        evidenceSource: "bmdc_official_document",
        evidenceType: "registration_certificate",
        verificationDocumentIds: [DOCUMENT_ID],
        authoritativeEvidenceReviewed: true,
      }).success,
    ).toBe(true);

    expect(
      bmdcDecisionSchema.safeParse({
        decision: "officially_confirmed",
        evidenceSource: "operator_upload",
        evidenceType: "other",
        verificationDocumentIds: [DOCUMENT_ID],
        authoritativeEvidenceReviewed: true,
      }).success,
    ).toBe(false);

    expect(
      bmdcDecisionSchema.safeParse({
        decision: "officially_confirmed",
        evidenceSource: "bmdc_official_document",
        evidenceType: "registration_certificate",
        verificationDocumentIds: [DOCUMENT_ID],
      }).success,
    ).toBe(false);

    expect(
      bmdcDecisionSchema.safeParse({
        decision: "rejected",
        evidenceSource: "operator_upload",
        evidenceType: "other",
        verificationDocumentIds: [DOCUMENT_ID],
      }).success,
    ).toBe(false);

    expect(
      bmdcDecisionSchema.safeParse({
        decision: "internally_reviewed",
        evidenceSource: "operator_upload",
        evidenceType: "other",
        verificationDocumentIds: [],
      }).success,
    ).toBe(false);
  });

  it("only allows explicit BM&DC status transitions", () => {
    expect(ALLOWED_BMDC_TRANSITIONS.not_submitted).toEqual([]);
    expect(isBmdcTransitionAllowed("pending", "officially_confirmed")).toBe(true);
    expect(isBmdcTransitionAllowed("internally_reviewed", "officially_confirmed")).toBe(true);
    expect(isBmdcTransitionAllowed("officially_confirmed", "rejected")).toBe(true);
    expect(isBmdcTransitionAllowed("officially_confirmed", "internally_reviewed")).toBe(false);
    expect(isBmdcTransitionAllowed("not_submitted", "officially_confirmed")).toBe(false);
  });
});
