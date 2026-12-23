import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  BMDC_CONFIRMATION_STATUSES,
  BMDC_EVIDENCE_SOURCES,
  BMDC_EVIDENCE_TYPES,
  DOCTOR_DIRECTORY_RECORD_TYPES,
  DOCTOR_DIRECTORY_REVIEW_STATUSES,
  PROFILE_PROVENANCE_FIELDS,
  PROFILE_PROVENANCE_REVIEW_STATUSES,
  PROFILE_PROVENANCE_SOURCE_TYPES,
  PROFILE_PROVENANCE_STALE_AFTER_DAYS,
  VERIFICATION_STATUSES,
  type BmdcConfirmationStatus,
  type DoctorDirectoryRecordType,
  type DoctorDirectoryReviewStatus,
  type ProfileProvenanceField,
  type ProfileProvenanceReviewStatus,
  type ProfileProvenanceSourceType,
  type BmdcEvidenceSource,
  type BmdcEvidenceType,
  type VerificationStatus,
} from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const OPERATOR_PROFILE_MODEL_NAME = "OperatorProfile" as const;

export const LICENSE_NUMBER_MAX_LENGTH = 100;
export const OPERATOR_BIO_MAX_LENGTH = 2000;
export const OPERATOR_QUALIFICATION_MAX_LENGTH = 200;
export const OPERATOR_QUALIFICATIONS_MAX_COUNT = 20;
export const OPERATOR_EXPERIENCE_YEARS_MAX = 80;
export const OPERATOR_CLINIC_ASSOCIATIONS_MAX_COUNT = 50;
export const VERIFICATION_REJECTION_REASON_MAX_LENGTH = 500;
export const BMDC_REGISTRATION_NUMBER_MAX_LENGTH = 64;
export const BMDC_REGISTRATION_NUMBER_ORIGINAL_MAX_LENGTH = 128;
export const BMDC_REVIEW_REASON_MAX_LENGTH = 500;
export const OPERATOR_PROFESSIONAL_TITLE_MAX_LENGTH = 80;
export const OPERATOR_SPECIALTIES_MAX_COUNT = 20;
export const OPERATOR_PROFILE_PROVENANCE_MAX_COUNT = 100;
export const OPERATOR_PROFILE_SOURCE_URL_MAX_LENGTH = 2048;
export const OPERATOR_PROFILE_SOURCE_LOCATOR_MAX_LENGTH = 300;
export const OPERATOR_PROFILE_SOURCE_CLAIM_KEY_MAX_LENGTH = 2000;
export const PROFILE_PROVENANCE_REVIEW_REASON_MAX_LENGTH = 500;
export const DOCTOR_DIRECTORY_REVIEW_REASON_MAX_LENGTH = 500;

/**
 * Append-only record of each completed verification decision and the exact
 * evidence documents reviewed. Document bytes and storage keys are never
 * stored here.
 */
export interface OperatorVerificationEvidenceEntry {
  decision: "verified" | "rejected";
  documentIds: Types.ObjectId[];
  decidedAt: Date;
  decidedBy?: Types.ObjectId;
}

/**
 * Append-only BM&DC evidence review record. `officially_confirmed` records an
 * admin's review of authoritative BM&DC-issued evidence; CareSync is not
 * BM&DC and never issues BM&DC confirmation itself.
 */
export interface OperatorBmdcReviewEntry {
  decision: "internally_reviewed" | "officially_confirmed" | "rejected";
  evidenceSource: BmdcEvidenceSource;
  evidenceType: BmdcEvidenceType;
  documentIds: Types.ObjectId[];
  decidedAt: Date;
  decidedBy: Types.ObjectId;
  reason?: string;
}

export interface OperatorProfileProvenanceReviewEntry {
  decision: Exclude<ProfileProvenanceReviewStatus, "pending">;
  decidedAt: Date;
  decidedBy: Types.ObjectId;
  reason?: string;
}

/**
 * A source reference supports one specific profile claim. Review decisions
 * assess the cited claim; a URL by itself is never treated as verification.
 */
export interface OperatorProfileProvenanceEntry {
  _id?: Types.ObjectId;
  field: ProfileProvenanceField;
  claimKey: string;
  sourceType: ProfileProvenanceSourceType;
  sourceUrl: string;
  checkedAt: Date;
  pageLocator: string;
  reviewStatus: ProfileProvenanceReviewStatus;
  reviewedAt?: Date;
  reviewedBy?: Types.ObjectId;
  reviewReason?: string;
  reviewHistory: OperatorProfileProvenanceReviewEntry[];
}

export interface OperatorDirectoryReviewEntry {
  decision: "approved" | "rejected";
  decidedAt: Date;
  decidedBy: Types.ObjectId;
  reason: string;
}

export interface OperatorProfileFields {
  userId: Types.ObjectId;
  licenseNumber: string;
  bio?: string;
  professionalTitle?: string;
  qualifications: string[];
  experienceYears?: number;
  departmentId: Types.ObjectId;
  /** Additional specialties only; the primary department must not be repeated. */
  specialtyDepartmentIds: Types.ObjectId[];
  /** Legacy records without classification are treated as demo by all API boundaries. */
  directoryRecordType: DoctorDirectoryRecordType;
  directoryReviewStatus: DoctorDirectoryReviewStatus;
  directoryReviewedAt?: Date;
  directoryReviewedBy?: Types.ObjectId;
  /** Public visibility expires when the oldest currently required source becomes stale. */
  directoryApprovalExpiresAt?: Date;
  directoryReviewReason?: string;
  directoryReviewHistory: OperatorDirectoryReviewEntry[];
  profileProvenance: OperatorProfileProvenanceEntry[];
  clinicIds: Types.ObjectId[];
  verificationStatus: VerificationStatus;
  verificationSubmittedAt?: Date;
  /** Persisted reason shown to the operator after a rejection. */
  verificationRejectionReason?: string;
  verificationEvidenceHistory: OperatorVerificationEvidenceEntry[];
  verifiedAt?: Date;
  verifiedBy?: Types.ObjectId;
  /**
   * Private verification-document identifiers. The field is sensitive and is
   * never included in management DTOs: documents are exposed only through
   * admin-only audited endpoints. Intentionally not linked to the
   * patient-owned `MedicalDocument` collection.
   */
  verificationDocumentIds: Types.ObjectId[];
  /** Structured BM&DC registration data (never publicly exposed). */
  bmdcRegistrationNumber?: string;
  /** Exact submitted string retained for audit; never publicly exposed. */
  bmdcRegistrationNumberOriginal?: string;
  bmdcConfirmationStatus?: BmdcConfirmationStatus;
  bmdcEvidenceSource?: BmdcEvidenceSource;
  bmdcEvidenceType?: BmdcEvidenceType;
  bmdcEvidenceDocumentIds?: Types.ObjectId[];
  bmdcConfirmedAt?: Date;
  bmdcConfirmedBy?: Types.ObjectId;
  bmdcRejectionReason?: string;
  bmdcReviewHistory: OperatorBmdcReviewEntry[];
  createdAt: Date;
  updatedAt: Date;
}

function trimStringArraySetter(value: unknown): unknown {
  if (!Array.isArray(value)) {
    return value;
  }

  return value.map((item) =>
    typeof item === "string" ? item.trim() : item,
  );
}

function isValidQualifications(value: string[]): boolean {
  return (
    value.length <= OPERATOR_QUALIFICATIONS_MAX_COUNT &&
    value.every(
      (item) =>
        item.length > 0 &&
        item.length <= OPERATOR_QUALIFICATION_MAX_LENGTH,
    ) &&
    new Set(value).size === value.length
  );
}

function isValidSpecialtyDepartmentIds(value: Types.ObjectId[]): boolean {
  return (
    value.length <= OPERATOR_SPECIALTIES_MAX_COUNT &&
    new Set(value.map((item) => item.toString())).size === value.length
  );
}

function isHttpsSourceUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isFreshSourceDate(checkedAt: Date, now: Date): boolean {
  const checkedAtMs = checkedAt.getTime();
  return (
    Number.isFinite(checkedAtMs) &&
    checkedAtMs <= now.getTime() &&
    now.getTime() - checkedAtMs <
      PROFILE_PROVENANCE_STALE_AFTER_DAYS * 24 * 60 * 60 * 1000
  );
}

function hasAcceptedProfileSource(
  sources: OperatorProfileProvenanceEntry[],
  field: ProfileProvenanceField,
  claimKey: string,
  now: Date,
): boolean {
  const matching = sources.filter(
    (source) => source.field === field && source.claimKey === claimKey,
  );
  return (
    !matching.some((source) => source.reviewStatus === "conflict") &&
    matching.some(
      (source) =>
        source.reviewStatus === "accepted" &&
        isFreshSourceDate(source.checkedAt, now),
    )
  );
}

const profileProvenanceReviewSchema = new Schema<OperatorProfileProvenanceReviewEntry>(
  {
    decision: {
      type: String,
      enum: ["accepted", "rejected", "conflict", "stale"],
      required: true,
    },
    decidedAt: { type: Date, required: true },
    decidedBy: objectIdRef("User", true),
    reason: {
      type: String,
      trim: true,
      maxlength: PROFILE_PROVENANCE_REVIEW_REASON_MAX_LENGTH,
    },
  },
  { _id: false },
);

const profileProvenanceSchema = new Schema<OperatorProfileProvenanceEntry>(
  {
    field: {
      type: String,
      enum: [...PROFILE_PROVENANCE_FIELDS],
      required: true,
    },
    claimKey: {
      type: String,
      trim: true,
      required: true,
      maxlength: OPERATOR_PROFILE_SOURCE_CLAIM_KEY_MAX_LENGTH,
    },
    sourceType: {
      type: String,
      enum: [...PROFILE_PROVENANCE_SOURCE_TYPES],
      required: true,
    },
    sourceUrl: {
      type: String,
      trim: true,
      required: true,
      maxlength: OPERATOR_PROFILE_SOURCE_URL_MAX_LENGTH,
      validate: {
        validator: isHttpsSourceUrl,
        message: "sourceUrl must be HTTPS and must not contain credentials",
      },
    },
    checkedAt: { type: Date, required: true },
    pageLocator: {
      type: String,
      trim: true,
      required: true,
      maxlength: OPERATOR_PROFILE_SOURCE_LOCATOR_MAX_LENGTH,
    },
    reviewStatus: {
      type: String,
      enum: [...PROFILE_PROVENANCE_REVIEW_STATUSES],
      default: "pending",
      required: true,
    },
    reviewedAt: Date,
    reviewedBy: objectIdRef("User", false),
    reviewReason: {
      type: String,
      trim: true,
      maxlength: PROFILE_PROVENANCE_REVIEW_REASON_MAX_LENGTH,
    },
    reviewHistory: { type: [profileProvenanceReviewSchema], default: [] },
  },
  { timestamps: false },
);

const directoryReviewHistorySchema = new Schema<OperatorDirectoryReviewEntry>(
  {
    decision: { type: String, enum: ["approved", "rejected"], required: true },
    decidedAt: { type: Date, required: true },
    decidedBy: objectIdRef("User", true),
    reason: {
      type: String,
      trim: true,
      required: true,
      maxlength: DOCTOR_DIRECTORY_REVIEW_REASON_MAX_LENGTH,
    },
  },
  { _id: false },
);

const operatorProfileSchema = new Schema<OperatorProfileFields>(
  {
    userId: objectIdRef("User"),
    licenseNumber: {
      type: String,
      required: true,
      trim: true,
      maxlength: LICENSE_NUMBER_MAX_LENGTH,
    },
    bio: {
      type: String,
      trim: true,
      maxlength: OPERATOR_BIO_MAX_LENGTH,
    },
    professionalTitle: {
      type: String,
      trim: true,
      maxlength: OPERATOR_PROFESSIONAL_TITLE_MAX_LENGTH,
    },
    qualifications: {
      type: [String],
      default: [],
      set: trimStringArraySetter,
      validate: {
        validator: isValidQualifications,
        message: `qualifications must contain at most ${OPERATOR_QUALIFICATIONS_MAX_COUNT} unique non-empty strings of at most ${OPERATOR_QUALIFICATION_MAX_LENGTH} characters`,
      },
    },
    experienceYears: {
      type: Number,
      min: 0,
      max: OPERATOR_EXPERIENCE_YEARS_MAX,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: "experienceYears must be an integer",
      },
    },
    departmentId: objectIdRef("Department"),
    specialtyDepartmentIds: {
      type: [{ type: Schema.Types.ObjectId, ref: "Department" }],
      default: [],
      validate: {
        validator: isValidSpecialtyDepartmentIds,
        message: `specialtyDepartmentIds must contain at most ${OPERATOR_SPECIALTIES_MAX_COUNT} unique Department references`,
      },
    },
    directoryRecordType: {
      type: String,
      enum: [...DOCTOR_DIRECTORY_RECORD_TYPES],
      default: "demo",
      required: true,
    },
    directoryReviewStatus: {
      type: String,
      enum: [...DOCTOR_DIRECTORY_REVIEW_STATUSES],
      default: "not_required",
      required: true,
    },
    directoryReviewedAt: Date,
    directoryReviewedBy: objectIdRef("User", false),
    directoryApprovalExpiresAt: Date,
    directoryReviewReason: {
      type: String,
      trim: true,
      maxlength: DOCTOR_DIRECTORY_REVIEW_REASON_MAX_LENGTH,
    },
    directoryReviewHistory: {
      type: [directoryReviewHistorySchema],
      default: [],
    },
    profileProvenance: {
      type: [profileProvenanceSchema],
      default: [],
      validate: {
        validator: (value: OperatorProfileProvenanceEntry[]) =>
          value.length <= OPERATOR_PROFILE_PROVENANCE_MAX_COUNT,
        message: `profileProvenance must contain at most ${OPERATOR_PROFILE_PROVENANCE_MAX_COUNT} entries`,
      },
    },
    clinicIds: {
      type: [{ type: Schema.Types.ObjectId, ref: "Clinic" }],
      default: [],
    },
    verificationStatus: {
      type: String,
      enum: [...VERIFICATION_STATUSES],
      default: "pending",
      required: true,
    },
    verificationSubmittedAt: {
      type: Date,
    },
    verificationRejectionReason: {
      type: String,
      trim: true,
      maxlength: VERIFICATION_REJECTION_REASON_MAX_LENGTH,
    },
    // Append-only decision evidence: each completed decision keeps the exact
    // document ids it reviewed, independent of later uploads/deletions.
    verificationEvidenceHistory: {
      type: [
        new Schema<OperatorVerificationEvidenceEntry>(
          {
            decision: {
              type: String,
              enum: ["verified", "rejected"],
              required: true,
            },
            documentIds: {
              type: [Schema.Types.ObjectId],
              default: [],
            },
            decidedAt: {
              type: Date,
              required: true,
            },
            decidedBy: objectIdRef("User", false),
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    verifiedAt: {
      type: Date,
    },
    verifiedBy: objectIdRef("User", false),
    // Kept sensitive and empty for Phase 5; intentionally not a MedicalDocument
    // reference because patient clinical documents must not back operator
    // verification evidence.
    verificationDocumentIds: {
      type: [Schema.Types.ObjectId],
      default: [],
    },
    bmdcRegistrationNumber: {
      type: String,
      trim: true,
      maxlength: BMDC_REGISTRATION_NUMBER_MAX_LENGTH,
    },
    bmdcRegistrationNumberOriginal: {
      type: String,
      trim: true,
      maxlength: BMDC_REGISTRATION_NUMBER_ORIGINAL_MAX_LENGTH,
    },
    bmdcConfirmationStatus: {
      type: String,
      enum: [...BMDC_CONFIRMATION_STATUSES],
      default: "not_submitted",
    },
    bmdcEvidenceSource: {
      type: String,
      enum: [...BMDC_EVIDENCE_SOURCES],
    },
    bmdcEvidenceType: {
      type: String,
      enum: [...BMDC_EVIDENCE_TYPES],
    },
    bmdcEvidenceDocumentIds: {
      type: [Schema.Types.ObjectId],
      default: [],
    },
    bmdcConfirmedAt: {
      type: Date,
    },
    bmdcConfirmedBy: objectIdRef("User", false),
    bmdcRejectionReason: {
      type: String,
      trim: true,
      maxlength: BMDC_REVIEW_REASON_MAX_LENGTH,
    },
    bmdcReviewHistory: {
      type: [
        new Schema<OperatorBmdcReviewEntry>(
          {
            decision: {
              type: String,
              enum: [
                "internally_reviewed",
                "officially_confirmed",
                "rejected",
              ],
              required: true,
            },
            evidenceSource: {
              type: String,
              enum: [...BMDC_EVIDENCE_SOURCES],
              required: true,
            },
            evidenceType: {
              type: String,
              enum: [...BMDC_EVIDENCE_TYPES],
              required: true,
            },
            documentIds: {
              type: [Schema.Types.ObjectId],
              default: [],
            },
            decidedAt: {
              type: Date,
              required: true,
            },
            decidedBy: objectIdRef("User", true),
            reason: {
              type: String,
              trim: true,
              maxlength: BMDC_REVIEW_REASON_MAX_LENGTH,
            },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

operatorProfileSchema.pre("validate", function () {
  const primaryDepartmentId = this.departmentId?.toString();
  if (
    primaryDepartmentId &&
    this.specialtyDepartmentIds?.some(
      (departmentId) => departmentId.toString() === primaryDepartmentId,
    )
  ) {
    this.invalidate(
      "specialtyDepartmentIds",
      "Additional specialties must not repeat the primary department.",
    );
  }
  for (const [index, source] of (this.profileProvenance ?? []).entries()) {
    if (
      source.reviewStatus !== "pending" &&
      (!source.reviewedAt || !source.reviewedBy)
    ) {
      this.invalidate(
        `profileProvenance.${index}.reviewedBy`,
        "A reviewed source reference requires reviewer identity and timestamp.",
      );
    }
  }

  if (this.directoryRecordType === "demo") {
    if (this.directoryReviewStatus !== "not_required") {
      this.invalidate(
        "directoryReviewStatus",
        "Demo records do not use the real-directory approval lifecycle.",
      );
    }
  } else {
    if (this.directoryReviewStatus === "not_required") {
      this.invalidate(
        "directoryReviewStatus",
        "Real records require a pending, approved, or rejected directory review.",
      );
    }
    if (this.directoryReviewStatus === "approved") {
      if (!this.directoryReviewedAt) {
        this.invalidate(
          "directoryReviewedAt",
          "directoryReviewedAt is required for an approved real record",
        );
      }
      if (!this.directoryReviewedBy) {
        this.invalidate(
          "directoryReviewedBy",
          "directoryReviewedBy is required for an approved real record",
        );
      }
      if (
        !this.directoryApprovalExpiresAt ||
        this.directoryApprovalExpiresAt.getTime() <= Date.now()
      ) {
        this.invalidate(
          "directoryApprovalExpiresAt",
          "A real directory approval requires a future provenance freshness expiry.",
        );
      }
      const sources = this.profileProvenance ?? [];
      const now = new Date();
      const requiredClaims: Array<[ProfileProvenanceField, string]> = [
        ["departmentId", this.departmentId?.toString() ?? ""],
      ];
      if (this.professionalTitle?.trim()) {
        requiredClaims.push(["professionalTitle", this.professionalTitle.trim()]);
      }
      if (this.bio?.trim()) {
        requiredClaims.push(["bio", this.bio.trim()]);
      }
      for (const qualification of this.qualifications ?? []) {
        requiredClaims.push(["qualifications", qualification]);
      }
      if (this.experienceYears !== undefined) {
        requiredClaims.push(["experienceYears", String(this.experienceYears)]);
      }
      for (const specialtyId of this.specialtyDepartmentIds ?? []) {
        requiredClaims.push(["specialtyDepartmentIds", specialtyId.toString()]);
      }
      for (const clinicId of this.clinicIds ?? []) {
        requiredClaims.push(["clinicAffiliations", clinicId.toString()]);
      }
      const hasCurrentAcceptedSource = (field: ProfileProvenanceField, claimKey?: string) => {
        const matching = sources.filter(
          (source) =>
            source.field === field &&
            (claimKey === undefined || source.claimKey === claimKey),
        );
        return (
          matching.length > 0 &&
          !matching.some((source) => source.reviewStatus === "conflict") &&
          matching.some(
            (source) =>
              source.reviewStatus === "accepted" &&
              isFreshSourceDate(source.checkedAt, now),
          )
        );
      };
      if (!hasCurrentAcceptedSource("name")) {
        this.invalidate(
          "directoryReviewStatus",
          "An accepted current source for the account name is required for real directory approval.",
        );
      }
      for (const [field, claimKey] of requiredClaims) {
        if (!hasCurrentAcceptedSource(field, claimKey)) {
          this.invalidate(
            "directoryReviewStatus",
            `An accepted current provenance source is required for ${field}.`,
          );
        }
      }
    }
  }

  if (this.verificationStatus === "verified") {
    if (!this.verifiedAt) {
      this.invalidate(
        "verifiedAt",
        "verifiedAt is required when verificationStatus is verified",
      );
    }
    if (!this.verifiedBy) {
      this.invalidate(
        "verifiedBy",
        "verifiedBy is required when verificationStatus is verified",
      );
    }
  }
  if (this.bmdcRegistrationNumber && !this.bmdcRegistrationNumberOriginal) {
    this.invalidate(
      "bmdcRegistrationNumberOriginal",
      "bmdcRegistrationNumberOriginal is required when a BM&DC registration number is stored",
    );
  }
  if (this.bmdcConfirmationStatus === "officially_confirmed") {
    if (!this.bmdcRegistrationNumber) {
      this.invalidate(
        "bmdcRegistrationNumber",
        "bmdcRegistrationNumber is required when BM&DC evidence is confirmed",
      );
    }
    if (
      this.bmdcEvidenceSource !== "bmdc_official_document" &&
      this.bmdcEvidenceSource !== "bmdc_official_portal"
    ) {
      this.invalidate(
        "bmdcEvidenceSource",
        "officially_confirmed requires authoritative BM&DC evidence source",
      );
    }
    if (
      this.bmdcEvidenceType !== "registration_certificate" &&
      this.bmdcEvidenceType !== "verification_letter" &&
      this.bmdcEvidenceType !== "official_portal_record"
    ) {
      this.invalidate(
        "bmdcEvidenceType",
        "officially_confirmed requires authoritative BM&DC evidence type",
      );
    }
    if (!this.bmdcConfirmedAt) {
      this.invalidate(
        "bmdcConfirmedAt",
        "bmdcConfirmedAt is required when BM&DC evidence is confirmed",
      );
    }
    if (!this.bmdcConfirmedBy) {
      this.invalidate(
        "bmdcConfirmedBy",
        "bmdcConfirmedBy is required when BM&DC evidence is confirmed",
      );
    }
    if (!this.bmdcEvidenceDocumentIds || this.bmdcEvidenceDocumentIds.length === 0) {
      this.invalidate(
        "bmdcEvidenceDocumentIds",
        "officially_confirmed requires reviewed private evidence documents",
      );
    }
  }
});

applyModelConventions(operatorProfileSchema, {
  sensitiveFields: [
    "verificationDocumentIds",
    "bmdcEvidenceDocumentIds",
    "profileProvenance",
    "directoryReviewHistory",
    "directoryReviewedBy",
    "directoryReviewReason",
  ],
});

operatorProfileSchema.index(
  { userId: 1 },
  { unique: true, name: "uniq_operator_profiles_user_id" },
);

operatorProfileSchema.index(
  { licenseNumber: 1 },
  { unique: true, name: "uniq_operator_profiles_license_number" },
);

// Prevents two active profiles from claiming the same normalized BM&DC
// registration number. Legacy profiles without a BM&DC number are excluded.
operatorProfileSchema.index(
  { bmdcRegistrationNumber: 1 },
  {
    unique: true,
    partialFilterExpression: { bmdcRegistrationNumber: { $type: "string" } },
    name: "uniq_operator_profiles_bmdc_registration_number",
  },
);

operatorProfileSchema.index(
  { departmentId: 1, verificationStatus: 1 },
  { name: "idx_operator_profiles_department_status" },
);

operatorProfileSchema.index(
  { clinicIds: 1, verificationStatus: 1 },
  { name: "idx_operator_profiles_clinics_status" },
);

operatorProfileSchema.index(
  {
    directoryRecordType: 1,
    directoryReviewStatus: 1,
    verificationStatus: 1,
    directoryApprovalExpiresAt: 1,
  },
  { name: "idx_operator_profiles_directory_visibility" },
);

operatorProfileSchema.index(
  { specialtyDepartmentIds: 1, verificationStatus: 1, directoryReviewStatus: 1 },
  { name: "idx_operator_profiles_specialties_visibility" },
);

export const OperatorProfile = registerModel<OperatorProfileFields>(
  OPERATOR_PROFILE_MODEL_NAME,
  COLLECTION_NAMES.operatorProfiles,
  operatorProfileSchema,
);

export type OperatorProfileDocument =
  HydratedDocument<OperatorProfileFields>;
