import { Schema, Types, type HydratedDocument } from "mongoose";

import {
  districtBelongsToDivision,
  DIVISION_SLUGS,
  isDistrictSlug,
} from "../locations/bangladeshLocations.js";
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
export const CLINIC_UPAZILA_MAX_LENGTH = 100;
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
  upazila?: string;
  /**
   * Structured Bangladesh location, stored as canonical slugs from
   * `src/locations/bangladeshLocations.ts`. Optional for backward
   * compatibility with legacy clinics that only have free-text `city`.
   * `division` and `district` must be provided together.
   */
  division?: string;
  district?: string;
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
    upazila: {
      type: String,
      trim: true,
      maxlength: CLINIC_UPAZILA_MAX_LENGTH,
    },
    // Optional structured location. Legacy records without these fields stay
    // valid; no value is ever guessed from `city`.
    division: {
      type: String,
      trim: true,
      lowercase: true,
      enum: {
        values: [...DIVISION_SLUGS],
        message: "division must be a supported Bangladesh division",
      },
    },
    district: {
      type: String,
      trim: true,
      lowercase: true,
      validate: {
        validator: (value: string) => isDistrictSlug(value),
        message: "district must be a supported Bangladesh district",
      },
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
  const hasDivision = this.division !== undefined;
  const hasDistrict = this.district !== undefined;
  if (hasDivision !== hasDistrict) {
    this.invalidate(
      "division",
      "division and district must be provided together",
    );
    this.invalidate(
      "district",
      "division and district must be provided together",
    );
  } else if (
    hasDivision &&
    hasDistrict &&
    this.division &&
    this.district &&
    !districtBelongsToDivision(this.district, this.division)
  ) {
    this.invalidate("district", "district must belong to the selected division");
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

// Supports public structured-location filtering by division/district while
// keeping verification status in the same compound index.
clinicSchema.index(
  { division: 1, district: 1, verificationStatus: 1 },
  { name: "idx_clinics_division_district_status" },
);
clinicSchema.index(
  { district: 1, verificationStatus: 1 },
  { name: "idx_clinics_district_status" },
);

export const Clinic = registerModel<ClinicFields>(
  CLINIC_MODEL_NAME,
  COLLECTION_NAMES.clinics,
  clinicSchema,
);

export type ClinicDocument = HydratedDocument<ClinicFields>;
