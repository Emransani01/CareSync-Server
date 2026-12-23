import { Router, type Request, type RequestHandler } from "express";

import type { AuthService } from "../auth/authService.js";
import type { PrescriptionService } from "../clinical/prescriptionService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface PrescriptionsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  prescriptionService: PrescriptionService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * Patient prescription retrieval, mounted at `/api/v1/prescriptions`. Each
 * patient can only access prescriptions where they are the recorded patient.
 */
export function createPatientPrescriptionsRouter(
  dependencies: PrescriptionsRouterDependencies,
): Router {
  const { authService, config, prescriptionService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("patient"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await prescriptionService.listForPatient(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:prescriptionId",
    asyncRoute(async (request, response) => {
      const prescription = await prescriptionService.getForPatient(
        authContext(request).userId,
        request.params.prescriptionId,
      );
      response.status(200).json({ success: true, data: { prescription } });
    }),
  );

  return router;
}

/**
 * Operator prescription issuing and retrieval, mounted at
 * `/api/v1/operators/me`. The appointment (and therefore patient and clinic)
 * is resolved from the session operator's own consultation.
 */
export function createOperatorPrescriptionsRouter(
  dependencies: PrescriptionsRouterDependencies & {
    requireVerifiedOperator: RequestHandler;
  },
): Router {
  const {
    authService,
    config,
    prescriptionService,
    requireVerifiedOperator,
  } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("operator"), requireVerifiedOperator);

  router.post(
    "/appointments/:appointmentId/prescriptions",
    asyncRoute(async (request, response) => {
      const prescription = await prescriptionService.createForOperator(
        authContext(request).userId,
        request.params.appointmentId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { prescription } });
    }),
  );

  router.get(
    "/prescriptions",
    asyncRoute(async (request, response) => {
      const result = await prescriptionService.listForOperator(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/prescriptions/:prescriptionId",
    asyncRoute(async (request, response) => {
      const prescription = await prescriptionService.getForOperator(
        authContext(request).userId,
        request.params.prescriptionId,
      );
      response.status(200).json({ success: true, data: { prescription } });
    }),
  );

  return router;
}
