import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AppointmentService } from "../src/appointments/appointmentService.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import { DiscoveryService } from "../src/discovery/discoveryService.js";
import { FavoriteService } from "../src/favorites/favoriteService.js";
import { ReviewService } from "../src/reviews/reviewService.js";
import { ScheduleLockService } from "../src/scheduling/scheduleLockService.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAppointmentRepository } from "./helpers/inMemoryAppointmentRepository.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";
import { InMemoryDiscoveryRepository } from "./helpers/inMemoryDiscoveryRepository.js";
import { InMemoryFavoriteRepository } from "./helpers/inMemoryFavoriteRepository.js";
import { InMemoryOperatorRepository } from "./helpers/inMemoryOperatorRepository.js";
import { InMemoryReviewRepository } from "./helpers/inMemoryReviewRepository.js";
import { InMemorySchedulingRepository } from "./helpers/inMemorySchedulingRepository.js";

const NOW = new Date("2026-08-05T10:00:00.000Z");
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) continue;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

interface TestContext {
  baseUrl: string;
  schedulingRepository: InMemorySchedulingRepository;
  discoveryRepository: InMemoryDiscoveryRepository;
  appointmentRepository: InMemoryAppointmentRepository;
  reviewRepository: InMemoryReviewRepository;
  favoriteRepository: InMemoryFavoriteRepository;
  authRepository: InMemoryAuthRepository;
  authService: AuthService;
  departmentId: string;
  clinicId: string;
  seedUser: (
    role: "admin" | "operator" | "patient",
    name?: string,
  ) => Promise<{ id: string; token: string; name: string }>;
  addCompletedAppointment: (
    patientId: string,
    operatorId: string,
  ) => string;
}

async function startTestApp(): Promise<TestContext> {
  const now = () => NOW;
  const authRepository = new InMemoryAuthRepository(now);
  const operatorRepository = new InMemoryOperatorRepository(authRepository, now);
  const discoveryRepository = new InMemoryDiscoveryRepository();
  const schedulingRepository = new InMemorySchedulingRepository(now);
  const appointmentRepository = new InMemoryAppointmentRepository(
    schedulingRepository,
    now,
  );
  const reviewRepository = new InMemoryReviewRepository(
    schedulingRepository,
    appointmentRepository,
    discoveryRepository,
    now,
  );
  const favoriteRepository = new InMemoryFavoriteRepository();
  const authService = new AuthService({ repository: authRepository, config, now });
  const lockService = new ScheduleLockService({
    repository: schedulingRepository,
    now,
  });
  const appointmentService = new AppointmentService({
    repository: appointmentRepository,
    lockService,
    now,
  });
  const discoveryService = new DiscoveryService({
    repository: discoveryRepository,
  });
  const reviewService = new ReviewService({
    repository: reviewRepository,
    appointmentRepository,
    discoveryService,
    now,
  });
  const favoriteService = new FavoriteService({
    repository: favoriteRepository,
    discoveryService,
    now,
  });

  const app = createApp({
    config,
    repository: authRepository,
    authService,
    discoveryRepository,
    discoveryService,
    operatorRepository,
    schedulingRepository,
    scheduleLockService: lockService,
    appointmentRepository,
    appointmentService,
    reviewRepository,
    reviewService,
    favoriteRepository,
    favoriteService,
    authRateLimit: { limit: 10_000, windowMs: 60_000 },
  });

  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  openServers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP port.");
  }

  const departmentId = discoveryRepository.addDepartment({
    name: "Cardiology",
    slug: "cardiology",
  });
  const clinicId = discoveryRepository.addClinic({
    name: "Synthetic Heart Clinic",
    slug: "synthetic-heart-clinic",
    departmentIds: [departmentId],
  });

  const seedUser: TestContext["seedUser"] = async (role, name) => {
    const suffix = new Types.ObjectId().toHexString();
    const displayName = name ?? `Synthetic ${role} ${suffix}`;
    const user = await authRepository.createUser({
      name: displayName,
      email: `${role}-${suffix}@example.test`,
      role,
      status: "active",
      emailVerified: true,
    });
    const session = await authService.issueSessionForUser(user);
    schedulingRepository.addAccount({
      id: user.id,
      name: user.name,
      role,
      status: "active",
    });
    if (role === "operator") {
      discoveryRepository.addUser({
        id: user.id,
        name: user.name,
        role: "operator",
      });
      discoveryRepository.addOperatorProfile({
        userId: user.id,
        departmentId,
        clinicIds: [clinicId],
        verificationStatus: "verified",
        qualifications: ["MBBS"],
      });
    }
    return { id: user.id, token: session.accessToken, name: user.name };
  };

  const addCompletedAppointment: TestContext["addCompletedAppointment"] = (
    patientId,
    operatorId,
  ) => {
    const id = new Types.ObjectId().toHexString();
    appointmentRepository.appointments.push({
      id,
      patientId,
      operatorId,
      clinicId,
      departmentId,
      slotId: new Types.ObjectId().toHexString(),
      mode: "online",
      status: "completed",
      startsAt: NOW,
      endsAt: new Date(NOW.getTime() + 30 * 60_000),
      consultationFeePoisha: 150_000,
      completedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    });
    return id;
  };

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    schedulingRepository,
    discoveryRepository,
    appointmentRepository,
    reviewRepository,
    favoriteRepository,
    authRepository,
    authService,
    departmentId,
    clinicId,
    seedUser,
    addCompletedAppointment,
  };
}

interface HttpResult {
  status: number;
  body: unknown;
  text: string;
}

async function request(
  baseUrl: string,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
    },
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });
  const text = await response.text();
  const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: response.status, body, text };
}

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(result.body).toMatchObject({ success: false, error: { code } });
  expect(result.text).not.toMatch(/SENTINEL|passwordHash|client_secret/i);
}

function dataOf<T>(result: HttpResult): T {
  const body = result.body as { success: true; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

describe("review, rating, and favorite HTTP endpoints", () => {
  it("runs the review lifecycle with role boundaries, moderation, safe public DTOs, and ratings", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient", "Synthetic Patient One");
    const otherPatient = await context.seedUser("patient");
    const operator = await context.seedUser("operator", "Dr Alpha");
    const admin = await context.seedUser("admin");
    const appointmentId = context.addCompletedAppointment(
      patient.id,
      operator.id,
    );

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/reviews", {
        body: { appointmentId, rating: 5 },
      }),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/reviews", {
        token: operator.token,
        body: { appointmentId, rating: 5 },
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/reviews", {
        token: otherPatient.token,
        body: { appointmentId, rating: 5 },
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const created = await request(context.baseUrl, "POST", "/api/v1/reviews", {
      token: patient.token,
      body: { appointmentId, rating: 5, comment: "Synthetic kind comment" },
    });
    expect(created.status).toBe(201);
    const review = dataOf<{ review: { id: string; status: string } }>(
      created,
    ).review;
    expect(review.status).toBe("pending");

    expectError(
      await request(context.baseUrl, "POST", "/api/v1/reviews", {
        token: patient.token,
        body: { appointmentId, rating: 4 },
      }),
      409,
      "REVIEW_ALREADY_EXISTS",
    );

    const own = await request(
      context.baseUrl,
      "GET",
      "/api/v1/reviews/me?page=1&limit=5",
      { token: patient.token },
    );
    expect(own.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ id: string }> }>(own).items.map(
        (item) => item.id,
      ),
    ).toEqual([review.id]);

    expectError(
      await request(
        context.baseUrl,
        "GET",
        `/api/v1/reviews/me/${review.id}`,
        { token: otherPatient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const beforePublic = await request(
      context.baseUrl,
      "GET",
      `/api/v1/operators/${operator.id}/reviews`,
    );
    expect(beforePublic.status).toBe(200);
    expect(dataOf<{ items: unknown[] }>(beforePublic).items).toEqual([]);
    const ratingBefore = await request(
      context.baseUrl,
      "GET",
      `/api/v1/operators/${operator.id}/rating`,
    );
    expect(dataOf<{ rating: unknown }>(ratingBefore).rating).toEqual({
      targetType: "operator",
      targetId: operator.id,
      averageRating: null,
      reviewCount: 0,
    });

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/admin/reviews", {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    const pendingList = await request(
      context.baseUrl,
      "GET",
      "/api/v1/admin/reviews?status=pending",
      { token: admin.token },
    );
    expect(
      dataOf<{ items: Array<{ id: string }> }>(pendingList).items.map(
        (item) => item.id,
      ),
    ).toEqual([review.id]);

    expectError(
      await request(
        context.baseUrl,
        "PATCH",
        `/api/v1/admin/reviews/${review.id}/moderate`,
        { token: patient.token, body: { decision: "approved" } },
      ),
      403,
      "AUTH_FORBIDDEN",
    );
    const approved = await request(
      context.baseUrl,
      "PATCH",
      `/api/v1/admin/reviews/${review.id}/moderate`,
      {
        token: admin.token,
        body: { decision: "approved", reason: "Synthetic approval" },
      },
    );
    expect(approved.status).toBe(200);
    expect(
      dataOf<{ review: { status: string } }>(approved).review.status,
    ).toBe("approved");

    const publicReviews = await request(
      context.baseUrl,
      "GET",
      `/api/v1/operators/${operator.id}/reviews`,
    );
    expect(publicReviews.status).toBe(200);
    const publicPayload = dataOf<{
      items: Array<Record<string, unknown>>;
      pagination: { totalItems: number };
    }>(publicReviews);
    expect(publicPayload.pagination.totalItems).toBe(1);
    expect(Object.keys(publicPayload.items[0] ?? {}).sort()).toEqual(
      ["clinicId", "comment", "createdAt", "id", "operatorId", "rating"].sort(),
    );
    expect(publicReviews.text).not.toContain(patient.id);
    expect(publicReviews.text).not.toContain("appointmentId");

    const rating = await request(
      context.baseUrl,
      "GET",
      `/api/v1/operators/${operator.id}/rating`,
    );
    expect(dataOf<{ rating: unknown }>(rating).rating).toEqual({
      targetType: "operator",
      targetId: operator.id,
      averageRating: 5,
      reviewCount: 1,
    });
    const clinicRating = await request(
      context.baseUrl,
      "GET",
      `/api/v1/clinics/${context.clinicId}/rating`,
    );
    expect(dataOf<{ rating: unknown }>(clinicRating).rating).toMatchObject({
      targetType: "clinic",
      targetId: context.clinicId,
      averageRating: 5,
      reviewCount: 1,
    });

    const top = await request(
      context.baseUrl,
      "GET",
      "/api/v1/reviews/top-rated-operators",
    );
    expect(top.status).toBe(200);
    const topData = dataOf<{
      items: Array<{ operatorId: string; operator: { id: string } }>;
    }>(top);
    expect(topData.items).toHaveLength(1);
    expect(topData.items[0]?.operatorId).toBe(operator.id);
    expect(topData.items[0]?.operator.id).toBe(operator.id);

    const featured = await request(
      context.baseUrl,
      "GET",
      "/api/v1/reviews/featured-operators?limit=3",
    );
    expect(featured.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ operatorId: string }> }>(featured).items.map(
        (item) => item.operatorId,
      ),
    ).toEqual([operator.id]);

    const deleted = await request(
      context.baseUrl,
      "DELETE",
      `/api/v1/reviews/${review.id}`,
      { token: patient.token },
    );
    expect(deleted.status).toBe(200);
    expect(
      dataOf<{ review: { status: string } }>(deleted).review.status,
    ).toBe("deleted");
    expect(
      dataOf<{ items: unknown[] }>(
        await request(
          context.baseUrl,
          "GET",
          `/api/v1/operators/${operator.id}/reviews`,
        ),
      ).items,
    ).toEqual([]);
  });

  it("filters top-rated and featured operators by public visibility and additional specialties", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const specialist = await context.seedUser("operator");
    const hiddenSpecialist = await context.seedUser("operator");
    const specialtyDepartmentId = context.discoveryRepository.addDepartment({
      name: "Neurology",
      slug: "neurology",
    });

    const specialistProfile = context.discoveryRepository.profiles.find(
      (entry) => entry.userId === specialist.id,
    );
    const hiddenProfile = context.discoveryRepository.profiles.find(
      (entry) => entry.userId === hiddenSpecialist.id,
    );
    if (!specialistProfile || !hiddenProfile) {
      throw new Error("Expected seeded operator profiles.");
    }
    specialistProfile.specialtyDepartmentIds = [specialtyDepartmentId];
    hiddenProfile.specialtyDepartmentIds = [specialtyDepartmentId];
    hiddenProfile.directoryRecordType = "real";
    hiddenProfile.directoryReviewStatus = "pending";

    const addApprovedReview = (operatorId: string, rating: number) => {
      const appointmentId = context.addCompletedAppointment(
        patient.id,
        operatorId,
      );
      context.reviewRepository.reviews.push({
        id: new Types.ObjectId().toHexString(),
        appointmentId,
        patientId: patient.id,
        operatorId,
        clinicId: context.clinicId,
        rating,
        status: "approved",
        createdAt: NOW,
        updatedAt: NOW,
      });
    };
    addApprovedReview(specialist.id, 4);
    addApprovedReview(hiddenSpecialist.id, 5);

    const top = await request(
      context.baseUrl,
      "GET",
      `/api/v1/reviews/top-rated-operators?departmentId=${specialtyDepartmentId}&limit=1`,
    );
    expect(top.status).toBe(200);
    const topData = dataOf<{
      items: Array<{ operatorId: string }>;
      pagination: { totalItems: number };
    }>(top);
    expect(topData.pagination.totalItems).toBe(1);
    expect(topData.items.map((item) => item.operatorId)).toEqual([
      specialist.id,
    ]);

    const featured = await request(
      context.baseUrl,
      "GET",
      `/api/v1/reviews/featured-operators?departmentId=${specialtyDepartmentId}&limit=1`,
    );
    expect(featured.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ operatorId: string; operator: { id: string } }> }>(
        featured,
      ).items.map((item) => [item.operatorId, item.operator.id]),
    ).toEqual([[specialist.id, specialist.id]]);
  });

  it("adds, lists, filters, and removes favorites only for public targets", async () => {
    const context = await startTestApp();
    const patient = await context.seedUser("patient");
    const otherPatient = await context.seedUser("patient");
    const operator = await context.seedUser("operator");

    const pendingOperator = await context.seedUser("operator");
    const profile = context.discoveryRepository.profiles.find(
      (entry) => entry.userId === pendingOperator.id,
    );
    if (profile) profile.verificationStatus = "pending";

    expectError(
      await request(context.baseUrl, "GET", "/api/v1/favorites"),
      401,
      "AUTH_REQUIRED",
    );
    expectError(
      await request(context.baseUrl, "GET", "/api/v1/favorites", {
        token: operator.token,
      }),
      403,
      "AUTH_FORBIDDEN",
    );
    expectError(
      await request(context.baseUrl, "POST", "/api/v1/favorites", {
        token: patient.token,
        body: { targetType: "operator", targetId: pendingOperator.id },
      }),
      404,
      "RESOURCE_NOT_FOUND",
    );

    const opFavorite = await request(
      context.baseUrl,
      "POST",
      "/api/v1/favorites",
      {
        token: patient.token,
        body: { targetType: "operator", targetId: operator.id },
      },
    );
    expect(opFavorite.status).toBe(201);
    const favorite = dataOf<{
      favorite: { id: string; targetType: string; targetId: string };
    }>(opFavorite).favorite;
    expect(favorite).toMatchObject({
      targetType: "operator",
      targetId: operator.id,
    });

    const duplicate = await request(
      context.baseUrl,
      "POST",
      "/api/v1/favorites",
      {
        token: patient.token,
        body: { targetType: "operator", targetId: operator.id },
      },
    );
    expect(duplicate.status).toBe(201);
    expect(dataOf<{ favorite: { id: string } }>(duplicate).favorite.id).toBe(
      favorite.id,
    );

    const clinicFavorite = await request(
      context.baseUrl,
      "POST",
      "/api/v1/favorites",
      {
        token: patient.token,
        body: { targetType: "clinic", targetId: context.clinicId },
      },
    );
    expect(clinicFavorite.status).toBe(201);

    const list = await request(
      context.baseUrl,
      "GET",
      "/api/v1/favorites?targetType=clinic",
      { token: patient.token },
    );
    expect(list.status).toBe(200);
    expect(
      dataOf<{ items: Array<{ targetId: string }> }>(list).items.map(
        (item) => item.targetId,
      ),
    ).toEqual([context.clinicId]);

    const otherList = await request(
      context.baseUrl,
      "GET",
      "/api/v1/favorites",
      { token: otherPatient.token },
    );
    expect(dataOf<{ items: unknown[] }>(otherList).items).toEqual([]);

    const removed = await request(
      context.baseUrl,
      "DELETE",
      `/api/v1/favorites/operator/${operator.id}`,
      { token: patient.token },
    );
    expect(removed.status).toBe(200);
    expect(dataOf<{ removed: boolean }>(removed).removed).toBe(true);
    expectError(
      await request(
        context.baseUrl,
        "DELETE",
        `/api/v1/favorites/operator/${operator.id}`,
        { token: patient.token },
      ),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });
});
