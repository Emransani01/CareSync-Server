import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import { REVIEW_STATUSES, type ReviewStatus } from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const REVIEW_MODEL_NAME = "Review" as const;
export const REVIEW_COMMENT_MAX_LENGTH = 2000;
export const REVIEW_MODERATION_REASON_MAX_LENGTH = 1000;

export interface ReviewFields {
  appointmentId: Types.ObjectId;
  patientId: Types.ObjectId;
  operatorId: Types.ObjectId;
  clinicId: Types.ObjectId;
  rating: number;
  comment?: string;
  status: ReviewStatus;
  moderatedBy?: Types.ObjectId;
  moderatedAt?: Date;
  moderationReason?: string;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const reviewSchema = new Schema<ReviewFields>(
  {
    appointmentId: objectIdRef("Appointment"),
    patientId: objectIdRef("User"),
    operatorId: objectIdRef("User"),
    clinicId: objectIdRef("Clinic"),
    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: "rating must be an integer between 1 and 5",
      },
    },
    comment: {
      type: String,
      trim: true,
      maxlength: REVIEW_COMMENT_MAX_LENGTH,
    },
    status: {
      type: String,
      enum: [...REVIEW_STATUSES],
      required: true,
      default: "pending",
    },
    moderatedBy: objectIdRef("User", false),
    moderatedAt: {
      type: Date,
    },
    moderationReason: {
      type: String,
      trim: true,
      maxlength: REVIEW_MODERATION_REASON_MAX_LENGTH,
    },
    deletedAt: {
      type: Date,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(reviewSchema);

// One review per appointment.
reviewSchema.index(
  { appointmentId: 1 },
  { unique: true, name: "uniq_reviews_appointment_id" },
);

reviewSchema.index(
  { operatorId: 1, status: 1, createdAt: -1 },
  { name: "idx_reviews_operator_status_created" },
);

reviewSchema.index(
  { clinicId: 1, status: 1, createdAt: -1 },
  { name: "idx_reviews_clinic_status_created" },
);

reviewSchema.index(
  { patientId: 1, createdAt: -1 },
  { name: "idx_reviews_patient_created" },
);

export const Review = registerModel<ReviewFields>(
  REVIEW_MODEL_NAME,
  COLLECTION_NAMES.reviews,
  reviewSchema,
);

export type ReviewDocument = HydratedDocument<ReviewFields>;
