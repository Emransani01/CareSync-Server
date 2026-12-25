import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { createMongooseFavoriteRepository } from "../src/favorites/mongooseFavoriteRepository.js";
import { Appointment } from "../src/models/Appointment.model.js";
import { AuditLog } from "../src/models/AuditLog.model.js";
import { Favorite } from "../src/models/Favorite.model.js";
import { OperatorProfile } from "../src/models/OperatorProfile.model.js";
import { Review } from "../src/models/Review.model.js";
import { User } from "../src/models/User.model.js";
import { createMongooseReviewRepository } from "../src/reviews/mongooseReviewRepository.js";
import type { ReviewRecord } from "../src/reviews/reviewRepository.js";

const TEST_DB_NAME = "caresync_reviews_integration_test";
const LOCAL_HOST = "127.0.0.1";
const NOW = new Date("2026-08-05T10:00:00.000Z");

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let reviews: ReturnType<typeof createMongooseReviewRepository>;
let favorites: ReturnType<typeof createMongooseFavoriteRepository>;

function assertIsolatedTestConnection(): void {
  const connection = mongoose.connection;
  if (
    !replSet ||
    expectedMongoPort <= 0 ||
    connection.readyState !== 1 ||
    connection.name !== TEST_DB_NAME ||
    connection.host !== LOCAL_HOST ||
    connection.port !== expectedMongoPort
  ) {
    throw new Error(
      "Refusing to run review integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

async function clearCollections(): Promise<void> {
  assertIsolatedTestConnection();
  await Promise.all([
    Appointment.deleteMany({}),
    Review.deleteMany({}),
    Favorite.deleteMany({}),
    AuditLog.deleteMany({}),
    User.deleteMany({}),
    OperatorProfile.deleteMany({}),
  ]);
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: {
      count: 1,
      dbName: TEST_DB_NAME,
      storageEngine: "wiredTiger",
    },
  });
  const port = replSet.servers[0]?.instanceInfo?.port;
  if (!port) {
    throw new Error("In-memory MongoDB replica set did not expose a port.");
  }
  expectedMongoPort = port;
  await connectDatabase(replSet.getUri(TEST_DB_NAME));
  assertIsolatedTestConnection();
  await Promise.all([
    Appointment.createIndexes(),
    Review.createIndexes(),
    Favorite.createIndexes(),
    AuditLog.createIndexes(),
    User.createIndexes(),
    OperatorProfile.createIndexes(),
  ]);
  reviews = createMongooseReviewRepository({ now: () => NOW });
  favorites = createMongooseFavoriteRepository();
}, 180_000);

afterAll(async () => {
  const memoryServer = replSet;
  try {
    if (
      memoryServer &&
      expectedMongoPort > 0 &&
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME &&
      mongoose.connection.host === LOCAL_HOST &&
      mongoose.connection.port === expectedMongoPort
    ) {
      await mongoose.connection.dropDatabase();
    }
  } finally {
    try {
      await disconnectDatabase();
    } finally {
      if (memoryServer) {
        await memoryServer.stop();
      }
    }
  }
}, 60_000);

beforeEach(async () => {
  await clearCollections();
});

async function seedCompletedAppointment(input: {
  patientId: Types.ObjectId;
  operatorId: Types.ObjectId;
  clinicId: Types.ObjectId;
  departmentId: Types.ObjectId;
}) {
  return Appointment.create({
    patientId: input.patientId,
    operatorId: input.operatorId,
    clinicId: input.clinicId,
    departmentId: input.departmentId,
    slotId: new Types.ObjectId(),
    mode: "online",
    status: "completed",
    startsAt: NOW,
    endsAt: new Date(NOW.getTime() + 30 * 60_000),
    consultationFeePoisha: 150_000,
    completedAt: NOW,
  });
}

function audit(action: string, actorId: string) {
  return {
    actorType: "user" as const,
    actorId,
    actorRole: "patient" as const,
    action,
    entityType: "Review",
    redactedSummary: "Synthetic audit summary",
  };
}

async function createReview(
  appointment: { id: string; patientId: string; operatorId: string; clinicId: string },
  rating: number,
): Promise<ReviewRecord> {
  const result = await reviews.createReview({
    appointmentId: appointment.id,
    patientId: appointment.patientId,
    operatorId: appointment.operatorId,
    clinicId: appointment.clinicId,
    rating,
    comment: "Synthetic comment",
    now: NOW,
    audit: audit("review.created", appointment.patientId),
  });
  if (result.status !== "created") {
    throw new Error(`Expected created review, got ${result.status}`);
  }
  return result.review;
}

describe("review and favorite Mongoose repositories", () => {
  it("enforces completed ownership, uniqueness, transactional audit, moderation, and soft deletion", async () => {
    const departmentId = new Types.ObjectId();
    const clinicId = new Types.ObjectId();
    const operatorId = new Types.ObjectId();
    const patientId = new Types.ObjectId();
    const otherPatientId = new Types.ObjectId();
    const completed = await seedCompletedAppointment({
      patientId,
      operatorId,
      clinicId,
      departmentId,
    });
    const pending = await Appointment.create({
      patientId,
      operatorId,
      clinicId,
      departmentId,
      slotId: new Types.ObjectId(),
      mode: "in_person",
      status: "pending",
      startsAt: NOW,
      endsAt: new Date(NOW.getTime() + 30 * 60_000),
      consultationFeePoisha: 150_000,
    });
    const appointment = {
      id: completed._id.toString(),
      patientId: patientId.toString(),
      operatorId: operatorId.toString(),
      clinicId: clinicId.toString(),
    };

    const pendingResult = await reviews.createReview({
      appointmentId: pending._id.toString(),
      patientId: appointment.patientId,
      operatorId: appointment.operatorId,
      clinicId: appointment.clinicId,
      rating: 5,
      now: NOW,
      audit: audit("review.created", appointment.patientId),
    });
    expect(pendingResult.status).toBe("appointment-not-eligible");

    const wrongOwner = await reviews.createReview({
      appointmentId: appointment.id,
      patientId: otherPatientId.toString(),
      operatorId: appointment.operatorId,
      clinicId: appointment.clinicId,
      rating: 5,
      now: NOW,
      audit: audit("review.created", otherPatientId.toString()),
    });
    expect(wrongOwner.status).toBe("appointment-not-eligible");

    const created = await createReview(appointment, 5);
    expect(created.status).toBe("pending");
    const duplicate = await reviews.createReview({
      appointmentId: appointment.id,
      patientId: appointment.patientId,
      operatorId: appointment.operatorId,
      clinicId: appointment.clinicId,
      rating: 4,
      now: NOW,
      audit: audit("review.created", appointment.patientId),
    });
    expect(duplicate.status).toBe("duplicate");
    if (duplicate.status === "duplicate") {
      expect(duplicate.review.id).toBe(created.id);
    }
    expect(await AuditLog.countDocuments({ action: "review.created" })).toBe(1);

    const approved = await reviews.moderateReview({
      reviewId: created.id,
      expectedStatus: "pending",
      nextStatus: "approved",
      moderatedBy: new Types.ObjectId().toString(),
      moderationReason: "Synthetic approval",
      now: new Date(NOW.getTime() + 1_000),
      audit: {
        actorType: "user",
        actorId: new Types.ObjectId().toString(),
        actorRole: "admin",
        action: "review.moderated",
        entityType: "Review",
        redactedSummary: "Synthetic moderation",
      },
    });
    expect(approved.status).toBe("updated");
    if (approved.status === "updated") {
      expect(approved.review.status).toBe("approved");
    }
    const conflict = await reviews.moderateReview({
      reviewId: created.id,
      expectedStatus: "pending",
      nextStatus: "rejected",
      moderatedBy: new Types.ObjectId().toString(),
      now: new Date(NOW.getTime() + 2_000),
      audit: {
        actorType: "user",
        actorId: new Types.ObjectId().toString(),
        actorRole: "admin",
        action: "review.moderated",
        entityType: "Review",
        redactedSummary: "Synthetic moderation",
      },
    });
    expect(conflict.status).toBe("conflict");

    const deletedByOther = await reviews.softDeleteReview({
      reviewId: created.id,
      patientId: otherPatientId.toString(),
      now: new Date(NOW.getTime() + 3_000),
      audit: audit("review.deleted", otherPatientId.toString()),
    });
    expect(deletedByOther.status).toBe("not-found");

    const deleted = await reviews.softDeleteReview({
      reviewId: created.id,
      patientId: appointment.patientId,
      now: new Date(NOW.getTime() + 3_000),
      audit: audit("review.deleted", appointment.patientId),
    });
    expect(deleted.status).toBe("deleted");
    if (deleted.status === "deleted") {
      expect(deleted.review.status).toBe("deleted");
      expect(deleted.review.deletedAt).toBeInstanceOf(Date);
    }
    const again = await reviews.softDeleteReview({
      reviewId: created.id,
      patientId: appointment.patientId,
      now: new Date(NOW.getTime() + 4_000),
      audit: audit("review.deleted", appointment.patientId),
    });
    expect(again.status).toBe("already-deleted");
    expect(await AuditLog.countDocuments({ action: "review.deleted" })).toBe(1);
    expect(await Review.countDocuments({ _id: created.id })).toBe(1);
  });

  it("aggregates only Approved reviews tied to Completed appointments and returns eligible top-rated operators", async () => {
    const departmentId = new Types.ObjectId();
    const clinicId = new Types.ObjectId();
    const adminId = new Types.ObjectId();
    const patientId = new Types.ObjectId();
    const operatorAlpha = new Types.ObjectId();
    const operatorBeta = new Types.ObjectId();
    const operatorPending = new Types.ObjectId();
    for (const [index, [operatorId, status, verification]] of [
      [operatorAlpha, "active", "verified"],
      [operatorBeta, "active", "verified"],
      [operatorPending, "active", "pending"],
    ].entries()) {
      await User.create({
        _id: operatorId,
        name: `Dr Synthetic ${index}`,
        email: `synthetic-operator-${index}@example.test`,
        role: "operator",
        status,
        emailVerified: true,
      });
      await OperatorProfile.create({
        userId: operatorId,
        licenseNumber: `SYN-LIC-${index}`,
        qualifications: ["MBBS"],
        departmentId,
        clinicIds: [clinicId],
        verificationStatus: verification,
        ...(verification === "verified"
          ? { verifiedAt: NOW, verifiedBy: adminId }
          : {}),
      });
    }
    await User.create({
      _id: patientId,
      name: "Synthetic Patient",
      email: "synthetic-patient@example.test",
      role: "patient",
      status: "active",
      emailVerified: true,
    });
    const alphaOne = await seedCompletedAppointment({
      patientId,
      operatorId: operatorAlpha,
      clinicId,
      departmentId,
    });
    const alphaTwo = await seedCompletedAppointment({
      patientId,
      operatorId: operatorAlpha,
      clinicId,
      departmentId,
    });
    const betaOne = await seedCompletedAppointment({
      patientId,
      operatorId: operatorBeta,
      clinicId,
      departmentId,
    });
    const pendingOpAppt = await seedCompletedAppointment({
      patientId,
      operatorId: operatorPending,
      clinicId,
      departmentId,
    });
    const nonCompleted = await Appointment.create({
      patientId,
      operatorId: operatorAlpha,
      clinicId,
      departmentId,
      slotId: new Types.ObjectId(),
      mode: "online",
      status: "confirmed",
      startsAt: NOW,
      endsAt: new Date(NOW.getTime() + 30 * 60_000),
      consultationFeePoisha: 150_000,
    });

    const records: ReviewRecord[] = [];
    for (const [appointment, rating] of [
      [alphaOne, 5],
      [alphaTwo, 3],
      [betaOne, 4],
      [pendingOpAppt, 5],
    ] as const) {
      records.push(
        await createReview(
          {
            id: appointment._id.toString(),
            patientId: patientId.toString(),
            operatorId: appointment.operatorId.toString(),
            clinicId: clinicId.toString(),
          },
          rating,
        ),
      );
    }
    for (const record of records) {
      const result = await reviews.moderateReview({
        reviewId: record.id,
        expectedStatus: "pending",
        nextStatus: "approved",
        moderatedBy: adminId.toString(),
        now: new Date(NOW.getTime() + 1_000),
        audit: {
          actorType: "user",
          actorId: adminId.toString(),
          actorRole: "admin",
          action: "review.moderated",
          entityType: "Review",
          redactedSummary: "Synthetic moderation",
        },
      });
      expect(result.status).toBe("updated");
    }
    await Review.create({
      appointmentId: nonCompleted._id,
      patientId,
      operatorId: operatorAlpha,
      clinicId,
      rating: 1,
      status: "approved",
    });

    const summary = await reviews.getOperatorRatingSummary(
      operatorAlpha.toString(),
    );
    expect(summary).toEqual({ averageRating: 4, reviewCount: 2 });
    expect(
      await reviews.getClinicRatingSummary(clinicId.toString()),
    ).toEqual({ averageRating: 4.25, reviewCount: 4 });

    const publicList = await reviews.listPublicReviews({
      operatorId: operatorAlpha.toString(),
      skip: 0,
      limit: 10,
    });
    expect(publicList.totalItems).toBe(2);
    expect(publicList.items.map((item) => item.rating).sort()).toEqual([3, 5]);

    const top = await reviews.listTopRatedOperators({ skip: 0, limit: 10 });
    expect(top.totalItems).toBe(2);
    expect(top.items).toEqual([
      { operatorId: operatorAlpha.toString(), averageRating: 4, reviewCount: 2 },
      { operatorId: operatorBeta.toString(), averageRating: 4, reviewCount: 1 },
    ]);
    const filtered = await reviews.listTopRatedOperators({
      departmentId: departmentId.toString(),
      skip: 1,
      limit: 1,
    });
    expect(filtered.totalItems).toBe(2);
    expect(filtered.items).toHaveLength(1);
  });

  it("filters top-rated operators by public directory visibility and additional specialties before pagination", async () => {
    const primaryDepartmentId = new Types.ObjectId();
    const specialtyDepartmentId = new Types.ObjectId();
    const clinicId = new Types.ObjectId();
    const adminId = new Types.ObjectId();
    const patientId = new Types.ObjectId();
    await User.create({
      _id: patientId,
      name: "Synthetic Patient",
      email: "synthetic-patient-visibility@example.test",
      role: "patient",
      status: "active",
      emailVerified: true,
    });

    const operators: Array<{
      rating: number;
      specialty: boolean;
      directoryRecordType?: "demo" | "real";
      directoryReviewStatus?: "not_required" | "pending" | "approved" | "rejected";
      directoryApprovalExpiresAt?: Date;
    }> = [
      {
        rating: 5,
        specialty: false,
        directoryRecordType: "real",
        directoryReviewStatus: "pending",
      },
      {
        rating: 5,
        specialty: false,
        directoryRecordType: "real",
        directoryReviewStatus: "rejected",
      },
      {
        rating: 5,
        specialty: false,
        directoryRecordType: "real",
        directoryReviewStatus: "approved",
        directoryApprovalExpiresAt: new Date(NOW.getTime() - 60_000),
      },
      {
        rating: 5,
        specialty: true,
        directoryRecordType: "real",
        directoryReviewStatus: "pending",
      },
      {
        rating: 4,
        specialty: true,
      },
      {
        rating: 3,
        specialty: false,
      },
    ];

    for (const [index, entry] of operators.entries()) {
      const operatorId = new Types.ObjectId();
      await User.create({
        _id: operatorId,
        name: `Dr Synthetic Visibility ${index}`,
        email: `synthetic-visibility-${index}@example.test`,
        role: "operator",
        status: "active",
        emailVerified: true,
      });
      // Raw insert: pre-existing expired/approved records violate current
      // schema-level approval invariants by design in this fixture.
      await OperatorProfile.collection.insertOne({
        userId: operatorId,
        licenseNumber: `SYN-VIS-${index}`,
        qualifications: ["MBBS"],
        departmentId: primaryDepartmentId,
        specialtyDepartmentIds: entry.specialty
          ? [specialtyDepartmentId]
          : [],
        clinicIds: [clinicId],
        verificationStatus: "verified",
        verifiedAt: NOW,
        verifiedBy: adminId,
        directoryRecordType: entry.directoryRecordType ?? "demo",
        directoryReviewStatus: entry.directoryReviewStatus ?? "not_required",
        ...(entry.directoryApprovalExpiresAt
          ? { directoryApprovalExpiresAt: entry.directoryApprovalExpiresAt }
          : {}),
        createdAt: NOW,
        updatedAt: NOW,
      });
      const appointment = await seedCompletedAppointment({
        patientId,
        operatorId,
        clinicId,
        departmentId: primaryDepartmentId,
      });
      await Review.create({
        appointmentId: appointment._id,
        patientId,
        operatorId,
        clinicId,
        rating: entry.rating,
        status: "approved",
      });
    }

    const visibleSpecialistId = await User.findOne({
      email: "synthetic-visibility-4@example.test",
    })
      .select({ _id: 1 })
      .lean()
      .exec();
    const visiblePrimaryId = await User.findOne({
      email: "synthetic-visibility-5@example.test",
    })
      .select({ _id: 1 })
      .lean()
      .exec();
    if (!visibleSpecialistId || !visiblePrimaryId) {
      throw new Error("Expected visible synthetic operators.");
    }

    const firstPage = await reviews.listTopRatedOperators({
      skip: 0,
      limit: 1,
    });
    expect(firstPage.totalItems).toBe(2);
    expect(firstPage.items).toEqual([
      {
        operatorId: visibleSpecialistId._id.toString(),
        averageRating: 4,
        reviewCount: 1,
      },
    ]);

    const secondPage = await reviews.listTopRatedOperators({
      skip: 1,
      limit: 1,
    });
    expect(secondPage.totalItems).toBe(2);
    expect(secondPage.items).toEqual([
      {
        operatorId: visiblePrimaryId._id.toString(),
        averageRating: 3,
        reviewCount: 1,
      },
    ]);

    const specialtyOnly = await reviews.listTopRatedOperators({
      departmentId: specialtyDepartmentId.toString(),
      skip: 0,
      limit: 10,
    });
    expect(specialtyOnly.totalItems).toBe(1);
    expect(specialtyOnly.items).toEqual([
      {
        operatorId: visibleSpecialistId._id.toString(),
        averageRating: 4,
        reviewCount: 1,
      },
    ]);
  });

  it("upserts favorites idempotently, scopes lists by owner, and removes only the owner's favorite", async () => {
    const userId = new Types.ObjectId();
    const otherUserId = new Types.ObjectId();
    const targetOne = new Types.ObjectId();
    const targetTwo = new Types.ObjectId();
    const first = await favorites.addFavorite({
      userId: userId.toString(),
      targetType: "operator",
      targetId: targetOne.toString(),
      now: NOW,
    });
    const duplicate = await favorites.addFavorite({
      userId: userId.toString(),
      targetType: "operator",
      targetId: targetOne.toString(),
      now: new Date(NOW.getTime() + 1_000),
    });
    expect(duplicate.id).toBe(first.id);
    expect(await Favorite.countDocuments({})).toBe(1);

    await favorites.addFavorite({
      userId: userId.toString(),
      targetType: "clinic",
      targetId: targetTwo.toString(),
      now: new Date(NOW.getTime() + 2_000),
    });
    await favorites.addFavorite({
      userId: otherUserId.toString(),
      targetType: "operator",
      targetId: targetOne.toString(),
      now: new Date(NOW.getTime() + 3_000),
    });

    const all = await favorites.listFavorites({
      userId: userId.toString(),
      skip: 0,
      limit: 10,
    });
    expect(all.totalItems).toBe(2);
    expect(all.items.map((item) => item.targetType).sort()).toEqual([
      "clinic",
      "operator",
    ]);
    const clinics = await favorites.listFavorites({
      userId: userId.toString(),
      targetType: "clinic",
      skip: 0,
      limit: 10,
    });
    expect(clinics.items).toHaveLength(1);
    expect(clinics.items[0]?.targetId).toBe(targetTwo.toString());

    expect(
      await favorites.removeFavorite(
        otherUserId.toString(),
        "operator",
        targetTwo.toString(),
      ),
    ).toBe(false);
    expect(
      await favorites.removeFavorite(
        userId.toString(),
        "operator",
        targetOne.toString(),
      ),
    ).toBe(true);
    expect(await Favorite.countDocuments({ userId })).toBe(1);
  });
});

