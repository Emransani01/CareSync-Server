import { Router, type Request, type RequestHandler } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type { SchedulingService } from "../scheduling/schedulingService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface OperatorSchedulingRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  schedulingService: SchedulingService;
  requireVerifiedOperator: RequestHandler;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * Operator schedule management endpoints, mounted at
 * `/api/v1/operators/me` before the public discovery router.
 */
export function createOperatorSchedulingRouter(
  dependencies: OperatorSchedulingRouterDependencies,
): Router {
  const {
    authService,
    config,
    schedulingService,
    requireVerifiedOperator,
  } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("operator"), requireVerifiedOperator);

  router.get(
    "/availability-rules",
    asyncRoute(async (request, response) => {
      const items = await schedulingService.listAvailabilityRules(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: { items } });
    }),
  );

  router.post(
    "/availability-rules",
    asyncRoute(async (request, response) => {
      const rule = await schedulingService.createAvailabilityRule(
        authContext(request).userId,
        request.body,
      );
      response.status(201).json({ success: true, data: { rule } });
    }),
  );

  router.patch(
    "/availability-rules/:ruleId",
    asyncRoute(async (request, response) => {
      const rule = await schedulingService.updateAvailabilityRule(
        authContext(request).userId,
        request.params.ruleId,
        request.body,
      );
      response.status(200).json({ success: true, data: { rule } });
    }),
  );

  router.delete(
    "/availability-rules/:ruleId",
    asyncRoute(async (request, response) => {
      const rule = await schedulingService.deactivateAvailabilityRule(
        authContext(request).userId,
        request.params.ruleId,
      );
      response.status(200).json({ success: true, data: { rule } });
    }),
  );

  router.get(
    "/slots",
    asyncRoute(async (request, response) => {
      const result = await schedulingService.listOwnSlots(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.post(
    "/slots",
    asyncRoute(async (request, response) => {
      const slot = await schedulingService.createSlot(
        authContext(request).userId,
        request.body,
      );
      response.status(201).json({ success: true, data: { slot } });
    }),
  );

  router.patch(
    "/slots/:slotId",
    asyncRoute(async (request, response) => {
      const slot = await schedulingService.updateSlot(
        authContext(request).userId,
        request.params.slotId,
        request.body,
      );
      response.status(200).json({ success: true, data: { slot } });
    }),
  );

  router.patch(
    "/slots/:slotId/status",
    asyncRoute(async (request, response) => {
      const slot = await schedulingService.updateSlotStatus(
        authContext(request).userId,
        request.params.slotId,
        request.body,
      );
      response.status(200).json({ success: true, data: { slot } });
    }),
  );

  router.delete(
    "/slots/:slotId",
    asyncRoute(async (request, response) => {
      const slot = await schedulingService.deleteSlot(
        authContext(request).userId,
        request.params.slotId,
      );
      response.status(200).json({ success: true, data: { slot } });
    }),
  );

  return router;
}
