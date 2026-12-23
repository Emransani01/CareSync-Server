import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import {
  OperatorAdminService,
  type OperatorAdminActor,
} from "../operators/operatorAdminService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AdminOperatorsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  adminService: OperatorAdminService;
}

function adminActor(request: Request): OperatorAdminActor {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  if (request.auth.role !== "admin") {
    throw new AppError(
      403,
      "AUTH_FORBIDDEN",
      "You do not have permission to access this resource.",
    );
  }
  return { actorId: request.auth.userId, actorRole: "admin" };
}

/**
 * Admin-only operator management. Every route requires an authenticated
 * admin; operators and patients are rejected with 403 by `requireRole`.
 */
export function createAdminOperatorsRouter(
  dependencies: AdminOperatorsRouterDependencies,
): Router {
  const { authService, config, adminService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await adminService.listOperators(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:operatorId",
    asyncRoute(async (request, response) => {
      const operator = await adminService.getOperator(
        request.params.operatorId,
      );
      response.status(200).json({ success: true, data: { operator } });
    }),
  );

  router.patch(
    "/:operatorId/verification",
    asyncRoute(async (request, response) => {
      const operator = await adminService.decideVerification(
        adminActor(request),
        request.params.operatorId,
        request.body,
      );
      response.status(200).json({ success: true, data: { operator } });
    }),
  );

  router.patch(
    "/:operatorId/provenance/:sourceId",
    asyncRoute(async (request, response) => {
      const operator = await adminService.decideProfileProvenance(
        adminActor(request),
        request.params.operatorId,
        request.params.sourceId,
        request.body,
      );
      response.status(200).json({ success: true, data: { operator } });
    }),
  );

  router.patch(
    "/:operatorId/directory-review",
    asyncRoute(async (request, response) => {
      const operator = await adminService.decideDirectoryReview(
        adminActor(request),
        request.params.operatorId,
        request.body,
      );
      response.status(200).json({ success: true, data: { operator } });
    }),
  );

  router.patch(
    "/:operatorId/bmdc/confirmation",
    asyncRoute(async (request, response) => {
      const operator = await adminService.decideBmdcConfirmation(
        adminActor(request),
        request.params.operatorId,
        request.body,
      );
      response.status(200).json({ success: true, data: { operator } });
    }),
  );

  router.post(
    "/:operatorId/suspend",
    asyncRoute(async (request, response) => {
      const operator = await adminService.suspendOperator(
        adminActor(request),
        request.params.operatorId,
        request.body,
      );
      response.status(200).json({ success: true, data: { operator } });
    }),
  );

  router.post(
    "/:operatorId/reactivate",
    asyncRoute(async (request, response) => {
      const operator = await adminService.reactivateOperator(
        adminActor(request),
        request.params.operatorId,
        request.body,
      );
      response.status(200).json({ success: true, data: { operator } });
    }),
  );

  router.get(
    "/:operatorId/audit-history",
    asyncRoute(async (request, response) => {
      const history = await adminService.listHistory(
        request.params.operatorId,
      );
      response.status(200).json({ success: true, data: { history } });
    }),
  );

  return router;
}
