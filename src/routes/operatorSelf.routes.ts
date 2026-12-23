import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type { OperatorProfileService } from "../operators/operatorProfileService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";
import { parseWithZod } from "../utils/validation.js";
import { objectIdSchema } from "../validation/auth.schemas.js";

export interface OperatorSelfRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  profileService: OperatorProfileService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * Operator self-service routes, mounted at `/api/v1/operators/me` before the
 * public discovery router so `/me` is never parsed as a public operator id.
 */
export function createOperatorSelfRouter(
  dependencies: OperatorSelfRouterDependencies,
): Router {
  const { authService, config, profileService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("operator"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const profile = await profileService.getOwnProfile(
        authContext(request).userId,
      );
      response.status(200).json({ success: true, data: { profile } });
    }),
  );

  router.patch(
    "/",
    asyncRoute(async (request, response) => {
      const profile = await profileService.updateOwnProfile(
        authContext(request).userId,
        request.body,
      );
      response.status(200).json({ success: true, data: { profile } });
    }),
  );

  router.post(
    "/verification/resubmit",
    asyncRoute(async (request, response) => {
      const profile = await profileService.resubmitVerification(
        authContext(request).userId,
      );
      response.status(200).json({ success: true, data: { profile } });
    }),
  );

  router.post(
    "/provenance",
    asyncRoute(async (request, response) => {
      const profile = await profileService.submitProfileProvenance(
        authContext(request).userId,
        request.body,
      );
      response.status(201).json({ success: true, data: { profile } });
    }),
  );

  router.put(
    "/bmdc/registration",
    asyncRoute(async (request, response) => {
      const profile = await profileService.submitBmdcRegistration(
        authContext(request).userId,
        request.body,
      );
      response.status(200).json({ success: true, data: { profile } });
    }),
  );

  router.put(
    "/clinics/:clinicId",
    asyncRoute(async (request, response) => {
      const clinicId = parseWithZod(
        objectIdSchema,
        request.params.clinicId,
      );
      const profile = await profileService.addClinicAssociation(
        authContext(request).userId,
        clinicId,
      );
      response.status(200).json({ success: true, data: { profile } });
    }),
  );

  router.delete(
    "/clinics/:clinicId",
    asyncRoute(async (request, response) => {
      const clinicId = parseWithZod(
        objectIdSchema,
        request.params.clinicId,
      );
      const profile = await profileService.removeClinicAssociation(
        authContext(request).userId,
        clinicId,
      );
      response.status(200).json({ success: true, data: { profile } });
    }),
  );

  router.get(
    "/public-profile",
    asyncRoute(async (request, response) => {
      const profile = await profileService.getPublicProfile(
        authContext(request).userId,
      );
      response.status(200).json({ success: true, data: { profile } });
    }),
  );

  return router;
}
