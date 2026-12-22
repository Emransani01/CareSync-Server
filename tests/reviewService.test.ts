import { beforeEach, describe, expect, it } from "vitest";

import { DiscoveryService } from "../src/discovery/discoveryService.js";
import { ReviewService } from "../src/reviews/reviewService.js";
import { AppError } from "../src/utils/appError.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";
import { InMemoryReviewRepository } from "./helpers/inMemoryReviewRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-05T10:00:00.000Z");
const PATIENT_ONE = "660000000000000000000101";
const PATIENT_TWO = "660000000000000000000102";
const PATIENT_THREE = "660000000000000000000103";
const ADMIN = "660000000000000000000104";

interface TestContext {
  scheduling: InMemorySchedulingRepository;
  discovery: InMemoryDiscoveryRepository;
  appointments: InMemoryAppointmentRepository;
  reviews: InMemoryReviewRepository;
  reviewService: ReviewService;
  departmentId: string;
  clinicId: string;
  opAlpha: string;
  opBeta: string;
  opUnverified: string;
  apptAlpha1: string;
  apptAlpha2: string;
  apptBeta: string;
  apptPending: string;
  setNow: (date: Date) => void;
}

function addAppointment(
  appointments: InMemoryAppointmentRepository,
  input: {
    id: string;
    patientId: string;
    operatorId: string;
    clinicId: string;
    departmentId: string;
    status: "pending" | "confirmed" | "completed" | "cancelled";
  },
): void {
  appointments.appointments.push({
    id: input.id,
    patientId: input.patientId,
    operatorId: input.operatorId,
    clinicId: input.clinicId,
    departmentId: input.departmentId,
    slotId: "770000000000000000000001",
    mode: "online",
    status: input.status,
    startsAt: NOW,
    endsAt: new Date(NOW.getTime() + 30 * 60_000),
    consultationFeePoisha: 150_000,
    ...(input.status === "completed"
      ? { completedAt: new Date(NOW) }
      : {}),
    createdAt: NOW,
    updatedAt: NOW,
  });
}

function buildContext(): TestContext {
  let currentNow = NOW;
  const now = () => currentNow;
  const scheduling = new InMemorySchedulingRepository(now);
  const discovery = new InMemoryDiscoveryRepository();
  const appointments = new InMemoryAppointmentRepository(scheduling, now);
  const reviews = new InMemoryReviewRepository(
    scheduling,
    appointments,
    discovery,
    now,
  );
  const discoveryService = new DiscoveryService({ repository: discovery });
  const reviewService = new ReviewService({
    repository: reviews,
    appointmentRepository: appointments,
    discoveryService,
    now,
  });

  const departmentId = discovery.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
  });
  const clinicId = discovery.addClinic({
    name: "Synthetic Heart Clinic",
    slug: "synthetic-heart-clinic",
    departmentIds: [departmentId],
  });
  const opAlpha = "660000000000000000000201";
  const opBeta = "660000000000000000000202";
  const opUnverified = "660000000000000000000203";
  discovery.addUser({ id: opAlpha, name: "Dr Alpha", role: "operator" });
  discovery.addUser({ id: opBeta, name: "Dr Beta", role: "operator" });
  discovery.addUser({
    id: opUnverified,
    name: "Dr Unverified",
    role: "operator",
  });
  discovery.addOperatorProfile({
    userId: opAlpha,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus: "verified",
    qualifications: ["MBBS"],
  });
  discovery.addOperatorProfile({
    userId: opBeta,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus: "verified",
    qualifications: ["MBBS"],
  });
  discovery.addOperatorProfile({
    userId: opUnverified,
    departmentId,
    clinicIds: [clinicId],
    verificationStatus: "pending",
  });
  discovery.addSlot({ operatorId: opAlpha, feePoisha: 150_000 });
  discovery.addSlot({ operatorId: opBeta, feePoisha: 150_000 });

  const apptAlpha1 = "770000000000000000000011";
  const apptAlpha2 = "770000000000000000000012";
  const apptBeta = "770000000000000000000013";
  const apptPending = "770000000000000000000014";
  addAppointment(appointments, {
    id: apptAlpha1,
    patientId: PATIENT_ONE,
    operatorId: opAlpha,
    clinicId,
    departmentId,
    status: "completed",
  });
  addAppointment(appointments, {
    id: apptAlpha2,
    patientId: PATIENT_TWO,
    operatorId: opAlpha,
    clinicId,
    departmentId,
    status: "completed",
  });
  addAppointment(appointments, {
    id: apptBeta,
    patientId: PATIENT_THREE,
    operatorId: opBeta,
    clinicId,
    departmentId,
    status: "completed",
  });
  addAppointment(appointments, {
    id: apptPending,
    patientId: PATIENT_ONE,
    operatorId: opAlpha,
    clinicId,
    departmentId,
    status: "pending",
  });

  return {
    scheduling,
    discovery,
    appointments,
    reviews,
    reviewService,
    departmentId,
    clinicId,
    opAlpha,
    opBeta,
    opUnverified,
    apptAlpha1,
    apptAlpha2,
    apptBeta,
    apptPending,
    setNow: (date) => {
      currentNow = date;
    },
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string,
): Promise<void> {
  const caught = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).statusCode).toBe(statusCode);
  expect((caught as AppError).code).toBe(code);
}

describe("ReviewService", () => {
  let context: TestContext;

  beforeEach(() => {
    context = buildContext();
  });

  async function submit(
    patientId: string,
    appointmentId: string,
    rating: number,
    comment?: string,
  ) {
    return context.reviewService.createReview(patientId, {
      appointmentId,
      rating,
      ...(comment !== undefined ? { comment } : {}),
    });
  }

  it("creates a Pending review only for the patient's own Completed appointment", async () => {
    const review = await submit(
      PATIENT_ONE,
      context.apptAlpha1,
      5,
      "Synthetic helpful consultation",
    );
    expect(review).toMatchObject({
      appointmentId: context.apptAlpha1,
      patientId: PATIENT_ONE,
      operatorId: context.opAlpha,
      clinicId: context.clinicId,
      rating: 5,
      comment: "Synthetic helpful consultation",
      status: "pending",
    });
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "review.created",
      ),
    ).toHaveLength(1);

    await expectAppError(
      submit(PATIENT_ONE, context.apptAlpha1, 4),
      409,
      "REVIEW_ALREADY_EXISTS",
    );
    await expectAppError(
      submit(PATIENT_TWO, context.apptAlpha1, 4),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      submit(PATIENT_ONE, context.apptAlpha2, 4),
      404,
      "RESOURCE_NOT_FOUND",
    );
    await expectAppError(
      submit(PATIENT_ONE, context.apptPending, 4),
      409,
      "REVIEW_APPOINTMENT_NOT_COMPLETED",
    );
    await expectAppError(
      submit(PATIENT_ONE, context.apptAlpha1, 6),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("keeps pending and rejected reviews out of public lists and ratings", async () => {
    const pending = await submit(PATIENT_ONE, context.apptAlpha1, 5, "Pending");
    const listBefore = await context.reviewService.listOperatorReviews(
      context.opAlpha,
      {},
    );
    expect(listBefore.items).toEqual([]);
    expect(listBefore.pagination.totalItems).toBe(0);
    const ratingBefore = await context.reviewService.getOperatorRatingSummary(
      context.opAlpha,
    );
    expect(ratingBefore).toEqual({
      targetType: "operator",
      targetId: context.opAlpha,
      averageRating: null,
      reviewCount: 0,
    });
    const topBefore = await context.reviewService.listTopRatedOperators({});
    expect(topBefore.items).toEqual([]);

    await context.reviewService.moderateReview(ADMIN, pending.id, {
      decision: "rejected",
      reason: "Synthetic policy reason",
    });
    const listRejected = await context.reviewService.listOperatorReviews(
      context.opAlpha,
      {},
    );
    expect(listRejected.items).toEqual([]);
    expect(
      await context.reviewService.listFeaturedOperators({}),
    ).toEqual({ items: [] });
  });

  it("publishes only approved reviews, aggregates ratings, and supports top-rated/featured specialists", async () => {
    const alphaFive = await submit(PATIENT_ONE, context.apptAlpha1, 5, "Great");
    const alphaThree = await submit(PATIENT_TWO, context.apptAlpha2, 3);
    const betaFive = await submit(PATIENT_THREE, context.apptBeta, 5);
    await context.reviewService.moderateReview(ADMIN, alphaFive.id, {
      decision: "approved",
    });
    await context.reviewService.moderateReview(ADMIN, alphaThree.id, {
      decision: "approved",
    });
    await context.reviewService.moderateReview(ADMIN, betaFive.id, {
      decision: "approved",
    });

    const publicAlpha = await context.reviewService.listOperatorReviews(
      context.opAlpha,
      {},
    );
    expect(publicAlpha.items).toHaveLength(2);
    expect(publicAlpha.items.map((item) => item.rating).sort()).toEqual([3, 5]);
    expect(JSON.stringify(publicAlpha)).not.toContain(PATIENT_ONE);
    expect(JSON.stringify(publicAlpha)).not.toContain("appointmentId");
    expect(JSON.stringify(publicAlpha)).not.toContain("patientId");

    expect(
      await context.reviewService.getOperatorRatingSummary(context.opAlpha),
    ).toEqual({
      targetType: "operator",
      targetId: context.opAlpha,
      averageRating: 4,
      reviewCount: 2,
    });
    expect(
      await context.reviewService.getClinicRatingSummary(context.clinicId),
    ).toEqual({
      targetType: "clinic",
      targetId: context.clinicId,
      averageRating: 4.33,
      reviewCount: 3,
    });
    await expectAppError(
      context.reviewService.getOperatorRatingSummary(context.opUnverified),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const top = await context.reviewService.listTopRatedOperators({});
    expect(top.items.map((item) => item.operatorId)).toEqual([
      context.opBeta,
      context.opAlpha,
    ]);
    expect(top.items[0]).toMatchObject({
      operatorId: context.opBeta,
      rating: { averageRating: 5, reviewCount: 1 },
      operator: { id: context.opBeta, name: "Dr Beta" },
    });
    expect(top.pagination.totalItems).toBe(2);

    const featured = await context.reviewService.listFeaturedOperators({
      limit: "1",
    });
    expect(featured.items).toHaveLength(1);
    expect(featured.items[0]?.operatorId).toBe(context.opBeta);
  });

  it("allows an admin to change moderation status with audited transitions", async () => {
    const review = await submit(PATIENT_ONE, context.apptAlpha1, 4);
    const approved = await context.reviewService.moderateReview(
      ADMIN,
      review.id,
      { decision: "approved", reason: "Synthetic approved" },
    );
    expect(approved).toMatchObject({
      status: "approved",
      moderatedBy: ADMIN,
      moderationReason: "Synthetic approved",
    });
    const rejected = await context.reviewService.moderateReview(
      ADMIN,
      review.id,
      { decision: "rejected", reason: "Synthetic revoked" },
    );
    expect(rejected).toMatchObject({
      status: "rejected",
      moderationReason: "Synthetic revoked",
    });
    await expectAppError(
      context.reviewService.moderateReview(ADMIN, review.id, {
        decision: "rejected",
      }),
      409,
      "REVIEW_INVALID_TRANSITION",
    );
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "review.moderated",
      ),
    ).toHaveLength(2);
  });

  it("soft-deletes a patient's own review and permanently excludes it from moderation/publication", async () => {
    const review = await submit(PATIENT_ONE, context.apptAlpha1, 5);
    await context.reviewService.moderateReview(ADMIN, review.id, {
      decision: "approved",
    });
    await expectAppError(
      context.reviewService.deleteMyReview(PATIENT_TWO, review.id),
      404,
      "RESOURCE_NOT_FOUND",
    );
    const deleted = await context.reviewService.deleteMyReview(
      PATIENT_ONE,
      review.id,
    );
    expect(deleted.status).toBe("deleted");
    expect(deleted.deletedAt).toBeDefined();
    expect(
      (await context.reviewService.listOperatorReviews(context.opAlpha, {}))
        .items,
    ).toEqual([]);
    expect(
      await context.reviewService.getOperatorRatingSummary(context.opAlpha),
    ).toMatchObject({ averageRating: null, reviewCount: 0 });

    const again = await context.reviewService.deleteMyReview(
      PATIENT_ONE,
      review.id,
    );
    expect(again.status).toBe("deleted");
    expect(
      context.scheduling.audits.filter(
        (audit) => audit.action === "review.deleted",
      ),
    ).toHaveLength(1);
    await expectAppError(
      context.reviewService.moderateReview(ADMIN, review.id, {
        decision: "approved",
      }),
      409,
      "REVIEW_INVALID_TRANSITION",
    );
  });

  it("provides own-review history with pagination and admin listing filters", async () => {
    const first = await submit(PATIENT_ONE, context.apptAlpha1, 5);
    context.setNow(new Date(NOW.getTime() + 1_000));
    await context.reviewService.moderateReview(ADMIN, first.id, {
      decision: "approved",
    });
    const mine = await context.reviewService.listMyReviews(PATIENT_ONE, {
      page: "1",
      limit: "1",
    });
    expect(mine.items.map((item) => item.id)).toEqual([first.id]);
    expect(mine.pagination).toMatchObject({
      page: 1,
      limit: 1,
      totalItems: 1,
      totalPages: 1,
    });

    const pendingOnly = await context.reviewService.listReviewsForAdmin({
      status: "pending",
    });
    expect(pendingOnly.items).toEqual([]);
    const approvedOnly = await context.reviewService.listReviewsForAdmin({
      status: "approved",
      operatorId: context.opAlpha,
    });
    expect(approvedOnly.items.map((item) => item.id)).toEqual([first.id]);
  });
});
