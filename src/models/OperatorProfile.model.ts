import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  VERIFICATION_STATUSES,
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

export interface OperatorProfileFields {
  userId: Types.ObjectId;
  licenseNumber: string;
  bio?: string;
  qualifications: string[];
  experienceYears?: number;
  departmentId: Types.ObjectId;
  clinicIds: Types.ObjectId[];
  verificationStatus: VerificationStatus;
  verificationSubmittedAt?: Date;
  verifiedAt?: Date;
  verifiedBy?: Types.ObjectId;
  /**
   * Private verification-document identifiers. The field is sensitive and is
   * never included in management DTOs: documents are exposed only through
   * admin-only audited endpoints. Intentionally not linked to the
   * patient-owned `MedicalDocument` collection.
   */
  verificationDocumentIds: Types.ObjectId[];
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
  },
  MODEL_SCHEMA_OPTIONS,
);

operatorProfileSchema.pre("validate", function () {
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
});

applyModelConventions(operatorProfileSchema, {
  sensitiveFields: ["verificationDocumentIds"],
});

operatorProfileSchema.index(
  { userId: 1 },
  { unique: true, name: "uniq_operator_profiles_user_id" },
);

operatorProfileSchema.index(
  { licenseNumber: 1 },
  { unique: true, name: "uniq_operator_profiles_license_number" },
);

operatorProfileSchema.index(
  { departmentId: 1, verificationStatus: 1 },
  { name: "idx_operator_profiles_department_status" },
);

operatorProfileSchema.index(
  { clinicIds: 1, verificationStatus: 1 },
  { name: "idx_operator_profiles_clinics_status" },
);

export const OperatorProfile = registerModel<OperatorProfileFields>(
  OPERATOR_PROFILE_MODEL_NAME,
  COLLECTION_NAMES.operatorProfiles,
  operatorProfileSchema,
);

export type OperatorProfileDocument =
  HydratedDocument<OperatorProfileFields>;
