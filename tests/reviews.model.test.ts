import mongoose, { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import {
  Review,
  REVIEW_MODEL_NAME,
  type ReviewFields,
} from "../src/models/Review.model.js";
import { COLLECTION_NAMES } from "../src/models/shared/collectionNames.js";

const APPOINTMENT_ID = new Types.ObjectId();
const PATIENT_ID = new Types.ObjectId();
const OPERATOR_ID = new Types.ObjectId();
const CLINIC_ID = new Types.ObjectId();
const MODERATOR_ID = new Types.ObjectId();

type RawInput = Partial<Record<keyof ReviewFields, unknown>>;

function validInput(
  overrides: Partial<ReviewFields> = {},
): Partial<ReviewFields> {
  return {
    appointmentId: APPOINTMENT_ID,
    patientId: PATIENT_ID,
    operatorId: OPERATOR_ID,
    clinicId: CLINIC_ID,
    rating: 5,
    ...overrides,
  };
}

async function validationErrorFor(
  input: RawInput,
): Promise<mongoose.Error.ValidationError> {
  const error = await new Review(input as Partial<ReviewFields>)
    .validate()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(mongoose.Error.ValidationError);
  return error as mongoose.Error.ValidationError;
}

describe("Review model registration and conventions", () => {
  it("registers with the explicit reviews collection", () => {
    expect(Review.modelName).toBe("Review");
    expect(REVIEW_MODEL_NAME).toBe("Review");
    expect(Review.collection.collectionName).toBe("reviews");
    expect(COLLECTION_NAMES.reviews).toBe("reviews");
    expect(mongoose.models.Review).toBe(Review);
  });

  it("uses shared schema options and UTC timestamps", () => {
    expect(Review.schema.options.timestamps).toBe(true);
    expect(Review.schema.options.versionKey).toBe(false);
    expect(Review.schema.options.strict).toBe(true);
    expect(Review.schema.options.autoIndex).toBe(false);
    expect(Review.schema.path("createdAt")?.instance).toBe("Date");
    expect(Review.schema.path("updatedAt")?.instance).toBe("Date");
  });

  it("defines only allowlisted paths and no restore fields", () => {
    expect(Object.keys(Review.schema.paths).sort()).toEqual(
      [
        "appointmentId",
        "patientId",
        "operatorId",
        "clinicId",
        "rating",
        "comment",
        "status",
        "moderatedBy",
        "moderatedAt",
        "moderationReason",
        "deletedAt",
        "_id",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
    expect(Review.schema.path("restoredAt")).toBeUndefined();
    expect(Review.schema.path("restoredBy")).toBeUndefined();
  });

  it("defines one-review-per-appointment unique index and moderation indexes", () => {
    const indexes = Review.schema.indexes();
    const appointmentIndex = indexes.find(
      ([fields]) => "appointmentId" in fields,
    );
    expect(appointmentIndex?.[0]).toEqual({ appointmentId: 1 });
    expect(appointmentIndex?.[1]).toMatchObject({
      unique: true,
      name: "uniq_reviews_appointment_id",
    });
    expect(
      indexes.find(
        ([fields]) =>
          "operatorId" in fields && "status" in fields && "createdAt" in fields,
      )?.[1],
    ).toMatchObject({ name: "idx_reviews_operator_status_created" });
    expect(
      indexes.some(([, options]) => options.expireAfterSeconds !== undefined),
    ).toBe(false);
  });
});

describe("Review fields, moderation lifecycle, and validation", () => {
  it("accepts a valid review with pending default", async () => {
    const review = new Review(validInput());
    await expect(review.validate()).resolves.toBeUndefined();
    expect(review.status).toBe("pending");
    expect(review.comment).toBeUndefined();
  });

  it("requires appointment, patient, operator, clinic, and rating", async () => {
    const error = await validationErrorFor({});
    for (const field of [
      "appointmentId",
      "patientId",
      "operatorId",
      "clinicId",
      "rating",
    ]) {
      expect(error.errors[field]?.kind).toBe("required");
    }
  });

  it("references Appointment, User, and Clinic", () => {
    expect(Review.schema.path("appointmentId")?.options.ref).toBe(
      "Appointment",
    );
    expect(Review.schema.path("patientId")?.options.ref).toBe("User");
    expect(Review.schema.path("operatorId")?.options.ref).toBe("User");
    expect(Review.schema.path("clinicId")?.options.ref).toBe("Clinic");
  });

  it("validates integer rating 1 through 5", async () => {
    for (const rating of [0, 6]) {
      const rangeError = await validationErrorFor(validInput({ rating }));
      expect(["min", "max"]).toContain(rangeError.errors.rating?.kind);
    }
    for (const rating of [4.5, Number.NaN]) {
      const integerError = await validationErrorFor(validInput({ rating }));
      expect(integerError.errors.rating).toBeDefined();
    }
  });

  it("supports the Pending/Approved/Rejected/Deleted moderation lifecycle", async () => {
    const statuses = ["pending", "approved", "rejected", "deleted"] as const;
    for (const status of statuses) {
      const review = new Review(validInput({ status }));
      await expect(review.validate()).resolves.toBeUndefined();
    }
    const error = await validationErrorFor(
      validInput({ status: "restored" as never }),
    );
    expect(error.errors.status?.kind).toBe("enum");
  });

  it("supports moderation metadata and trims/limits text fields", async () => {
    const moderatedAt = new Date("2030-01-02T00:00:00.000Z");
    const review = new Review(
      validInput({
        status: "rejected",
        comment: "  Synthetic review comment  ",
        moderatedBy: MODERATOR_ID,
        moderatedAt,
        moderationReason: "  Synthetic moderation reason  ",
      }),
    );
    await expect(review.validate()).resolves.toBeUndefined();
    expect(review.comment).toBe("Synthetic review comment");
    expect(review.moderationReason).toBe("Synthetic moderation reason");
    expect(review.moderatedBy).toEqual(MODERATOR_ID);
    expect(review.moderatedAt?.toISOString()).toBe(moderatedAt.toISOString());

    const tooLong = await validationErrorFor(
      validInput({
        comment: "x".repeat(2001),
        moderationReason: "x".repeat(1001),
      }),
    );
    expect(tooLong.errors.comment?.kind).toBe("maxlength");
    expect(tooLong.errors.moderationReason?.kind).toBe("maxlength");
  });
});
