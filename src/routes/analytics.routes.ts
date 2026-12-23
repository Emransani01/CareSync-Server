import { Router, type Request, type RequestHandler } from "express";

import type { AnalyticsService } from "../analytics/analyticsService.js";
import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AnalyticsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  analyticsService: AnalyticsService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * Operator analytics endpoint. Mounted at `/api/v1/analytics/operator` and as
 * a documented compatibility alias at `/api/analytics/operator`.
 */
export function createOperatorAnalyticsRouter(
  dependencies: AnalyticsRouterDependencies & {
    requireVerifiedOperator: RequestHandler;
  },
): Router {
  const {
    authService,
    config,
    analyticsService,
    requireVerifiedOperator,
  } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("operator"), requireVerifiedOperator);

  router.get(
    "/operator",
    asyncRoute(async (request, response) => {
      const analytics = await analyticsService.getOperatorAnalytics(
        authContext(request).userId,
      );
      response.status(200).json({ success: true, data: { analytics } });
    }),
  );

  return router;
}

/**
 * Admin global analytics endpoint. Mounted at `/api/v1/admin/analytics`.
 */
export function createAdminAnalyticsRouter(
  dependencies: AnalyticsRouterDependencies,
): Router {
  const { authService, config, analyticsService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (_request, response) => {
      const analytics = await analyticsService.getAdminAnalytics();
      response.status(200).json({ success: true, data: { analytics } });
    }),
  );

  return router;
}
