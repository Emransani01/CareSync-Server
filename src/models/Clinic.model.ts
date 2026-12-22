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
import { normalizeSlugSetter, SLUG_PATTERN } from "./shared/slug.js";

export const CLINIC_MODEL_NAME = "Clinic" as const;

export const CLINIC_NAME_MAX_LENGTH = 160;
export const CLINIC_SLUG_MAX_LENGTH = 160;
export const CLINIC_DESCRIPTION_MAX_LENGTH = 3000;
export const CLINIC_ADDRESS_MAX_LENGTH = 300;
export const CLINIC_CITY_MAX_LENGTH = 100;
export const CLINIC_IMAGE_URL_MAX_LENGTH = 2048;
export const CLINIC_IMAGE_PUBLIC_ID_MAX_LENGTH = 255;
export const CLINIC_AMENITY_MAX_LENGTH = 80;
export const CLINIC_AMENITIES_MAX_COUNT = 50;

export interface ClinicLocation {
  type: "Point";
  coordinates: number[];
}

export interface ClinicFields {
  name: string;
  slug: string;
  description?: string;
  address: string;
  city: string;
  location: ClinicLocation;
  imageUrl?: string;
  imagePublicId?: string;
  departmentIds: Types.ObjectId[];
  amenities: string[];
  verificationStatus: VerificationStatus;
  verificationSubmittedAt?: Date;
  verifiedAt?: Date;
  verifiedBy?: Types.ObjectId;
  verificationDocumentIds: Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

function isValidGeoPointCoordinates(value: number[]): boolean {
  if (!Array.isArray(value) || value.length !== 2) {
    return false;
  }

  const longitude = value[0];
  const latitude = value[1];

  return (
    typeof longitude === "number" &&
    typeof latitude === "number" &&
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= -180 &&
    longitude <= 180 &&
    latitude >= -90 &&
    latitude <= 90
  );
}

const clinicLocationSchema = new Schema<ClinicLocation>(
  {
    type: {
      type: String,
      enum: ["Point"],
      default: "Point",
      required: true,
    },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator: isValidGeoPointCoordinates,
        message:
          "coordinates must be [longitude, latitude] with valid GeoJSON bounds",
      },
    },
  },
  { _id: false, versionKey: false },
);

function trimStringArraySetter(value: unknown): unknown {
  if (!Array.isArray(value)) {
    return value;
  }

  return value.map((item) =>
    typeof item === "string" ? item.trim() : item,
  );
}

function isValidAmenities(value: string[]): boolean {
  return (
    value.length <= CLINIC_AMENITIES_MAX_COUNT &&
    value.every(
      (item) =>
        item.length > 0 && item.length <= CLINIC_AMENITY_MAX_LENGTH,
    ) &&
    new Set(value).size === value.length
  );
}

const clinicSchema = new Schema<ClinicFields>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: CLINIC_NAME_MAX_LENGTH,
    },
    slug: {
      type: String,
      required: true,
      set: normalizeSlugSetter,
      lowercase: true,
      match: [SLUG_PATTERN, "slug must be lowercase kebab-case"],
      maxlength: CLINIC_SLUG_MAX_LENGTH,
    },
    description: {
      type: String,
      trim: true,
      maxlength: CLINIC_DESCRIPTION_MAX_LENGTH,
    },
    address: {
      type: String,
      required: true,
      trim: true,
      maxlength: CLINIC_ADDRESS_MAX_LENGTH,
    },
    city: {
      type: String,
      required: true,
      trim: true,
      maxlength: CLINIC_CITY_MAX_LENGTH,
    },
    location: {
      type: clinicLocationSchema,
      required: true,
    },
    imageUrl: {
      type: String,
      trim: true,
      maxlength: CLINIC_IMAGE_URL_MAX_LENGTH,
      match: [/^https?:\/\/\S+$/i, "imageUrl must be an http(s) URL"],
    },
    imagePublicId: {
      type: String,
      trim: true,
      maxlength: CLINIC_IMAGE_PUBLIC_ID_MAX_LENGTH,
    },
    departmentIds: {
      type: [{ type: Schema.Types.ObjectId, ref: "Department" }],
      default: [],
    },
    amenities: {
      type: [String],
      default: [],
      set: trimStringArraySetter,
      validate: {
        validator: isValidAmenities,
        message: `amenities must contain at most ${CLINIC_AMENITIES_MAX_COUNT} unique non-empty strings of at most ${CLINIC_AMENITY_MAX_LENGTH} characters`,
      },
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
    verificationDocumentIds: {
      type: [{ type: Schema.Types.ObjectId, ref: "MedicalDocument" }],
      default: [],
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

clinicSchema.pre("validate", function () {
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

applyModelConventions(clinicSchema, {
  sensitiveFields: ["imagePublicId", "verificationDocumentIds"],
});

clinicSchema.index(
  { slug: 1 },
  { unique: true, name: "uniq_clinics_slug" },
);

clinicSchema.index(
  { location: "2dsphere" },
  { name: "geo_clinics_location" },
);

clinicSchema.index(
  { city: 1, verificationStatus: 1 },
  { name: "idx_clinics_city_status" },
);

clinicSchema.index(
  { departmentIds: 1, verificationStatus: 1 },
  { name: "idx_clinics_departments_status" },
);

export const Clinic = registerModel<ClinicFields>(
  CLINIC_MODEL_NAME,
  COLLECTION_NAMES.clinics,
  clinicSchema,
);

export type ClinicDocument = HydratedDocument<ClinicFields>;
