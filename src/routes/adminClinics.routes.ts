import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { ClinicAdminActor, ClinicAdminService } from "../clinics/clinicService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AdminClinicsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  clinicService: ClinicAdminService;
}

function adminActor(request: Request): ClinicAdminActor {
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
 * Admin-only clinic directory management. Every route requires an
 * authenticated admin; operators and patients are rejected by `requireRole`,
 * and verification changes are only available through the dedicated actions.
 */
export function createAdminClinicsRouter(
  dependencies: AdminClinicsRouterDependencies,
): Router {
  const { authService, config, clinicService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await clinicService.listClinics(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const clinic = await clinicService.createClinic(
        adminActor(request),
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { clinic } });
    }),
  );

  router.get(
    "/:clinicId",
    asyncRoute(async (request, response) => {
      const clinic = await clinicService.getClinic(request.params.clinicId);
      response.status(200).json({ success: true, data: { clinic } });
    }),
  );

  router.patch(
    "/:clinicId",
    asyncRoute(async (request, response) => {
      const clinic = await clinicService.updateClinic(
        adminActor(request),
        request.params.clinicId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { clinic } });
    }),
  );

  router.post(
    "/:clinicId/verify",
    asyncRoute(async (request, response) => {
      const clinic = await clinicService.verifyClinic(
        adminActor(request),
        request.params.clinicId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { clinic } });
    }),
  );

  router.post(
    "/:clinicId/unverify",
    asyncRoute(async (request, response) => {
      const clinic = await clinicService.unverifyClinic(
        adminActor(request),
        request.params.clinicId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { clinic } });
    }),
  );

  return router;
}
