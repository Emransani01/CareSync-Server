import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type { ReviewService } from "../reviews/reviewService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface ReviewRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  reviewService: ReviewService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

export function createPatientReviewsRouter(
  dependencies: ReviewRouterDependencies,
): Router {
  const { authService, config, reviewService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("patient"));

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const review = await reviewService.createReview(
        authContext(request).userId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { review } });
    }),
  );

  router.get(
    "/me",
    asyncRoute(async (request, response) => {
      const result = await reviewService.listMyReviews(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/me/:reviewId",
    asyncRoute(async (request, response) => {
      const review = await reviewService.getMyReview(
        authContext(request).userId,
        request.params.reviewId,
      );
      response.status(200).json({ success: true, data: { review } });
    }),
  );

  router.delete(
    "/:reviewId",
    asyncRoute(async (request, response) => {
      const review = await reviewService.deleteMyReview(
        authContext(request).userId,
        request.params.reviewId,
      );
      response.status(200).json({ success: true, data: { review } });
    }),
  );

  return router;
}

export function createAdminReviewsRouter(
  dependencies: ReviewRouterDependencies,
): Router {
  const { authService, config, reviewService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await reviewService.listReviewsForAdmin(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.patch(
    "/:reviewId/moderate",
    asyncRoute(async (request, response) => {
      const review = await reviewService.moderateReview(
        authContext(request).userId,
        request.params.reviewId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { review } });
    }),
  );

  return router;
}

/**
 * Public review, rating, and dynamic featured/top-rated operator endpoints.
 * Mounted at `/api/v1` before operator/clinic discovery routers.
 */
export function createPublicReviewsRouter(
  reviewService: ReviewService,
): Router {
  const router = Router();

  router.get(
    "/operators/:operatorId/reviews",
    asyncRoute(async (request, response) => {
      const result = await reviewService.listOperatorReviews(
        request.params.operatorId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/operators/:operatorId/rating",
    asyncRoute(async (request, response) => {
      const rating = await reviewService.getOperatorRatingSummary(
        request.params.operatorId,
      );
      response.status(200).json({ success: true, data: { rating } });
    }),
  );

  router.get(
    "/clinics/:clinicId/reviews",
    asyncRoute(async (request, response) => {
      const result = await reviewService.listClinicReviews(
        request.params.clinicId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/clinics/:clinicId/rating",
    asyncRoute(async (request, response) => {
      const rating = await reviewService.getClinicRatingSummary(
        request.params.clinicId,
      );
      response.status(200).json({ success: true, data: { rating } });
    }),
  );

  router.get(
    "/reviews/top-rated-operators",
    asyncRoute(async (request, response) => {
      const result = await reviewService.listTopRatedOperators(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/reviews/featured-operators",
    asyncRoute(async (request, response) => {
      const result = await reviewService.listFeaturedOperators(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  return router;
}
